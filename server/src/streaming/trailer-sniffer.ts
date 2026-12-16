import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { streamResolver } from './stream-resolver';

interface TrailerCacheEntry {
  streamUrl: string;
  expiresAt: number;
}

interface YtdlpFormatInfo {
  format_id?: string;
  url?: string;
  manifest_url?: string;
  protocol?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  audio_ext?: string;
  width?: number;
  height?: number;
  tbr?: number;
}

interface YtdlpJsonResult extends YtdlpFormatInfo {
  requested_formats?: YtdlpFormatInfo[];
  formats?: YtdlpFormatInfo[];
  http_headers?: Record<string, string>;
}

const MAX_TRAILER_CACHE = 200;
const YTDLP_TIMEOUT_MS = 18_000;
const CHROMIUM_TIMEOUT_MS = 14_000;
const NEGATIVE_CACHE_TTL_MS = 2 * 60_000;     // 2 minutes
const BOT_COOLDOWN_MS = 5 * 60_000;           // 5 minutes
const STREAM_CACHE_TTL_MS = 4 * 3600 * 1000;  // 4 hours (YouTube googlevideo URLs live ~6h)

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/**
 * Format selector:
 * 1. Muxed HLS (single playlist with both audio & video)
 * 2. H.264 (avc1) HLS <=1080p + HLS audio (maximum cross-browser compatibility)
 * 3. Any HLS <=1080p + HLS audio (e.g. VP9 HLS)
 * 4. Progressive muxed MP4 (e.g. itag 18 / 22)
 * 5. Any muxed format (avoids picking storyboards or video-only streams)
 */
const YTDLP_FORMAT_SELECTOR =
  'b[protocol*=m3u8][acodec!=none][vcodec!=none]/' +
  'bv[protocol*=m3u8][vcodec^=avc1][height<=1080]+ba[protocol*=m3u8]/' +
  'bv[protocol*=m3u8][height<=1080]+ba[protocol*=m3u8]/' +
  'b[ext=mp4][acodec!=none][vcodec!=none]/' +
  'b[acodec!=none][vcodec!=none]';

