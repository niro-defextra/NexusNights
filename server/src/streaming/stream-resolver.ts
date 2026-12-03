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
import fs from 'node:fs';
import { providerHealth } from './provider-health';
import { providerRegistry } from './provider-registry';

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
const SEGMENT_EXT_RE = /\.(ts|m4s|m4a|aac|vtt|srt|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot)(\?|$)/i;
const M3U8_CANDIDATE_RE = /https?:\/\/[^\s"'<>\\`]+\.m3u8[^\s"'<>\\`]*/gi;
const BASE64_URL_RE = /atob\s*\(\s*["']([A-Za-z0-9+/=]{24,})["']\s*\)/g;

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

export class StreamResolver {
  private cache = new Map<string, ResolvedStream>();
  private pending = new Map<string, Promise<ResolvedStream>>();
  private providerLatencyMs = new Map<string, number>();
  private activeBrowsers = 0;
  private waitQueue: Array<() => void> = [];
  private readonly MAX_CONCURRENT_BROWSERS = 3;
  private readonly MAX_QUEUE_WAIT_MS = 8000;
  private readonly CACHE_TTL_MS = 15 * 60 * 1000;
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

        const b = await chromium.launch(launchOptions);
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
      const hash = Buffer.from(req.targetUrl).toString('hex').slice(0, 12);
      return `${base}-t-${hash}`;
    }
    return req.provider ? `${base}-p-${req.provider.toLowerCase().replace(/[^a-z0-9]/g, '')}` : base;
  }

  private pruneCache(): void {
    const now = Date.now();
    for (const [k, item] of this.cache.entries()) {
      if (now >= item.expiresAt) {
        this.cache.delete(k);
      }
    }
    while (this.cache.size > this.MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }

  private storeInCache(primaryKey: string, genericKey: string, stream: ResolvedStream): void {
    this.pruneCache();
    this.cache.set(primaryKey, stream);
    this.cache.set(`id:${stream.id}`, stream);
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
  private async acquireBrowserSlot(): Promise<void> {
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

  private releaseBrowserSlot(): void {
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
      console.log(`[StreamResolver] Cache hit for ${key}`);
      return cached;
    }

    // 2. Deduplicate identical concurrent resolutions
    const inflight = this.pending.get(key) || (!req.targetUrl ? this.pending.get(genericKey) : undefined);
    if (inflight) {
      console.log(`[StreamResolver] Joining in-flight resolution for ${key}`);
      return inflight;
    }

    // 3. Start multi-tier resolution
    const promise = this.resolveMultiTier(req, key);
    this.pending.set(key, promise);

    try {
      const result = await promise;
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
    for (const [key, item] of this.cache.entries()) {
      if (item.id === streamId) {
        this.cache.delete(key);
        this.cache.delete(`id:${streamId}`);
        return this.resolve({
          tmdbId: item.tmdbId,
          kind: item.kind,
          season: item.season,
          episode: item.episode,
          provider: item.provider,
          targetUrl: item.targetUrl,
        });
      }
    }
    return undefined;
  }

  getActiveBrowserCount(): number {
    return this.activeBrowsers;
  }

  getCached(req: ResolveRequest): ResolvedStream | undefined {
    const now = Date.now();
    const key = this.getCacheKey(req);
    const cached = this.cache.get(key) || (!req.targetUrl ? this.cache.get(this.getGenericKey(req)) : undefined);
    if (cached && now < cached.expiresAt) {
      return cached;
    }
    return undefined;
  }

  private buildProviderTargets(req: ResolveRequest): Array<{ id: string; name: string; url: string; referer: string }> {
    const s = req.season ?? 1;
    const e = req.episode ?? 1;
    const isSeries = req.kind === 'series';

    if (req.targetUrl) {
      const u = req.targetUrl;
      let referer = 'https://movizland.online/';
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

    // Filter out providers disabled in Admin/ProvidersDashboard
    const enabled = candidates.filter((c) => providerRegistry.isEnabled(c.id));
    const pool = enabled.length > 0 ? enabled : candidates;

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
   * Tier 0: Fast HTTP HTML/script extraction without spinning up Chromium.
   * Extracts embedded .m3u8 URLs and confirms HTTP 200 + #EXTM3U header.
   */
  private async fastHttpExtractTarget(
    target: { id: string; name: string; url: string; referer: string }
  ): Promise<{ url: string; headers: Record<string, string>; provider: string } | null> {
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
          return {
            url: res.url,
            headers: { 'user-agent': DEFAULT_UA, referer: target.referer },
            provider: target.name,
          };
        }
      }

      const html = await res.text();
      if (!html || html.includes('Just a moment...') || html.includes('Attention Required!')) {
        return null;
      }

      const rawMatches = new Set<string>();
      for (const m of html.match(M3U8_CANDIDATE_RE) || []) {
        rawMatches.add(m.replace(/\\u002F/g, '/').replace(/\\/g, ''));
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

      for (const candidate of rawMatches) {
        if (AD_PATH_RE.test(candidate) || isBlockedHostname(candidate)) continue;
        try {
          const check = await fetch(candidate, {
            headers: {
              'User-Agent': DEFAULT_UA,
              'Referer': target.url,
              'Origin': new URL(target.url).origin,
            },
            signal: AbortSignal.timeout(2000),
          });
          if (!check.ok) continue;
          const text = await check.text();
          if (text.includes('#EXTM3U')) {
            return {
              url: candidate,
              headers: {
                'user-agent': DEFAULT_UA,
                referer: target.url,
                origin: new URL(target.url).origin,
              },
              provider: target.name,
            };
          }
        } catch {
          // Try next candidate
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  private async resolveMultiTier(req: ResolveRequest, cacheKey: string): Promise<ResolvedStream> {
    const startTime = Date.now();
    const providerTargets = this.buildProviderTargets(req);

    // ── Tier 0: Zero-browser fast HTTP race on top 2 targets ───────────────
    const tier0Targets = providerTargets.slice(0, 2);
    if (tier0Targets.length > 0) {
      const httpWinner = await new Promise<{ url: string; headers: Record<string, string>; provider: string } | null>((resolve) => {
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
      });

      if (httpWinner) {
        const elapsed = Date.now() - startTime;
        this.recordProviderLatency(httpWinner.provider, elapsed);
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
    const timeoutMs = parseInt(process.env.STREAM_RESOLVER_TIMEOUT || '22000', 10);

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

      let resolvedResult: { url: string; headers: Record<string, string>; provider: string } | null = null;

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
          try {
            if (abortController.signal.aborted) return null;
            page = await context.newPage();

            const abortHandler = () => {
              if (page && !page.isClosed()) {
                page.close().catch(() => {});
              }
            };
            abortController.signal.addEventListener('abort', abortHandler, { once: true });

            let capturedUrl: string | undefined;

            // Aggressive resource blocking: keep HTML/scripts/stylesheets/playlists only; abort media chunks/images/fonts/ads
            await page.route('**/*', (route) => {
              if (abortController.signal.aborted || capturedUrl) {
                return route.abort().catch(() => {});
              }
              const reqObj = route.request();
              const type = reqObj.resourceType();
              const url = reqObj.url();

              if (type === 'image' || type === 'font' || type === 'texttrack' || type === 'manifest' || type === 'eventsource') {
                return route.abort().catch(() => {});
              }

              // Never waste bandwidth downloading .ts/.m4s/.aac segments or images inside headless Chromium
              if (SEGMENT_EXT_RE.test(url)) {
                return route.abort().catch(() => {});
              }

              if (isBlockedHostname(url)) {
                return route.abort().catch(() => {});
              }

              if (AD_PATH_RE.test(url) && !url.includes('.m3u8')) {
                return route.abort().catch(() => {});
              }

              return route.continue().catch(() => {});
            }).catch(() => {});

            page.on('popup', (popup) => { void popup.close().catch(() => {}); });

            const streamPromise = new Promise<{ url: string; headers: Record<string, string> }>((resolve) => {
              if (!page) return;

              // Validate responses to avoid false-positive 403/404 or Cloudflare challenge decoys
              page.on('response', async (res) => {
                if (abortController.signal.aborted || capturedUrl) return;
                const status = res.status();
                if (status < 200 || status >= 400) return;

                const u = res.url();
                const cType = (res.headers()['content-type'] || '').toLowerCase();
                const isThumb = u.includes('.vtt') || u.includes('.jpg') || u.includes('.png');
                const isAd = AD_PATH_RE.test(u);
                if (isThumb || isAd) return;

                const isM3u8 =
                  cType.includes('mpegurl') ||
                  u.includes('.m3u8') ||
                  u.includes('/playlist/') ||
                  u.includes('.urlset');

                if (isM3u8) {
                  // Confirm response is genuine #EXTM3U (not HTML/JSON error returned with 200)
                  try {
                    const body = await res.text();
                    if (!body.includes('#EXTM3U')) return;
                  } catch {
                    // Opaque/streamed response; continue if URL explicitly carries .m3u8 or mpegurl CT
                    if (!cType.includes('mpegurl') && !u.includes('.m3u8')) return;
                  }

                  if (!capturedUrl && !abortController.signal.aborted) {
                    capturedUrl = u;
                    resolve({ url: u, headers: res.request().headers() });
                  }
                  return;
                }

                // Direct MP4 fallback (ignore tiny <256KB ad bumpers)
                const resType = res.request().resourceType();
                if ((resType === 'media' || u.includes('.mp4')) && u.includes('.mp4')) {
                  const len = Number(res.headers()['content-length'] || '0');
                  if (len > 0 && len < 262144) return;
                  if (!capturedUrl && !abortController.signal.aborted) {
                    capturedUrl = u;
                    resolve({ url: u, headers: res.request().headers() });
                  }
                }
              });

              // Fallback capture on direct media request if upstream blocks response body inspection
              page.on('request', (request) => {
                if (abortController.signal.aborted || capturedUrl) return;
                const u = request.url();
                if ((u.includes('.m3u8') || u.includes('/playlist/')) && !AD_PATH_RE.test(u) && !SEGMENT_EXT_RE.test(u)) {
                  // Wait 350ms to let response handler validate status; only fallback if response never fires
                  setTimeout(() => {
                    if (!capturedUrl && !abortController.signal.aborted) {
                      capturedUrl = u;
                      resolve({ url: u, headers: request.headers() });
                    }
                  }, 350);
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
                setTimeout(() => void triggerPlayInFrame(frame), 120);
              }
            });

            const pageTimeout = Math.min(9000, Math.max(4000, remainingTime - 500));
            await page.goto(target.url, {
              waitUntil: 'domcontentloaded',
              timeout: pageTimeout,
              referer: target.referer,
            });

            await triggerPlayAll();
            const timer1 = setTimeout(() => void triggerPlayAll(), 450);

            const res = await Promise.race([
              streamPromise,
              new Promise<null>((r) => setTimeout(() => r(null), pageTimeout)),
              new Promise<null>((r) => {
                if (abortController.signal.aborted) r(null);
                else abortController.signal.addEventListener('abort', () => r(null), { once: true });
              }),
            ]);

            clearTimeout(timer1);

            if (res && !abortController.signal.aborted) {
              return { ...res, provider: target.name };
            }
            return null;
          } catch {
            return null;
          } finally {
            if (page && !page.isClosed()) {
              await page.close().catch(() => {});
            }
          }
        });

        const winner = await new Promise<{ url: string; headers: Record<string, string>; provider: string } | null>((resolveWinner) => {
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
    result: { url: string; headers: Record<string, string>; provider: string }
  ): ResolvedStream {
    let ttl = this.CACHE_TTL_MS;
    const expiresMatch = result.url.match(/expires=(\d+)/);
    if (expiresMatch) {
      const expSec = parseInt(expiresMatch[1], 10);
      if (!isNaN(expSec)) {
        const expMs = expSec > 2000000000 ? expSec : expSec * 1000;
        const diff = expMs - Date.now();
        if (diff > 0 && diff < ttl) {
          ttl = Math.max(30000, diff - 60000);
        }
      }
    }

    const streamId = `stream-${Buffer.from(cacheKey).toString('hex').slice(0, 16)}`;
    return {
      id: streamId,
      tmdbId: req.tmdbId,
      kind: req.kind,
      season: req.season,
      episode: req.episode,
      playlistUrl: result.url,
      headers: result.headers,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttl,
      provider: result.provider,
      targetUrl: req.targetUrl,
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
