/**
 * Ultra-Fast Smart & Lightweight Stream Resolver
 *
 * Multi-tier architecture:
 *  - Tier 0 (Zero-Browser HTTP Fast Path, <400ms, 0 MB RAM):
 *      Quickly fetches embed HTML/scripts and extracts direct .m3u8 URLs (including
 *      VixSrc/JW/Artplayer/Video.js configs or base64-encoded sources) and verifies
 *      #EXTM3U validity before touching Chromium.
 *  - Tier 1 (Stealth Chromium Sniffer with Dynamic Health & Latency Racing):
 *      Uses a single shared, idle-reaped Chromium process with O(1) ad/tracker domain
 *      blocking, aborts images/fonts/video segments (.ts/.m4s), validates #EXTM3U
 *      responses (rejecting 403/404 decoys), races healthy providers first, queues
 *      bursts cleanly instead of failing, and auto-reaps Chromium after 4m of idle.
 */

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { providerHealth } from './provider-health';
import { providerRegistry } from './provider-registry';

export interface ResolvedSubtitle {
  url: string;
  language: string;
  label: string;
}

export interface ResolvedStream {
  id: string;
  tmdbId: number;
  kind: 'movie' | 'series';
  season?: number;
  episode?: number;
  playlistUrl: string;
  headers: Record<string, string>;
  createdAt: number;
  expiresAt: number;
  provider: string;
  targetUrl?: string;
  subtitles?: ResolvedSubtitle[];
}