function resolveYtdlpPath(): string {
  if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
    return process.env.YTDLP_PATH;
  }
  const candidates = [
    path.join(process.cwd(), '.bin', 'yt-dlp'),
    path.resolve(process.cwd(), '..', '.bin', 'yt-dlp'),
    path.resolve(__dirname, '..', '..', '..', '.bin', 'yt-dlp'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return process.env.YTDLP_PATH || 'yt-dlp';
}

function resolveCookiesPath(): string | null {
  const dataDir = process.env.DATA_PATH || './data';
  const candidates = [
    process.env.YOUTUBE_COOKIES_PATH,
    path.resolve(dataDir, 'youtube-cookies.txt'),
    path.resolve(process.cwd(), 'youtube-cookies.txt'),
    path.resolve(process.cwd(), '..', 'data', 'youtube-cookies.txt'),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveCacheDir(): string {
  const base = process.env.DATA_PATH
    ? path.resolve(process.env.DATA_PATH, 'ytdlp-cache')
    : path.join(os.tmpdir(), 'nexus-ytdlp-cache');
  try {
    fs.mkdirSync(base, { recursive: true });
  } catch { /* fallback handled by yt-dlp */ }
  return base;
}

function isHlsFormat(fmt?: YtdlpFormatInfo | null): boolean {
  if (!fmt?.url) return false;
  return (
    fmt.protocol === 'm3u8' ||
    fmt.protocol === 'm3u8_native' ||
    fmt.url.includes('.m3u8') ||
    fmt.url.includes('/hls_playlist/')
  );
}

function isMuxedFormat(fmt?: YtdlpFormatInfo | null): boolean {
  if (!fmt?.url) return false;
  return !!fmt.vcodec && fmt.vcodec !== 'none' && !!fmt.acodec && fmt.acodec !== 'none';
}

export class TrailerSniffer {
  private cache = new Map<string, TrailerCacheEntry>();
  private pending = new Map<string, Promise<string | null>>();
  private negativeCache = new Map<string, number>();
  private cookielessBotBlockedUntil = 0;
  private cookiesFailedUntil = 0;

  async sniffTrailer(youtubeKey: string): Promise<string | null> {
    const cached = this.cache.get(youtubeKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.streamUrl;
    }

    const negUntil = this.negativeCache.get(youtubeKey);
    if (negUntil && negUntil > Date.now()) {
      return null;
    }

    if (this.pending.has(youtubeKey)) {
      return this.pending.get(youtubeKey)!;
    }

    const promise = (async (): Promise<string | null> => {
      const youtubeUrl = `https://www.youtube.com/watch?v=${youtubeKey}`;
      const cookiesPath = resolveCookiesPath();
      const now = Date.now();

      console.log(
        `[TrailerSniffer] Sniffing ${youtubeKey} (bin=${resolveYtdlpPath()}, cookies=${cookiesPath ? 'yes' : 'no'})`,
      );

      let resolved: string | null = null;

      // Tier 1: Cookie-less yt-dlp default (visionos) — returns 1080p avc1 HLS in ~2.5s
      // without needing PO Tokens or JS challenges, and avoids broken/SABR-only account cookies.
      if (now >= this.cookielessBotBlockedUntil) {
        const tier1 = await this.tryYtdlp(youtubeKey, youtubeUrl, { useCookies: false });
        resolved = tier1.url;

        // Tier 1b: Try android_vr & tv_embedded even if visionos got bot-blocked,
        // because InnerTube mobile/TV clients sometimes bypass watch-page bot checks.
        if (!resolved) {
          const tier1b = await this.tryYtdlp(youtubeKey, youtubeUrl, {
            useCookies: false,
            playerClients: 'android_vr,tv_embedded',
          });
          resolved = tier1b.url;
          if (!resolved && tier1.botBlocked && tier1b.botBlocked) {
            this.cookielessBotBlockedUntil = Date.now() + BOT_COOLDOWN_MS;
          }
        }
      } else {
        console.log(`[TrailerSniffer] Skipping cookie-less yt-dlp (bot-check cooldown) for ${youtubeKey}`);
      }

      // Tier 2: Authenticated cookies yt-dlp (used when datacenter IP triggers bot check)
      if (!resolved && cookiesPath && Date.now() >= this.cookiesFailedUntil) {
        const tier2 = await this.tryYtdlp(youtubeKey, youtubeUrl, {
          useCookies: true,
          playerClients: 'web_safari,web_creator,web',
        });
        resolved = tier2.url;
        if (!resolved && tier2.cookiesInvalid) {
          this.cookiesFailedUntil = Date.now() + BOT_COOLDOWN_MS;
          console.warn(
            `[TrailerSniffer] YouTube rejected cookies (${cookiesPath}). Export fresh cookies from a new Incognito window and close it immediately after exporting.`,
          );
        }
      }

      // Tier 3: Playwright iPhone Safari No-MSE embed capture.
      // Deleting MediaSource disables YouTube SABR/UMP and forces a standard range-playable
      // progressive videoplayback MP4 URL solved inside YouTube's own embed JS.
      if (!resolved) {
        resolved = await this.tryChromiumEmbed(youtubeKey);
      }

      if (!resolved) {
        this.negativeCache.set(youtubeKey, Date.now() + NEGATIVE_CACHE_TTL_MS);
        console.warn(`[TrailerSniffer] All extraction tiers failed for ${youtubeKey}`);
      } else {
        if (this.cache.size >= MAX_TRAILER_CACHE) {
          const oldest = this.cache.keys().next().value;
          if (oldest) this.cache.delete(oldest);
        }
        this.cache.set(youtubeKey, {
          streamUrl: resolved,
          expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        });
      }

      return resolved;
    })().finally(() => {
      this.pending.delete(youtubeKey);
    });

    this.pending.set(youtubeKey, promise);
    return promise;
  }

  private async tryYtdlp(
    youtubeKey: string,
    youtubeUrl: string,
    opts: { useCookies: boolean; playerClients?: string },
  ): Promise<{ url: string | null; botBlocked: boolean; cookiesInvalid: boolean }> {
    const ytdlpBin = resolveYtdlpPath();
    const cookiesPath = opts.useCookies ? resolveCookiesPath() : null;
    const cacheDir = resolveCacheDir();

    const args = [
      '--no-warnings',
      '--no-progress',
      '--no-playlist',
      '--no-check-certificates',
      '--dump-single-json',
      '--cache-dir', cacheDir,
      '-f', YTDLP_FORMAT_SELECTOR,
    ];

    const proxyUrl = process.env.YOUTUBE_PROXY || process.env.YTDLP_PROXY;
    if (proxyUrl) {
      args.push('--proxy', proxyUrl);
    }
    if (opts.playerClients) {
      args.push('--extractor-args', `youtube:player_client=${opts.playerClients}`);
    }
    if (cookiesPath) {
      args.push('--cookies', cookiesPath);
    }
    args.push(youtubeUrl);

    const tierLabel = `${opts.useCookies ? 'cookies' : 'no-cookies'}${opts.playerClients ? `:${opts.playerClients}` : ''}`;
    let botBlocked = false;
    let cookiesInvalid = false;

    const info = await new Promise<YtdlpJsonResult | null>((resolve) => {
      try {
        const proc = spawn(ytdlpBin, args, { windowsHide: true });
        let stdout = '';
        let stderr = '';

        proc.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        proc.stderr.on('data', (d) => {
          if (stderr.length < 4096) stderr += d.toString();
        });

        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch {}
          console.log(`[TrailerSniffer] yt-dlp timeout (${YTDLP_TIMEOUT_MS}ms) for ${youtubeKey} [${tierLabel}]`);
          resolve(null);
        }, YTDLP_TIMEOUT_MS);

        proc.on('close', (code) => {
          clearTimeout(timer);

          if (/not a bot|Sign in to confirm/i.test(stderr)) {
            botBlocked = true;
          }
          if (
            opts.useCookies &&
            /not a bot|Sign in to confirm|Please sign in|Only images are available|needs to be reloaded/i.test(stderr)
          ) {
            cookiesInvalid = true;
          }

          const trimmed = stdout.trim();
          let parsed: YtdlpJsonResult | null = null;
          if (trimmed && trimmed !== 'null') {
            try {
              const candidate = JSON.parse(trimmed);
              if (candidate && typeof candidate === 'object') {
                parsed = candidate as YtdlpJsonResult;
              }
            } catch (parseErr: any) {
              console.log(
                `[TrailerSniffer] Failed to parse yt-dlp JSON for ${youtubeKey} [${tierLabel}]:`,
                parseErr?.message,
              );
            }
          }

          if (!parsed) {
            const detail = stderr.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 350);
            console.log(
              `[TrailerSniffer] yt-dlp exited ${code} for ${youtubeKey} [${tierLabel}]: ${detail || 'no output'}`,
            );
          }

          resolve(parsed);
        });

        proc.on('error', (err) => {
          clearTimeout(timer);
          console.log(`[TrailerSniffer] yt-dlp spawn error (${ytdlpBin}) for ${youtubeKey}:`, err.message);
          resolve(null);
        });
      } catch (err: any) {
        console.log(`[TrailerSniffer] Spawn error for ${youtubeKey}:`, err.message);
        resolve(null);
      }
    });

    if (!info) return { url: null, botBlocked, cookiesInvalid };
    return { url: this.registerFromYtdlpJson(youtubeKey, info), botBlocked, cookiesInvalid };
  }

  private registerFromYtdlpJson(youtubeKey: string, info: YtdlpJsonResult): string | null {
    const streamId = `trailer-${youtubeKey}`;
    const headers: Record<string, string> = {
      'user-agent': info.http_headers?.['User-Agent'] || info.http_headers?.['user-agent'] || CHROME_UA,
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/',
    };

    // 1. Single muxed HLS manifest
    if (isHlsFormat(info) && isMuxedFormat(info)) {
      streamResolver.registerDirectStream({
        id: streamId,
        tmdbId: 0,
        kind: 'movie',
        playlistUrl: info.url!,
        headers,
        createdAt: Date.now(),
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        provider: 'youtube-trailer',
      });
      console.log(`[TrailerSniffer] Resolved muxed HLS trailer for ${youtubeKey}`);
      return `/api/stream-proxy/master/${streamId}.m3u8`;
    }

    // 2. Separate HLS video + HLS audio -> synthesize master #EXTM3U playlist
    if (Array.isArray(info.requested_formats) && info.requested_formats.length === 2) {
      const videoFmt = info.requested_formats.find((f) => f.vcodec && f.vcodec !== 'none');
      const audioFmt = info.requested_formats.find(
        (f) => f !== videoFmt && (f.acodec !== 'none' || (f.audio_ext && f.audio_ext !== 'none')),
      );

      if (videoFmt && audioFmt && isHlsFormat(videoFmt) && isHlsFormat(audioFmt)) {
        const width = videoFmt.width || 1280;
        const height = videoFmt.height || 720;
        const bandwidth = Math.round(((videoFmt.tbr || 1500) + (audioFmt.tbr || 128)) * 1000);
        const syntheticManifest = [
          '#EXTM3U',
          '#EXT-X-VERSION:4',
          `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="yt-audio",NAME="Default",DEFAULT=YES,AUTOSELECT=YES,URI="${audioFmt.url}"`,
          `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${width}x${height},AUDIO="yt-audio"`,
          videoFmt.url!,
        ].join('\n');

        const dataUri = `data:application/vnd.apple.mpegurl;base64,${Buffer.from(syntheticManifest, 'utf8').toString('base64')}`;
        streamResolver.registerDirectStream({
          id: streamId,
          tmdbId: 0,
          kind: 'movie',
          playlistUrl: dataUri,
          headers,
          createdAt: Date.now(),
          expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
          provider: 'youtube-trailer',
        });
        console.log(`[TrailerSniffer] Resolved synthetic HD HLS trailer (${width}x${height}) for ${youtubeKey}`);
        return `/api/stream-proxy/master/${streamId}.m3u8`;
      }
    }

    // 3. Muxed progressive MP4 (e.g. itag 18 / 22) via Range proxy
    const muxedMp4 =
      (isMuxedFormat(info) ? info : null) ||
      info.formats?.find((f) => isMuxedFormat(f) && f.ext === 'mp4' && f.protocol === 'https') ||
      info.formats?.find((f) => isMuxedFormat(f) && f.url?.startsWith('http'));

    if (muxedMp4?.url) {
      streamResolver.registerDirectStream({
        id: streamId,
        tmdbId: 0,
        kind: 'movie',
        playlistUrl: muxedMp4.url,
        headers,
        createdAt: Date.now(),
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        provider: 'youtube-trailer-mp4',
      });
      console.log(`[TrailerSniffer] Resolved progressive MP4 trailer (${muxedMp4.height || '?'}p) for ${youtubeKey}`);
      return `/api/stream-proxy/direct/${streamId}.mp4`;
    }

    // 4. Last-resort HLS fallback even if audio/video metadata is incomplete
    const anyHls =
      (isHlsFormat(info) ? info.url : null) ||
      info.requested_formats?.find((f) => isHlsFormat(f))?.url;
    if (anyHls) {
      streamResolver.registerDirectStream({
        id: streamId,
        tmdbId: 0,
        kind: 'movie',
        playlistUrl: anyHls,
        headers,
        createdAt: Date.now(),
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        provider: 'youtube-trailer',
      });
      console.log(`[TrailerSniffer] Resolved fallback HLS trailer for ${youtubeKey}`);
      return `/api/stream-proxy/master/${streamId}.m3u8`;
    }

    console.warn(`[TrailerSniffer] No playable stream found in yt-dlp JSON for ${youtubeKey}`);
    return null;
  }

  private async tryChromiumEmbed(youtubeKey: string): Promise<string | null> {
    let context: any = null;
    await streamResolver.acquireBrowserSlot();
    try {
      const browser = await streamResolver.acquireSharedBrowser();
      const proxyUrl = process.env.YOUTUBE_PROXY || process.env.YTDLP_PROXY;
      context = await browser.newContext({
        userAgent: IPHONE_SAFARI_UA,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        ...(proxyUrl ? { proxy: { server: proxyUrl } } : {}),
      });
      // Bypass EU/regional YouTube GDPR consent interstitials automatically
      await context.addCookies([
        { name: 'SOCS', value: 'CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg', domain: '.youtube.com', path: '/' },
        { name: 'CONSENT', value: 'YES+cb.20210328-17-p0.en+FX+999', domain: '.youtube.com', path: '/' },
      ]).catch(() => {});
      const page = await context.newPage();

      // Removing MediaSource prevents YouTube's embed JS from selecting SABR/UMP
      // and forces a clean range-capable progressive video/mp4 or HLS stream.
      await page.addInitScript(`
        try { delete window.MediaSource; } catch (e) {}
        try { delete window.ManagedMediaSource; } catch (e) {}
        try { Object.defineProperty(window, 'MediaSource', { value: undefined, configurable: true }); } catch (e) {}
      `);

      const streamId = `trailer-${youtubeKey}`;
      let settled = false;
      let captured: { type: 'm3u8' | 'mp4'; url: string } | null = null;
      let wakeCapture: (() => void) | null = null;
      let playabilityInfo = '';

      const finishCapture = (type: 'm3u8' | 'mp4', url: string) => {
        if (settled) return;
        settled = true;
        captured = { type, url };
        wakeCapture?.();
      };

      page.on('response', async (response: any) => {
        if (settled) return;
        const reqUrl: string = response.url();
        const status: number = response.status();
        const ct: string = (response.headers()['content-type'] || '').toLowerCase();

        if (reqUrl.includes('/youtubei/v1/player') && status === 200) {
          try {
            const j = await response.json();
            const ps = j?.playabilityStatus;
            if (ps?.status) {
              playabilityInfo = `status=${ps.status}${ps.reason ? ` reason="${ps.reason}"` : ''}`;
            }
          } catch {}
          return;
        }

        if (reqUrl.includes('manifest.googlevideo.com') && reqUrl.includes('.m3u8') && status >= 200 && status < 400) {
          finishCapture('m3u8', reqUrl);
          return;
        }
        if (
          reqUrl.includes('googlevideo.com/videoplayback') &&
          (status === 200 || status === 206) &&
          (ct.includes('video/') || (reqUrl.includes('mime=video') && !ct.includes('vnd.yt-ump')))
        ) {
          finishCapture('mp4', reqUrl);
        }
      });

      const probeUrl = `https://nexusunights.tech/trailer-probe?k=${encodeURIComponent(youtubeKey)}`;
      await page.route('**/*', (route: any) => {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith('https://nexusunights.tech/trailer-probe')) {
          return route.fulfill({
            status: 200,
            contentType: 'text/html',
            body:
              `<!doctype html><html><body style="margin:0;background:#000">` +
              `<iframe width="390" height="220" ` +
              `src="https://www.youtube.com/embed/${youtubeKey}?autoplay=1&mute=1&playsinline=1" ` +
              `allow="autoplay; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe>` +
              `</body></html>`,
          });
        }
        const rType = route.request().resourceType();
        if (rType === 'image' || rType === 'font' || rType === 'stylesheet') {
          return route.abort().catch(() => {});
        }
        return route.continue().catch(() => {});
      });

      const capturePromise = new Promise<void>((resolve) => {
        wakeCapture = resolve;
        setTimeout(resolve, CHROMIUM_TIMEOUT_MS);
      });

      await page.goto(probeUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});

      // Click the large play button inside the iframe if autoplay didn't fire immediately
      setTimeout(() => {
        if (settled) return;
        const embedFrame = page.frames().find((f: any) => f.url().includes('youtube.com/embed/'));
        embedFrame?.locator('.ytp-large-play-button').click({ timeout: 1_500 }).catch(() => {});
      }, 1_800);

      await capturePromise;

      const headers = {
        'user-agent': IPHONE_SAFARI_UA,
        origin: 'https://www.youtube.com',
        referer: 'https://www.youtube.com/',
      };

      const result = captured as { type: 'm3u8' | 'mp4'; url: string } | null;
      if (result?.type === 'm3u8') {
        streamResolver.registerDirectStream({
          id: streamId,
          tmdbId: 0,
          kind: 'movie',
          playlistUrl: result.url,
          headers,
          createdAt: Date.now(),
          expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
          provider: 'youtube-trailer-browser',
        });
        console.log(`[TrailerSniffer] Chromium fallback captured HLS for ${youtubeKey}`);
        return `/api/stream-proxy/master/${streamId}.m3u8`;
      }

      if (result?.type === 'mp4') {
        streamResolver.registerDirectStream({
          id: streamId,
          tmdbId: 0,
          kind: 'movie',
          playlistUrl: result.url,
          headers,
          createdAt: Date.now(),
          expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
          provider: 'youtube-trailer-browser-mp4',
        });
        console.log(`[TrailerSniffer] Chromium fallback captured videoplayback MP4 for ${youtubeKey}`);
        return `/api/stream-proxy/direct/${streamId}.mp4`;
      }

      console.warn(
        `[TrailerSniffer] Chromium fallback captured no stream for ${youtubeKey}${playabilityInfo ? ` (${playabilityInfo})` : ''}`,
      );
      return null;
    } catch (err: any) {
      console.warn(`[TrailerSniffer] Chromium fallback failed for ${youtubeKey}:`, err?.message);
      return null;
    } finally {
      streamResolver.releaseBrowserSlot();
      try { if (context) await context.close(); } catch {}
    }
  }
}

export const trailerSniffer = new TrailerSniffer();