export interface ResolveRequest {
  tmdbId: number;
  kind: 'movie' | 'series';
  season?: number;
  episode?: number;
  provider?: string;
  targetUrl?: string;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// O(1) hostname suffix set for ad, tracker, and bloatware hosts
const BLOCKED_HOST_SUFFIXES = [
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'googlesyndication.com',
  'adservice.google.com',
  'cloudflareinsights.com',
  'adsco.re',
  'yandex.ru',
  'mc.yandex.ru',
  'bvtpk.com',
  'rtmark.net',
  'acscdn.com',
  'usrpubtrk.com',
  'adexchangeclear.com',
  'imasdk.googleapis.com',
  'jwpltx.com',
  'popcash.net',
  'popads.net',
  'adsterra.com',
  'histats.com',
  'connatix.com',
  'onclickperformance.com',
  'adnxs.com',
  'scorecardresearch.com',
  'disqus.com',
  'exoclick.com',
  'trafficjunky.net',
  'tsyndicate.com',
  'propellerads.com',
  'admaven.com',
  'clickadu.com',
  'adcash.com',
  'juicyads.com',
  'exosrv.com',
  'popmyads.com',
  'hilltopads.com',
  'monetag.com',
  'richpush.co',
  'sentry.io',
  'hotjar.com',
  'clarity.ms',
  'facebook.net',
];

const AD_PATH_RE = /[\b/._-](ads?|preroll|midroll|popads|vast|vpaid|beacon|track|syndication|telemetry|analytics|ping)[\b/._-]/i;
const NON_VIDEO_PLAYLIST_URL_RE = /(?:^|[\/_.-])(?:sub|subs|subtitle|subtitles|caption|captions|vtt|srt|thumb|thumbs|thumbnail|thumbnails|storyboard|sprite|preview|trickplay|bif|audio[_-]?only)(?:[\/_.-]|\?|$)|[?&](?:type|kind)=audio(?:&|$)/i;
const SEGMENT_EXT_RE = /\.(ts|m4s|m4a|aac|vtt|srt|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot)(\?|$)/i;
const M3U8_CANDIDATE_RE = /https?:\\?\/\\?\/[^\s"'<>`]+\.m3u8[^\s"'<>`\\]*/gi;
const SUB_URL_CANDIDATE_RE = /https?:\\?\/\\?\/[^\s"'<>`]+\.(?:vtt|srt)(?:\?[^\s"'<>`\\]*)?/gi;
const STANDALONE_SUB_URL_RE = /\.(?:vtt|srt)(?:\?|$)/i;
const SUB_NOISE_RE = /(?:thumb|thumbs|thumbnail|thumbnails|storyboard|sprite|sprites|preview|trickplay|bif|chapter|chapters|seek|(?:seg|segment|chunk|part|frag)[_-]?\d+|_\d{3,}\.vtt)/i;
const BASE64_URL_RE = /atob\s*\(\s*["']([A-Za-z0-9+/=]{24,})["']\s*\)/g;

const SUB_LANG_TOKENS: Array<{ code: string; name: string; re: RegExp }> = [
  { code: 'ar', name: 'العربية', re: /(?:^|[\/_.\-?&=#])(?:ar|ara|arabic|عرب)(?:$|[\/_.\-&])/i },
  { code: 'en', name: 'English', re: /(?:^|[\/_.\-?&=#])(?:en|eng|english)(?:$|[\/_.\-&])/i },
  { code: 'tr', name: 'Türkçe', re: /(?:^|[\/_.\-?&=#])(?:tr|tur|turkish)(?:$|[\/_.\-&])/i },
  { code: 'fr', name: 'Français', re: /(?:^|[\/_.\-?&=#])(?:fr|fre|fra|french)(?:$|[\/_.\-&])/i },
  { code: 'es', name: 'Español', re: /(?:^|[\/_.\-?&=#])(?:es|spa|spanish)(?:$|[\/_.\-&])/i },
  { code: 'de', name: 'Deutsch', re: /(?:^|[\/_.\-?&=#])(?:de|ger|deu|german)(?:$|[\/_.\-&])/i },
  { code: 'it', name: 'Italiano', re: /(?:^|[\/_.\-?&=#])(?:it|ita|italian)(?:$|[\/_.\-&])/i },
  { code: 'pt', name: 'Português', re: /(?:^|[\/_.\-?&=#])(?:pt|por|portuguese)(?:$|[\/_.\-&])/i },
  { code: 'ru', name: 'Русский', re: /(?:^|[\/_.\-?&=#])(?:ru|rus|russian)(?:$|[\/_.\-&])/i },
  { code: 'ja', name: '日本語', re: /(?:^|[\/_.\-?&=#])(?:ja|jpn|japanese)(?:$|[\/_.\-&])/i },
];

export function inferSubtitleMeta(urlStr: string, explicitLabel?: string, explicitLang?: string): { language: string; label: string } {
  const hint = `${explicitLang || ''} ${explicitLabel || ''} ${urlStr}`.trim();
  for (const entry of SUB_LANG_TOKENS) {
    if (entry.re.test(hint)) {
      return { language: entry.code, label: explicitLabel?.trim() || entry.name };
    }
  }
  const cleanLang = (explicitLang || '').trim().toLowerCase().slice(0, 8);
  return {
    language: cleanLang || 'en',
    label: explicitLabel?.trim() || (cleanLang ? cleanLang.toUpperCase() : 'Subtitles'),
  };
}

export function isCapturableSubtitleUrl(urlStr: string): boolean {
  if (!/^https?:\/\//i.test(urlStr)) return false;
  if (!STANDALONE_SUB_URL_RE.test(urlStr)) return false;
  if (SUB_NOISE_RE.test(urlStr) || AD_PATH_RE.test(urlStr) || isBlockedHostname(urlStr)) return false;
  return true;
}

function unescapeCandidateUrl(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&')
    .replace(/\\+$/, '')
    .trim();
}

export function sortCapturedSubtitles(list: ResolvedSubtitle[]): ResolvedSubtitle[] {
  return [...list].sort((a, b) => {
    if (a.language === 'ar' && b.language !== 'ar') return -1;
    if (b.language === 'ar' && a.language !== 'ar') return 1;
    if (a.language === 'en' && b.language !== 'en') return -1;
    if (b.language === 'en' && a.language !== 'en') return 1;
    return a.label.localeCompare(b.label);
  }).slice(0, 12);
}

function extractSubtitlesFromHtml(html: string): ResolvedSubtitle[] {
  const found = new Map<string, ResolvedSubtitle>();
  // Structured player config tracks: {"file":"...vtt","label":"English","kind":"captions"}
  const trackObjRe = /\{[^{}]*?"(?:file|url|src)"\s*:\s*"([^"]+\.(?:vtt|srt)[^"]*)"[^{}]*\}/gi;
  let tm: RegExpExecArray | null;
  while ((tm = trackObjRe.exec(html)) !== null) {
    const u = unescapeCandidateUrl(tm[1]);
    if (!isCapturableSubtitleUrl(u)) continue;
    if (/\b(?:kind|type)\s*"\s*:\s*"(?:thumbnails?|chapters?|metadata)"/i.test(tm[0])) continue;
    const labelMatch = /"(?:label|name|title)"\s*:\s*"([^"]+)"/i.exec(tm[0]);
    const langMatch = /"(?:srclang|lang|language)"\s*:\s*"([^"]+)"/i.exec(tm[0]);
    const meta = inferSubtitleMeta(u, labelMatch?.[1], langMatch?.[1]);
    if (!found.has(u)) found.set(u, { url: u, ...meta });
  }

  for (const m of html.match(SUB_URL_CANDIDATE_RE) || []) {
    const u = unescapeCandidateUrl(m);
    if (!isCapturableSubtitleUrl(u) || found.has(u)) continue;
    found.set(u, { url: u, ...inferSubtitleMeta(u) });
  }
  return sortCapturedSubtitles(Array.from(found.values()));
}

export type PlaylistKind = 'master' | 'media' | 'invalid';
export type SegmentHealth = 'alive' | 'dead' | 'unknown';

const DEAD_SEGMENT_STATUSES = new Set([401, 403, 404, 410, 451]);
const SAFE_PROBE_HEADER_KEYS = new Set(['user-agent', 'referer', 'origin', 'cookie', 'accept', 'accept-language']);

function sanitizeProbeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { 'User-Agent': DEFAULT_UA };
  for (const [k, v] of Object.entries(headers || {})) {
    const lower = k.toLowerCase();
    if (SAFE_PROBE_HEADER_KEYS.has(lower) && v) {
      out[k] = v;
    }
  }
  return out;
}

function isHtmlBlockBody(bodyHead: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  const trimmed = bodyHead.trimStart().toLowerCase();
  if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<head')) {
    return true;
  }
  return /just a moment\.\.\.|attention required!|website access blocked|access denied/i.test(bodyHead);
}

/**
 * Extracts the first variant playlist URL or first media segment URI from an HLS playlist.
 */
export function extractFirstMediaUri(
  playlistBody: string,
  baseUrl: string
): { kind: 'variant' | 'segment'; url: string } | null {
  const lines = playlistBody.split(/\r?\n/);
  let expectVariant = false;
  let expectSegment = false;
  let mapUri: string | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        expectVariant = true;
      } else if (line.startsWith('#EXTINF')) {
        expectSegment = true;
      } else if (line.startsWith('#EXT-X-MAP:') && !mapUri) {
        const m = /URI="([^"]+)"/i.exec(line);
        if (m?.[1]) mapUri = m[1];
      }
      continue;
    }

    try {
      const resolved = new URL(line, baseUrl).href;
      if (expectVariant) return { kind: 'variant', url: resolved };
      if (expectSegment) {
        if (mapUri) {
          return { kind: 'segment', url: new URL(mapUri, baseUrl).href };
        }
        return { kind: 'segment', url: resolved };
      }
    } catch {
      return null;
    }
  }

  if (mapUri) {
    try {
      return { kind: 'segment', url: new URL(mapUri, baseUrl).href };
    } catch {
      return null;
    }
  }
  return null;
}

async function fetchChunkHealth(
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs = 2200
): Promise<SegmentHealth> {
  try {
    const res = await fetch(targetUrl, {
      headers: { ...sanitizeProbeHeaders(headers), Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (DEAD_SEGMENT_STATUSES.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      return 'dead';
    }
    if (res.status === 405 || res.status === 416) {
      await res.body?.cancel().catch(() => {});
      return 'unknown';
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return 'unknown';
    }

    const ct = res.headers.get('content-type') || '';
    let headText = '';
    let firstBytes = Buffer.alloc(0);
    if (res.body) {
      const reader = res.body.getReader();
      try {
        const { value } = await reader.read();
        if (value) {
          firstBytes = Buffer.from(value.subarray(0, 512));
          headText = firstBytes.toString('utf8');
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }

    if (isHtmlBlockBody(headText, ct)) return 'dead';
    if (/\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(targetUrl) && isDisguisedImageBytes(firstBytes)) {
      return 'dead';
    }
    return 'alive';
  } catch {
    return 'unknown';
  }
}

/**
 * Tri-state first-segment reachability probe (Alive | Dead | Unknown).
 * Drops hosts whose master/variant playlists return 200 OK while their actual
 * media segment CDN returns 403/404 or a Cloudflare HTML block page, without
 * penalizing transient network timeouts ('unknown').
 */
export async function probeStreamReachability(
  streamUrl: string,
  headers: Record<string, string>,
  prefetchedBody?: string
): Promise<SegmentHealth> {
  if (!/^https?:\/\//i.test(streamUrl)) return 'unknown';

  const hdrs = sanitizeProbeHeaders(headers);
  if (/\.mp4(?:\?|$)/i.test(streamUrl) && !prefetchedBody?.includes('#EXTM3U')) {
    return fetchChunkHealth(streamUrl, hdrs, 2200);
  }

  let body = prefetchedBody;
  let effectiveUrl = streamUrl;

  if (!body) {
    try {
      const res = await fetch(streamUrl, { headers: hdrs, signal: AbortSignal.timeout(2000) });
      if (DEAD_SEGMENT_STATUSES.has(res.status)) return 'dead';
      if (!res.ok) return 'unknown';
      const ct = res.headers.get('content-type') || '';
      body = await res.text();
      effectiveUrl = res.url || streamUrl;
      if (isHtmlBlockBody(body.slice(0, 512), ct) || !body.includes('#EXTM3U')) return 'dead';
    } catch {
      return 'unknown';
    }
  }

  let nextUri = extractFirstMediaUri(body, effectiveUrl);
  if (nextUri?.kind === 'variant') {
    try {
      const varRes = await fetch(nextUri.url, { headers: hdrs, signal: AbortSignal.timeout(2000) });
      if (DEAD_SEGMENT_STATUSES.has(varRes.status)) return 'dead';
      if (!varRes.ok) return 'unknown';
      const ct = varRes.headers.get('content-type') || '';
      const varBody = await varRes.text();
      const varUrl = varRes.url || nextUri.url;
      if (isHtmlBlockBody(varBody.slice(0, 512), ct) || !varBody.includes('#EXTM3U')) return 'dead';
      nextUri = extractFirstMediaUri(varBody, varUrl);
    } catch {
      return 'unknown';
    }
  }

  if (nextUri?.kind === 'segment') {
    return fetchChunkHealth(nextUri.url, hdrs, 2200);
  }

  return 'unknown';
}

function isDisguisedImageBytes(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // MPEG-TS starts with sync byte 0x47
  if (buf[0] === 0x47) return false;
  // JPEG (FF D8 FF), PNG (89 50 4E 47), GIF (47 49 46 38), WebP (RIFF....WEBP)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    // Allow PNG-wrapped MPEG-TS ("tsDa" chunk)
    return !buf.subarray(0, Math.min(buf.length, 256)).includes('tsDa');
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

/**
 * Distinguish true video HLS playlists (preferring multi-variant #EXT-X-STREAM-INF masters)
 * from WebVTT subtitle playlists, thumbnail storyboards, audio-only tracks, and HTML error pages.
 * Disguised .jpg/.png/.webp segment URLs used by anti-hotlink video CDNs (e.g. Vidrift) are
 * allowed through here unless the playlist/URL clearly marks image-only thumbnails; magic-byte
 * inspection in probeStreamReachability rejects real image files.
 */
export function classifyPlaylist(url: string, body: string): PlaylistKind {
  if (!body || !body.includes('#EXTM3U')) return 'invalid';
  if (body.includes('#EXT-X-STREAM-INF')) return 'master';
  if (NON_VIDEO_PLAYLIST_URL_RE.test(url)) return 'invalid';
  if (/#EXT-X-IMAGES-ONLY/i.test(body)) return 'invalid';

  const hasSubtitleOrBifSegments = /\.(?:vtt|srt|webvtt|bif)(?:\?|$)/im.test(body);
  if (hasSubtitleOrBifSegments) return 'invalid';

  const hasThumbnailImageSegments = /(?:thumb|thumbs|thumbnail|storyboard|sprite|trickplay|preview)[^\r\n]*\.(?:jpe?g|png|webp|gif)(?:\?|$)/im.test(body);
  if (hasThumbnailImageSegments) return 'invalid';

  const hasAudioOnlySegments = /\.(?:aac|mp3|m4a|ogg|opus)(?:\?|$)/im.test(body)
    && !/\.(?:ts|m4s|mp4|fmp4|jpe?g|png|webp)(?:\?|$)/im.test(body);
  if (hasAudioOnlySegments) return 'invalid';

  if (body.includes('#EXTINF:') || body.includes('#EXT-X-TARGETDURATION') || body.includes('#EXT-X-KEY')) {
    return 'media';
  }
  return 'invalid';
}

export function extractExpiresAtMs(url: string, defaultTtlMs: number): number {
  const expiresMatch = url.match(/(?:^|[?&])(?:expires|exp|e)=(\d{9,13})(?:&|$)/i);
  if (!expiresMatch) return Date.now() + defaultTtlMs;
  const raw = parseInt(expiresMatch[1], 10);
  if (isNaN(raw)) return Date.now() + defaultTtlMs;
  const expMs = raw > 2000000000 ? raw : raw * 1000;
  const diff = expMs - Date.now();
  if (diff > 0 && diff < defaultTtlMs) {
    return Date.now() + Math.max(30000, diff - 45000);
  }
  return Date.now() + defaultTtlMs;
}

export function isBlockedHostname(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    for (const suffix of BLOCKED_HOST_SUFFIXES) {
      if (host === suffix || host.endsWith('.' + suffix)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function needsIframeWrapper(url: string): boolean {
  return /vidrift\.net/i.test(url);
}

function buildIframeHostHtml(embedUrl: string): string {
  const safeUrl = embedUrl
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html><html><body style="margin:0;background:#000"><iframe src="${safeUrl}" allow="autoplay; fullscreen; encrypted-media" referrerpolicy="origin" style="width:100%;height:100%;border:0"></iframe></body></html>`;
}

export class StreamResolver {
  private cache = new Map<string, ResolvedStream>();
  private expiredMeta = new Map<string, { req: ResolveRequest; savedAt: number }>();
  private pending = new Map<string, Promise<ResolvedStream>>();
  private providerLatencyMs = new Map<string, number>();
  private activeBrowsers = 0;
  private waitQueue: Array<() => void> = [];
  private readonly MAX_CONCURRENT_BROWSERS = 3;
  private readonly MAX_QUEUE_WAIT_MS = 8000;
  private readonly CACHE_TTL_MS = 15 * 60 * 1000;
  private readonly EXPIRED_META_TTL_MS = 4 * 60 * 60 * 1000;
  private readonly MAX_CACHE_ENTRIES = 300;
  private readonly IDLE_CLOSE_MS = 4 * 60 * 1000;

  private sharedBrowser: Browser | null = null;
  private sharedBrowserPromise: Promise<Browser> | null = null;
  private idleCloseTimer: NodeJS.Timeout | null = null;

  private clearIdleTimer(): void {
    if (this.idleCloseTimer) {
      clearTimeout(this.idleCloseTimer);
      this.idleCloseTimer = null;
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.activeBrowsers > 0 || !this.sharedBrowser) return;
    this.idleCloseTimer = setTimeout(() => {
      if (this.activeBrowsers === 0 && this.pending.size === 0 && this.sharedBrowser) {
        console.log('[StreamResolver] Closing idle Chromium instance to free RAM');
        void this.close();
      }
    }, this.IDLE_CLOSE_MS);
    this.idleCloseTimer.unref?.();
  }

  public async acquireSharedBrowser(): Promise<Browser> {
    this.clearIdleTimer();
    if (this.sharedBrowser && this.sharedBrowser.isConnected()) {
      return this.sharedBrowser;
    }
    if (this.sharedBrowserPromise) {
      return this.sharedBrowserPromise;
    }

    this.sharedBrowserPromise = (async () => {
      try {
        const browserPath = this.getBrowserPath();
        const launchOptions: any = {
          headless: true,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-software-rasterizer',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-default-apps',
            '--disable-sync',
            '--disable-translate',
            '--no-first-run',
            '--metrics-recording-only',
            '--mute-audio',
            '--autoplay-policy=no-user-gesture-required',
            '--disable-web-security',
            '--disable-blink-features=AutomationControlled',
            '--window-size=800,600',
          ],
        };

        if (browserPath) {
          launchOptions.executablePath = browserPath;
        }

        const launchPromise = chromium.launch(launchOptions);
        let timedOut = false;
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => {
            timedOut = true;
            reject(new Error('Chromium launch timed out'));
          }, 12000)
        );
        const b = await Promise.race([
          launchPromise.then((browser) => {
            if (timedOut) {
              void browser.close().catch(() => {});
            }
            return browser;
          }),
          timeoutPromise,
        ]);
        b.on('disconnected', () => {
          this.sharedBrowser = null;
        });
        this.sharedBrowser = b;
        return b;
      } finally {
        this.sharedBrowserPromise = null;
      }
    })();

    return this.sharedBrowserPromise;
  }

  private getBrowserPath(): string | undefined {
    const paths = [
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
    ];
    return paths.find((p) => fs.existsSync(p));
  }

  private getGenericKey(req: { tmdbId: number; kind: 'movie' | 'series'; season?: number; episode?: number }): string {
    return req.kind === 'series'
      ? `series-${req.tmdbId}-s${req.season ?? 1}e${req.episode ?? 1}`
      : `movie-${req.tmdbId}`;
  }

  private getCacheKey(req: ResolveRequest): string {
    const base = this.getGenericKey(req);
    if (req.targetUrl) {
      const hash = crypto.createHash('sha256').update(req.targetUrl).digest('hex').slice(0, 16);
      return `${base}-t-${hash}`;
    }
    return req.provider ? `${base}-p-${req.provider.toLowerCase().replace(/[^a-z0-9]/g, '')}` : base;
  }

  /** Map a provider display name (e.g. "Vidrift (Native Sniffer)") back to its registry id. */
  private providerIdFromName(name: string): string | undefined {
    const compact = name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!compact) return undefined;
    for (const adapter of providerRegistry.getAll()) {
      const id = adapter.id.toLowerCase().replace(/[^a-z0-9]/g, '');
      const adapterName = adapter.name
        .replace(/\s*\([^)]*\)/g, '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      if (
        compact === id ||
        compact === adapterName ||
        compact.startsWith(id) ||
        (adapterName !== '' && compact.startsWith(adapterName))
      ) {
        return adapter.id;
      }
    }
    return undefined;
  }

  /** Custom/target streams have no registry entry and are always allowed. */
  private isProviderAllowed(name: string): boolean {
    const id = this.providerIdFromName(name);
    return !id || providerRegistry.isEnabled(id);
  }

  private pruneCache(): void {
    const now = Date.now();
    for (const [k, item] of this.cache.entries()) {
      if (now >= item.expiresAt) {
        this.rememberExpiredMeta(item);
        this.cache.delete(k);
      }
    }
    while (this.cache.size > this.MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      const oldItem = this.cache.get(oldestKey);
      if (oldItem) this.rememberExpiredMeta(oldItem);
      this.cache.delete(oldestKey);
    }
    for (const [id, meta] of this.expiredMeta.entries()) {
      if (now - meta.savedAt > this.EXPIRED_META_TTL_MS) {
        this.expiredMeta.delete(id);
      }
    }
  }

  private rememberExpiredMeta(item: ResolvedStream): void {
    if (!item.tmdbId && !item.targetUrl) return;
    this.expiredMeta.set(item.id, {
      req: {
        tmdbId: item.tmdbId,
        kind: item.kind,
        season: item.season,
        episode: item.episode,
        provider: item.provider,
        targetUrl: item.targetUrl,
      },
      savedAt: Date.now(),
    });
  }

  private storeInCache(primaryKey: string, genericKey: string, stream: ResolvedStream): void {
    this.pruneCache();
    this.cache.set(primaryKey, stream);
    this.cache.set(`id:${stream.id}`, stream);
    this.rememberExpiredMeta(stream);
    if (!stream.targetUrl && primaryKey !== genericKey) {
      this.cache.set(genericKey, stream);
    }
  }

  private recordProviderLatency(providerName: string, ms: number): void {
    const id = providerName.toLowerCase();
    const prev = this.providerLatencyMs.get(id);
    const ema = prev === undefined ? ms : Math.round(prev * 0.6 + ms * 0.4);
    this.providerLatencyMs.set(id, ema);
  }

  /**
   * Wait briefly in queue if all Chromium slots are busy instead of failing immediately.
   */
  async acquireBrowserSlot(): Promise<void> {
    if (this.activeBrowsers < this.MAX_CONCURRENT_BROWSERS) {
      this.activeBrowsers++;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waitQueue.indexOf(onFree);
        if (idx >= 0) this.waitQueue.splice(idx, 1);
        reject(new Error(`Too many concurrent stream resolutions (max ${this.MAX_CONCURRENT_BROWSERS}). Try again in a moment.`));
      }, this.MAX_QUEUE_WAIT_MS);

      const onFree = () => {
        clearTimeout(timer);
        this.activeBrowsers++;
        resolve();
      };

      this.waitQueue.push(onFree);
    });
  }

  releaseBrowserSlot(): void {
    this.activeBrowsers = Math.max(0, this.activeBrowsers - 1);
    const next = this.waitQueue.shift();
    if (next) {
      next();
    } else {
      this.scheduleIdleClose();
    }
  }

  /**
   * Register a stream resolved directly (e.g. from HiAnime or TrailerSniffer)
   */
  registerDirectStream(stream: ResolvedStream): void {
    const key = stream.tmdbId === 0 && stream.id ? `id:${stream.id}` : this.getGenericKey(stream);
    this.storeInCache(key, key, stream);
  }

  /**
   * Evict an expired or invalid stream from cache immediately.
   */
  evict(streamId: string): void {
    for (const [key, item] of this.cache.entries()) {
      if (item.id === streamId) {
        this.rememberExpiredMeta(item);
        this.cache.delete(key);
      }
    }
    this.cache.delete(`id:${streamId}`);
  }

  /**
   * Low-priority background prewarm: only runs when cache missed and resolver is idle.
   */
  prewarm(req: ResolveRequest): void {
    const snifferEnabled = process.env.ENABLE_STREAM_SNIFFER !== 'false' && process.env.DISABLE_SNIFFER !== 'true';
    if (!snifferEnabled) return;
    if (this.getCached(req)) return;
    if (this.activeBrowsers >= 1 || this.pending.size >= 1) return;
    void this.resolve(req).catch(() => {});
  }

  /**
   * Resolves a media item to its direct HLS stream URL.
   */
  async resolve(req: ResolveRequest): Promise<ResolvedStream> {
    const snifferEnabled = process.env.ENABLE_STREAM_SNIFFER !== 'false' && process.env.DISABLE_SNIFFER !== 'true';
    if (!snifferEnabled) {
      throw new Error('Stream sniffer is temporarily disabled via ENABLE_STREAM_SNIFFER=false');
    }

    const key = this.getCacheKey(req);
    const genericKey = this.getGenericKey(req);
    const now = Date.now();

    // 1. Check specific or generic in-memory cache
    const cached = this.cache.get(key) || (!req.targetUrl ? this.cache.get(genericKey) : undefined);
    if (cached && now < cached.expiresAt) {
      if (this.isProviderAllowed(cached.provider)) {
        console.log(`[StreamResolver] Cache hit for ${key}`);
        return cached;
      }
      console.log(
        `[StreamResolver] Ignoring cached stream from disabled provider ${cached.provider}`
      );
      this.evict(cached.id);
    }

    // 2. Deduplicate identical concurrent resolutions
    const inflight = this.pending.get(key) || (!req.targetUrl ? this.pending.get(genericKey) : undefined);
    if (inflight) {
      console.log(`[StreamResolver] Joining in-flight resolution for ${key}`);
      const result = await inflight;
      if (!this.isProviderAllowed(result.provider)) {
        throw new Error(`${result.provider} is currently disabled`);
      }
      return result;
    }

    // 3. Start multi-tier resolution
    const promise = this.resolveMultiTier(req, key);
    this.pending.set(key, promise);

    try {
      const result = await promise;
      if (!this.isProviderAllowed(result.provider)) {
        throw new Error(`${result.provider} is currently disabled`);
      }
      this.storeInCache(key, genericKey, result);
      return result;
    } finally {
      this.pending.delete(key);
    }
  }

  getById(streamId: string): ResolvedStream | undefined {
    const direct = this.cache.get(`id:${streamId}`);
    if (direct && Date.now() < direct.expiresAt) return direct;
    for (const item of this.cache.values()) {
      if (item.id === streamId && Date.now() < item.expiresAt) return item;
    }
    return undefined;
  }

  async reResolveById(streamId: string): Promise<ResolvedStream | undefined> {
    let targetReq: ResolveRequest | undefined;
    const direct = this.cache.get(`id:${streamId}`);
    if (direct) {
      targetReq = {
        tmdbId: direct.tmdbId,
        kind: direct.kind,
        season: direct.season,
        episode: direct.episode,
        provider: direct.provider,
        targetUrl: direct.targetUrl,
      };
    } else {
      for (const item of this.cache.values()) {
        if (item.id === streamId) {
          targetReq = {
            tmdbId: item.tmdbId,
            kind: item.kind,
            season: item.season,
            episode: item.episode,
            provider: item.provider,
            targetUrl: item.targetUrl,
          };
          break;
        }
      }
    }
    if (!targetReq) {
      const saved = this.expiredMeta.get(streamId);
      if (saved && Date.now() - saved.savedAt <= this.EXPIRED_META_TTL_MS) {
        targetReq = saved.req;
      }
    }
    if (!targetReq) return undefined;

    // Evict ALL cache keys (primary, generic, and id:) before re-resolving so stale URLs are never reused
    this.evict(streamId);
    return this.resolve(targetReq);
  }

  getActiveBrowserCount(): number {
    return this.activeBrowsers;
  }

  getCached(req: ResolveRequest): ResolvedStream | undefined {
    const now = Date.now();
    const key = this.getCacheKey(req);
    const cached = this.cache.get(key) || (!req.targetUrl && !req.provider ? this.cache.get(this.getGenericKey(req)) : undefined);
    if (cached && now < cached.expiresAt && this.isProviderAllowed(cached.provider)) {
      return cached;
    }
    return undefined;
  }

  private buildProviderTargets(req: ResolveRequest): Array<{ id: string; name: string; url: string; referer: string }> {
    const s = req.season ?? 1;
    const e = req.episode ?? 1;
    const isSeries = req.kind === 'series';

    if (req.targetUrl) {
      if (req.provider && !this.isProviderAllowed(req.provider)) {
        throw new Error(`Provider ${req.provider} is currently disabled`);
      }
      const u = req.targetUrl;
      let referer = 'https://movizlands.com/';
      if (!/(liiivideo|vidspeed|abyssplayer|vidmoly)/i.test(u)) {
        try { referer = new URL(u).origin + '/'; } catch {}
      }
      return [{
        id: (req.provider || 'target').toLowerCase(),
        name: req.provider || 'Target',
        url: req.targetUrl,
        referer,
      }];
    }

    const isArab = req.provider && /arab|moviz|seed|liiivideo|vidspeed|abyssplayer|vidmoly/i.test(req.provider);
    if (isArab) {
      throw new Error('Cannot sniff Arabic provider without a targetUrl');
    }

    const candidates = [
      {
        id: 'vidrift',
        name: 'Vidrift',
        url: isSeries
          ? `https://embed.vidrift.net/embed/tv/${req.tmdbId}/${s}/${e}?title=true&hide=next,episodes,cast`
          : `https://embed.vidrift.net/embed/movie/${req.tmdbId}?title=true&hide=next,episodes,cast`,
        referer: 'https://embed.vidrift.net/',
      },
      {
        id: 'aether',
        name: 'Aether',
        url: isSeries
          ? `https://aether.ist/media/tmdb-tv-${req.tmdbId}/${s}/${e}`
          : `https://aether.ist/media/tmdb-movie-${req.tmdbId}`,
        referer: 'https://aether.ist/',
      },
      {
        id: 'vixsrc',
        name: 'VixSrc',
        url: isSeries
          ? `https://vixsrc.to/tv/${req.tmdbId}/${s}/${e}`
          : `https://vixsrc.to/movie/${req.tmdbId}`,
        referer: 'https://vixsrc.to/',
      },
    ];

    // Never fall back to disabled providers: an empty pool means native
    // resolution must fail so playback reflects the user's provider choices
    // instead of silently using a provider that was turned off.
    const pool = candidates.filter((c) => providerRegistry.isEnabled(c.id));
    if (pool.length === 0) {
      throw new Error('No enabled general providers available for native playback');
    }

    // Smart dynamic ranking: combine explicit hint, providerHealth score/cooldown, and observed EMA latency
    const preferred = req.provider?.toLowerCase();
    return pool.sort((a, b) => {
      const aRequested = preferred && (a.id.includes(preferred) || preferred.includes(a.id)) ? 1 : 0;
      const bRequested = preferred && (b.id.includes(preferred) || preferred.includes(b.id)) ? 1 : 0;
      if (aRequested !== bRequested) return bRequested - aRequested;

      const aCooldown = providerHealth.isProviderInCooldown(a.id) ? 1 : 0;
      const bCooldown = providerHealth.isProviderInCooldown(b.id) ? 1 : 0;
      if (aCooldown !== bCooldown) return aCooldown - bCooldown;

      const aScore = providerHealth.getProviderScore(a.id);
      const bScore = providerHealth.getProviderScore(b.id);
      if (Math.abs(aScore - bScore) > 0.12) return bScore - aScore;

      const aLat = this.providerLatencyMs.get(a.id) ?? 4000;
      const bLat = this.providerLatencyMs.get(b.id) ?? 4000;
      return aLat - bLat;
    });
  }

  /**
   * Zero-browser Tier-0 fast extraction for Aether (races Meridian + Rock backend APIs directly).
   * Avoids Aether SPA sequential failing scrapers (Ghost/Lil/Lul) that otherwise burn 10-18s before playback.
   */
  private async fastHttpExtractAether(
    target: { id: string; name: string; url: string; referer: string }
  ): Promise<{ url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null> {
    const tvMatch = target.url.match(/tmdb-tv-(\d+)\/(\d+)\/(\d+)/i);
    const movieMatch = target.url.match(/tmdb-movie-(\d+)/i);
    if (!tvMatch && !movieMatch) return null;

    const aetherHeaders = {
      'user-agent': DEFAULT_UA,
      origin: 'https://aether.ist',
      referer: 'https://aether.ist/',
    };
    const fetchHdrs = {
      'User-Agent': DEFAULT_UA,
      Origin: 'https://aether.ist',
      Referer: 'https://aether.ist/',
    };

    type AetherBackendSpec = {
      name: string;
      apiUrl: string;
      proxyHosts: string[];
      extract: (json: any) => { rawUrl: string; innerOrigin: string; subtitles?: ResolvedSubtitle[] } | null;
    };

    const meridianPath = tvMatch
      ? `/show/${tvMatch[1]}/${tvMatch[2]}/${tvMatch[3]}`
      : `/movie/${movieMatch![1]}`;
    const rockPath = tvMatch
      ? `/tv/${tvMatch[1]}/${tvMatch[2]}/${tvMatch[3]}`
      : `/movie/${movieMatch![1]}`;

    const backends: AetherBackendSpec[] = [
      {
        name: 'meridian',
        apiUrl: `https://meridian.raccoonunbutteredbagel.zip${meridianPath}`,
        proxyHosts: ['justice.raccoonunbutteredbagel.zip', 'just.raccoonunbutteredbagel.zip'],
        extract: (json) => {
          if (!json?.url || typeof json.url !== 'string') return null;
          let innerOrigin = 'https://cdn.kaxate.fun';
          try { innerOrigin = new URL(json.url).origin; } catch {}
          const subtitles: ResolvedSubtitle[] = Array.isArray(json.subtitles)
            ? json.subtitles
                .filter((s: any) => s?.url && typeof s.url === 'string')
                .map((s: any) => ({
                  url: s.url,
                  ...inferSubtitleMeta(s.url, s.language, s.language),
                }))
            : [];
          return { rawUrl: json.url, innerOrigin, subtitles };
        },
      },
      {
        name: 'rock',
        apiUrl: `https://rock.raccoonunbutteredbagel.zip${rockPath}`,
        proxyHosts: ['just.raccoonunbutteredbagel.zip', 'justice.raccoonunbutteredbagel.zip'],
        extract: (json) => {
          if (!json?.stream || typeof json.stream !== 'string') return null;
          const innerOrigin = /planetaryodyssey/i.test(json.stream)
            ? 'https://vidrock.to'
            : (() => { try { return new URL(json.stream).origin; } catch { return 'https://vidrock.to'; } })();
          return { rawUrl: json.stream, innerOrigin };
        },
      },
    ];

    const probeBackend = async (spec: AetherBackendSpec) => {
      const apiRes = await fetch(spec.apiUrl, {
        headers: fetchHdrs,
        signal: AbortSignal.timeout(4500),
      });
      if (!apiRes.ok) return null;
      const parsed = spec.extract(await apiRes.json());
      if (!parsed) return null;

      const innerReferer = parsed.innerOrigin.endsWith('/') ? parsed.innerOrigin : `${parsed.innerOrigin}/`;
      const encodedHdrs = encodeURIComponent(JSON.stringify({
        Origin: parsed.innerOrigin,
        Referer: spec.name === 'rock' && parsed.innerOrigin === 'https://vidrock.to' ? 'https://vidrock.to' : innerReferer,
      }));

      for (const host of spec.proxyHosts) {
        const proxyUrl = `https://${host}/m3u8-proxy?url=${encodeURIComponent(parsed.rawUrl)}&headers=${encodedHdrs}`;
        try {
          const check = await fetch(proxyUrl, {
            headers: fetchHdrs,
            signal: AbortSignal.timeout(3500),
          });
          if (!check.ok) continue;
          const text = await check.text();
          const kind = classifyPlaylist(proxyUrl, text);
          if (kind === 'invalid') continue;
          const health = await probeStreamReachability(check.url || proxyUrl, aetherHeaders, text);
          if (health === 'dead') continue;
          return {
            url: check.url || proxyUrl,
            headers: aetherHeaders,
            provider: target.name,
            ...(parsed.subtitles && parsed.subtitles.length > 0 ? { subtitles: parsed.subtitles } : {}),
          };
        } catch {
          // Try alternate m3u8-proxy host
        }
      }
      return null;
    };

    const winner = await new Promise<{ url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null>((resolveWinner) => {
      let settled = false;
      let remaining = backends.length;
      for (const backend of backends) {
        probeBackend(backend).then((hit) => {
          if (hit && !settled) {
            settled = true;
            resolveWinner(hit);
          } else if (--remaining === 0 && !settled) {
            resolveWinner(null);
          }
        }).catch(() => {
          if (--remaining === 0 && !settled) {
            resolveWinner(null);
          }
        });
      }
    });
    return winner;
  }

  /**
   * Tier 0: Fast HTTP HTML/script extraction without spinning up Chromium.
   * Extracts embedded .m3u8 URLs and confirms HTTP 200 + #EXTM3U header.
   */
  private async fastHttpExtractTarget(
    target: { id: string; name: string; url: string; referer: string }
  ): Promise<{ url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null> {
    if (needsIframeWrapper(target.url)) return null;
    if (target.id === 'aether' || target.url.includes('aether.ist')) {
      try {
        const hit = await this.fastHttpExtractAether(target);
        if (hit) return hit;
      } catch {}
      return null;
    }
    try {
      const res = await fetch(target.url, {
        headers: {
          'User-Agent': DEFAULT_UA,
          'Referer': target.referer,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(2200),
      });

      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('mpegurl')) {
        const body = await res.text();
        if (body.includes('#EXTM3U')) {
          const hitHeaders = { 'user-agent': DEFAULT_UA, referer: target.referer };
          const segHealth = await probeStreamReachability(res.url, hitHeaders, body);
          if (segHealth !== 'dead') {
            return {
              url: res.url,
              headers: hitHeaders,
              provider: target.name,
            };
          }
          console.warn(`[StreamResolver] Skipping ${target.name} (Tier-0 segment host dead)`);
        }
      }

      const html = await res.text();
      if (!html || html.includes('Just a moment...') || html.includes('Attention Required!')) {
        return null;
      }

      const extractedSubtitles = extractSubtitlesFromHtml(html);

      const rawMatches = new Set<string>();
      for (const m of html.match(M3U8_CANDIDATE_RE) || []) {
        rawMatches.add(unescapeCandidateUrl(m));
      }

      // Check simple base64 atob("...") strings containing m3u8
      let bMatch: RegExpExecArray | null;
      BASE64_URL_RE.lastIndex = 0;
      while ((bMatch = BASE64_URL_RE.exec(html)) !== null) {
        try {
          const decoded = Buffer.from(bMatch[1], 'base64').toString('utf8');
          if (/^https?:\/\/.+\.m3u8/i.test(decoded)) {
            rawMatches.add(decoded.trim());
          }
        } catch {}
      }

      // Prioritize master/playlist URLs and filter out ads, trackers, audio/sub/thumb playlists
      const candidates = Array.from(rawMatches)
        .filter((c) => !AD_PATH_RE.test(c) && !NON_VIDEO_PLAYLIST_URL_RE.test(c) && !isBlockedHostname(c))
        .sort((a, b) => {
          const aMaster = /master|index|playlist/i.test(a) ? 0 : 1;
          const bMaster = /master|index|playlist/i.test(b) ? 0 : 1;
          return aMaster - bMaster;
        });

      let firstMediaFallback: { url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null = null;
      for (const candidate of candidates) {
        try {
          const check = await fetch(candidate, {
            headers: {
              'User-Agent': DEFAULT_UA,
              'Referer': target.url,
              'Origin': new URL(target.url).origin,
            },
            signal: AbortSignal.timeout(2200),
          });
          if (!check.ok) continue;
          const text = await check.text();
          const kind = classifyPlaylist(candidate, text);
          if (kind === 'invalid') continue;
          const finalUrl = check.url || candidate;
          const hitHeaders = {
            'user-agent': DEFAULT_UA,
            referer: target.url,
            origin: new URL(target.url).origin,
          };
          const segHealth = await probeStreamReachability(finalUrl, hitHeaders, text);
          if (segHealth === 'dead') {
            console.warn(`[StreamResolver] Tier-0 candidate segment dead (${target.name}): ${finalUrl}`);
            continue;
          }
          const hit = {
            url: finalUrl,
            headers: hitHeaders,
            provider: target.name,
            ...(extractedSubtitles.length ? { subtitles: extractedSubtitles } : {}),
          };
          if (kind === 'master') return hit;
          if (!firstMediaFallback) firstMediaFallback = hit;
        } catch {
          // Try next candidate
        }
      }

      return firstMediaFallback;
    } catch {
      return null;
    }
  }

  private async resolveMultiTier(req: ResolveRequest, cacheKey: string): Promise<ResolvedStream> {
    const startTime = Date.now();
    const providerTargets = this.buildProviderTargets(req);

    // ── Tier 0: Zero-browser fast HTTP race (<500ms, 0 MB RAM) ──
    // Only skip Tier-0 if the caller explicitly requested a browser-only target (e.g. Vidrift).
    const explicitBrowserOnly = Boolean(req.provider || req.targetUrl) &&
      providerTargets.length > 0 &&
      needsIframeWrapper(providerTargets[0].url);
    const tier0Targets = explicitBrowserOnly
      ? []
      : providerTargets.filter((t) => !needsIframeWrapper(t.url)).slice(0, 2);
    if (tier0Targets.length > 0) {
      const httpWinner = await Promise.race([
        new Promise<{ url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null>((resolve) => {
          let remaining = tier0Targets.length;
          let done = false;
          for (const t of tier0Targets) {
            this.fastHttpExtractTarget(t)
              .then((hit) => {
                if (hit && !done) {
                  done = true;
                  resolve(hit);
                } else {
                  remaining--;
                  if (remaining === 0 && !done) resolve(null);
                }
              })
              .catch(() => {
                remaining--;
                if (remaining === 0 && !done) resolve(null);
              });
          }
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);

      if (httpWinner) {
        const elapsed = Date.now() - startTime;
        this.recordProviderLatency(httpWinner.provider, elapsed);
        const healthId = this.providerIdFromName(httpWinner.provider) || httpWinner.provider.toLowerCase();
        providerHealth.recordSuccess(healthId, httpWinner.url);
        console.log(`[StreamResolver] ⚡ Tier-0 HTTP winner: ${httpWinner.provider} in ${elapsed}ms (0 browser RAM)`);
        return this.buildResolvedStream(req, cacheKey, httpWinner);
      }
    }

    // ── Tier 1: Stealth Chromium Sniffer ───────────────────────────────────
    return this.sniffFromProvider(req, cacheKey, providerTargets, startTime);
  }

  private async sniffFromProvider(
    req: ResolveRequest,
    cacheKey: string,
    providerTargets: Array<{ id: string; name: string; url: string; referer: string }>,
    startTime: number
  ): Promise<ResolvedStream> {
    const isSingleAetherTarget = providerTargets.length === 1 && providerTargets[0].url.includes('aether.ist');
    const timeoutMs = parseInt(process.env.STREAM_RESOLVER_TIMEOUT || (isSingleAetherTarget ? '25000' : '22000'), 10);

    console.log(`[StreamResolver] Starting smart Chromium sniff for ${cacheKey} (${providerTargets.length} targets: ${providerTargets.map((t) => t.name).join(' → ')})`);
    await this.acquireBrowserSlot();
    let context: BrowserContext | null = null;

    try {
      const browser = await this.acquireSharedBrowser();
      context = await browser.newContext({
        viewport: { width: 800, height: 600 },
        deviceScaleFactor: 1,
        userAgent: DEFAULT_UA,
        locale: 'en-US',
        timezoneId: 'America/New_York',
        ignoreHTTPSErrors: true,
      });

      await context.addInitScript(() => {
        try {
          const win = globalThis as any;
          Object.defineProperty(win.navigator || {}, 'webdriver', { get: () => undefined });
          delete win.cdc_adoQpoasnfa76pfcZLmcfl_Array;
          delete win.cdc_adoQpoasnfa76pfcZLmcfl_Promise;
          delete win.cdc_adoQpoasnfa76pfcZLmcfl_Symbol;
          delete win.$chrome_asyncScriptInfo;
          delete win.$cdc_asdjflasutopfhvcZLmcfl_;
          if (win.navigator) {
            Object.defineProperty(win.navigator, 'plugins', {
              get: () => [
                { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
                { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
              ],
            });
            Object.defineProperty(win.navigator, 'languages', {
              get: () => ['en-US', 'en'],
            });
          }
        } catch {}
      });

      let resolvedResult: { url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null = null;

      for (let i = 0; i < providerTargets.length; i += 2) {
        if (resolvedResult) break;
        const remainingTime = timeoutMs - (Date.now() - startTime);
        if (remainingTime < 2500) break;

        const batch = providerTargets.slice(i, i + 2);
        console.log(`[StreamResolver] Racing batch: ${batch.map((b) => b.name).join(' vs ')}`);

        const abortController = new AbortController();

        const racePromises = batch.map(async (target) => {
          if (!context) return null;
          let page: Page | null = null;
          const cleanupTimers: Array<ReturnType<typeof setTimeout>> = [];
          try {
            if (abortController.signal.aborted) return null;
            page = await context.newPage();

            const abortHandler = () => {
              while (cleanupTimers.length) clearTimeout(cleanupTimers.pop()!);
              if (page && !page.isClosed()) {
                page.close().catch(() => {});
              }
            };
            abortController.signal.addEventListener('abort', abortHandler, { once: true });

            let capturedUrl: string | undefined;
            const failedUrls = new Set<string>();
            const respondedUrls = new Set<string>();
            const capturedSubtitles = new Map<string, ResolvedSubtitle>();

            const recordSubtitleUrl = (subUrl: string, label?: string, lang?: string) => {
              if (!isCapturableSubtitleUrl(subUrl) || capturedSubtitles.has(subUrl)) return;
              capturedSubtitles.set(subUrl, { url: subUrl, ...inferSubtitleMeta(subUrl, label, lang) });
            };

            const useIframeHost = needsIframeWrapper(target.url);
            const hostUrl = 'https://nexusnights.local/embed-host';

            // Aggressive resource blocking: keep HTML/scripts/stylesheets/playlists only; abort media chunks/images/fonts/ads
            await page.route('**/*', (route) => {
              const reqObj = route.request();
              const url = reqObj.url();
              if (useIframeHost && url === hostUrl) {
                return route.fulfill({
                  status: 200,
                  contentType: 'text/html; charset=utf-8',
                  body: buildIframeHostHtml(target.url),
                }).catch(() => {});
              }
              if (abortController.signal.aborted || capturedUrl) {
                return route.abort().catch(() => {});
              }
              const type = reqObj.resourceType();

              if (type === 'texttrack' || isCapturableSubtitleUrl(url)) {
                recordSubtitleUrl(url);
                return route.abort().catch(() => {});
              }

              if (type === 'image' || type === 'font' || type === 'manifest' || type === 'eventsource') {
                return route.abort().catch(() => {});
              }

              // Never waste bandwidth downloading .ts/.m4s/.aac segments or images inside headless Chromium
              if (SEGMENT_EXT_RE.test(url)) {
                return route.abort().catch(() => {});
              }

              if (isBlockedHostname(url)) {
                return route.abort().catch(() => {});
              }

              if ((AD_PATH_RE.test(url) || NON_VIDEO_PLAYLIST_URL_RE.test(url)) && !url.includes('#EXT-X-STREAM-INF')) {
                return route.abort().catch(() => {});
              }

              return route.continue().catch(() => {});
            }).catch(() => {});

            page.on('popup', (popup) => { void popup.close().catch(() => {}); });

            const streamPromise = new Promise<{ url: string; headers: Record<string, string> }>((resolve) => {
              if (!page) return;
              let mediaFallback: { url: string; headers: Record<string, string> } | null = null;
              let mediaGraceTimer: ReturnType<typeof setTimeout> | null = null;

              const finishWin = (winnerObj: { url: string; headers: Record<string, string> }) => {
                if (capturedUrl || abortController.signal.aborted) return;
                capturedUrl = winnerObj.url;
                if (mediaGraceTimer) { clearTimeout(mediaGraceTimer); mediaGraceTimer = null; }
                resolve(winnerObj);
              };

              page.on('requestfailed', (reqObj) => {
                failedUrls.add(reqObj.url());
              });

              // Validate responses to avoid false-positive 403/404, VTT/audio/storyboard playlists, or Cloudflare decoys
              page.on('response', async (res) => {
                if (abortController.signal.aborted || capturedUrl) return;
                const u = res.url();
                const status = res.status();
                if (status < 200 || status >= 400) {
                  failedUrls.add(u);
                  return;
                }

                const cType = (res.headers()['content-type'] || '').toLowerCase();
                if (u.includes('.vtt') || u.includes('.jpg') || u.includes('.png') || AD_PATH_RE.test(u) || NON_VIDEO_PLAYLIST_URL_RE.test(u)) {
                  return;
                }

                const isM3u8 =
                  cType.includes('mpegurl') ||
                  u.includes('.m3u8') ||
                  u.includes('/playlist/') ||
                  u.includes('.urlset');

                if (isM3u8) {
                  respondedUrls.add(u);
                  let playlistKind: PlaylistKind = 'invalid';
                  let playlistBody: string | undefined;
                  try {
                    const body = await res.text();
                    playlistBody = body;
                    playlistKind = classifyPlaylist(u, body);
                  } catch {
                    // Opaque/streamed response; accept if explicitly mpegurl/.m3u8 and not subtitle/audio URL
                    if (cType.includes('mpegurl') || u.includes('.m3u8')) {
                      playlistKind = /master|index|playlist/i.test(u) ? 'master' : 'media';
                    }
                  }

                  if (playlistKind === 'invalid' || capturedUrl || abortController.signal.aborted) return;

                  const reqHeaders = res.request().headers();
                  const segHealth = await probeStreamReachability(u, reqHeaders, playlistBody);
                  if (segHealth === 'dead') {
                    failedUrls.add(u);
                    console.warn(`[StreamResolver] Chromium skipping dead segment host (${target.name}): ${u}`);
                    return;
                  }
                  if (capturedUrl || abortController.signal.aborted) return;

                  const hit = { url: u, headers: reqHeaders };
                  if (playlistKind === 'master') {
                    finishWin(hit);
                    return;
                  }

                  // Valid video media playlist: wait briefly (280ms) in case a multi-quality master arrives next
                  if (!mediaFallback) {
                    mediaFallback = hit;
                    mediaGraceTimer = setTimeout(() => {
                      if (mediaFallback) finishWin(mediaFallback);
                    }, 280);
                    cleanupTimers.push(mediaGraceTimer);
                  }
                  return;
                }

                // Direct MP4 fallback (ignore tiny <256KB ad bumpers)
                const resType = res.request().resourceType();
                if ((resType === 'media' || u.includes('.mp4')) && u.includes('.mp4')) {
                  const len = Number(res.headers()['content-length'] || '0');
                  if (len > 0 && len < 262144) return;
                  const reqHeaders = res.request().headers();
                  const mp4Health = await probeStreamReachability(u, reqHeaders);
                  if (mp4Health === 'dead') {
                    failedUrls.add(u);
                    return;
                  }
                  if (capturedUrl || abortController.signal.aborted) return;
                  finishWin({ url: u, headers: reqHeaders });
                }
              });

              // Fallback capture on direct media request only if response was opaque and did NOT return HTTP >= 400
              page.on('request', (request) => {
                if (abortController.signal.aborted || capturedUrl) return;
                const u = request.url();
                if (isCapturableSubtitleUrl(u)) {
                  recordSubtitleUrl(u);
                }
                if ((u.includes('.m3u8') || u.includes('/playlist/')) && !AD_PATH_RE.test(u) && !NON_VIDEO_PLAYLIST_URL_RE.test(u) && !SEGMENT_EXT_RE.test(u)) {
                  const reqTimer = setTimeout(() => {
                    if (!capturedUrl && !abortController.signal.aborted && !failedUrls.has(u) && !respondedUrls.has(u)) {
                      finishWin({ url: u, headers: request.headers() });
                    }
                  }, 650);
                  cleanupTimers.push(reqTimer);
                }
              });
            });

            const triggerPlayInFrame = async (frame: any) => {
              if (!page || page.isClosed() || capturedUrl || abortController.signal.aborted) return;
              await frame.evaluate(() => {
                try {
                  const doc = (globalThis as any).document;
                  if (!doc) return;
                  const btn = doc.querySelector(
                    '.vjs-big-play-button, .jw-icon-display, [data-plyr="play"], button[aria-label*="Play" i], .play-button, #play'
                  );
                  if (btn && typeof btn.click === 'function') btn.click();
                  const v = doc.querySelector('video');
                  if (v) {
                    v.muted = true;
                    v.play().catch(() => {});
                  }
                } catch {}
              }).catch(() => {});
            };

            const triggerPlayAll = async () => {
              if (!page || page.isClosed() || capturedUrl || abortController.signal.aborted) return;
              await Promise.all(page.frames().map((f) => triggerPlayInFrame(f)));
            };

            // Trigger play dynamically when embedded player iframes attach/navigate
            page.on('framenavigated', (frame) => {
              if (!capturedUrl && !abortController.signal.aborted) {
                const frameTimer = setTimeout(() => void triggerPlayInFrame(frame), 120);
                cleanupTimers.push(frameTimer);
              }
            });

            const pageTimeout = Math.min(
              providerTargets.length === 1 ? (target.url.includes('aether.ist') ? 22000 : 12000) : 9000,
              Math.max(4000, remainingTime - 500)
            );
            await page.goto(useIframeHost ? hostUrl : target.url, {
              waitUntil: 'domcontentloaded',
              timeout: pageTimeout,
              ...(useIframeHost ? {} : { referer: target.referer }),
            });

            await triggerPlayAll();
            const timer1 = setTimeout(() => void triggerPlayAll(), 450);
            cleanupTimers.push(timer1);

            let waitTimer: ReturnType<typeof setTimeout> | null = null;
            const res = await Promise.race([
              streamPromise,
              new Promise<null>((r) => {
                waitTimer = setTimeout(() => r(null), pageTimeout);
                cleanupTimers.push(waitTimer);
              }),
              new Promise<null>((r) => {
                if (abortController.signal.aborted) r(null);
                else abortController.signal.addEventListener('abort', () => r(null), { once: true });
              }),
            ]);

            if (waitTimer) clearTimeout(waitTimer);
            clearTimeout(timer1);
            abortController.signal.removeEventListener('abort', abortHandler);

            if (res && !abortController.signal.aborted) {
              // Also collect lazily-loaded DOM <track> subtitles across frames before closing the page
              if (page && !page.isClosed()) {
                await Promise.race([
                  Promise.all(page.frames().map(async (f) => {
                    try {
                      const domTracks = await f.evaluate(() => {
                        const doc = (globalThis as any).document;
                        if (!doc) return [];
                        return Array.from(doc.querySelectorAll('track[src]')).map((el: any) => ({
                          src: String(el.src || el.getAttribute('src') || ''),
                          label: String(el.label || el.getAttribute('label') || ''),
                          srclang: String(el.srclang || el.getAttribute('srclang') || ''),
                          kind: String(el.kind || el.getAttribute('kind') || '').toLowerCase(),
                        }));
                      });
                      for (const t of domTracks) {
                        if (t.kind === 'thumbnails' || t.kind === 'chapters' || t.kind === 'metadata') continue;
                        if (t.src) recordSubtitleUrl(t.src, t.label, t.srclang);
                      }
                    } catch {}
                  })),
                  new Promise<void>((r) => setTimeout(r, 120)),
                ]);
              }
              const subtitles = capturedSubtitles.size > 0
                ? sortCapturedSubtitles(Array.from(capturedSubtitles.values()))
                : undefined;
              return { ...res, provider: target.name, ...(subtitles ? { subtitles } : {}) };
            }
            if (!abortController.signal.aborted) {
              providerHealth.recordFailure({
                provider: target.id,
                sourceUrl: target.url,
                failureType: 'http_timeout',
                timestamp: Date.now(),
                errorDetails: 'sniffer_timeout_or_no_stream',
              });
            }
            return null;
          } catch {
            return null;
          } finally {
            while (cleanupTimers.length) clearTimeout(cleanupTimers.pop()!);
            if (page && !page.isClosed()) {
              await page.close().catch(() => {});
            }
          }
        });

        const winner = await new Promise<{ url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] } | null>((resolveWinner) => {
          let pendingCount = racePromises.length;
          for (const p of racePromises) {
            p.then((result) => {
              if (result && !abortController.signal.aborted) {
                abortController.abort();
                resolveWinner(result);
              } else {
                pendingCount--;
                if (pendingCount === 0 && !abortController.signal.aborted) {
                  resolveWinner(null);
                }
              }
            }).catch(() => {
              pendingCount--;
              if (pendingCount === 0 && !abortController.signal.aborted) {
                resolveWinner(null);
              }
            });
          }
        });

        if (winner) {
          const elapsed = Date.now() - startTime;
          this.recordProviderLatency(winner.provider, elapsed);
          const healthId = this.providerIdFromName(winner.provider) || winner.provider.toLowerCase();
          providerHealth.recordSuccess(healthId, winner.url);
          console.log(`[StreamResolver] ✅ Chromium winner: ${winner.provider} in ${elapsed}ms`);
          resolvedResult = winner;
          break;
        }
      }

      if (!resolvedResult) {
        throw new Error(`All providers failed for tmdbId=${req.tmdbId} kind=${req.kind}`);
      }

      return this.buildResolvedStream(req, cacheKey, resolvedResult);
    } finally {
      this.releaseBrowserSlot();
      if (context) await context.close().catch(() => {});
    }
  }

  private buildResolvedStream(
    req: ResolveRequest,
    cacheKey: string,
    result: { url: string; headers: Record<string, string>; provider: string; subtitles?: ResolvedSubtitle[] }
  ): ResolvedStream {
    const expiresAt = extractExpiresAtMs(result.url, this.CACHE_TTL_MS);
    const streamId = `stream-${crypto.createHash('sha256').update(cacheKey).digest('hex').slice(0, 20)}`;
    return {
      id: streamId,
      tmdbId: req.tmdbId,
      kind: req.kind,
      season: req.season,
      episode: req.episode,
      playlistUrl: result.url,
      headers: result.headers,
      createdAt: Date.now(),
      expiresAt,
      provider: result.provider,
      targetUrl: req.targetUrl,
      ...(result.subtitles?.length ? { subtitles: result.subtitles } : {}),
    };
  }

  public async close(): Promise<void> {
    this.clearIdleTimer();
    if (this.sharedBrowser) {
      try {
        await this.sharedBrowser.close();
      } catch {}
      this.sharedBrowser = null;
    }
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public getStats() {
    this.pruneCache();
    return {
      activeBrowsers: this.activeBrowsers,
      maxBrowsers: this.MAX_CONCURRENT_BROWSERS,
      queuedResolutions: this.waitQueue.length,
      browserRunning: Boolean(this.sharedBrowser && this.sharedBrowser.isConnected()),
      cachedStreams: this.cache.size,
      pendingResolutions: this.pending.size,
    };
  }
}

export const streamResolver = new StreamResolver();

process.once('SIGINT', () => void streamResolver.close());
process.once('SIGTERM', () => void streamResolver.close());
process.once('beforeExit', () => void streamResolver.close());
