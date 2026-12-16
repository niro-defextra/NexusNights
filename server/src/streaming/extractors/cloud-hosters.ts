/**
 * Shared Cloud-Hoster Extractors & Datacenter-Resilient HTTP Helpers
 *
 * Powers 4KHDHub, MoviesDrive, and HDHub4u with:
 *  - Dynamic domain discovery via phisher98/TVVVV/domains.json
 *  - Optional outbound HTTP CONNECT proxy support (PROVIDER_PROXY_URL) for blocked datacenter IPs
 *  - Parallel mirror probing on HubCloud (prioritizing FSL/R2/Workers/Googleusercontent over PixelDrain)
 *  - GDFlix (Instant DL / FastDL / Googleusercontent / CFLARE / DriveBot) extraction
 *  - Strict CAM / Telecine / PreDVD release filtering
 */

import http from 'node:http';
import tls from 'node:tls';
import type { ProviderMediaRequest } from '../types';
import { getTmdbInfo } from '../adapters/dizibal/tmdb';
import { CHROME_UA, BROWSER_NAV_HEADERS } from '../../core/net/constants';
import { getSharedTmdb } from '../../core/net/tmdb-hub';

export { CHROME_UA };
export const BROWSER_HEADERS: Record<string, string> = BROWSER_NAV_HEADERS;

const DEFAULT_FETCH_TIMEOUT_MS = 6000;
const PROBE_TIMEOUT_MS = 4500;
const DOMAINS_TTL_MS = 2 * 60 * 60 * 1000;

export interface DynamicDomains {
  fourkhdhub: string;
  moviesdrive: string;
  hdhub4u: string;
  hubcloud: string;
  gdflix: string;
}

const DEFAULT_DOMAINS: DynamicDomains = {
  fourkhdhub: 'https://4khdhub.one',
  moviesdrive: 'https://new6.moviesdrive.cyou',
  hdhub4u: 'https://new18.hdhub4u.cl',
  hubcloud: 'https://hubcloud.mov',
  gdflix: 'https://new11.gdflix.io',
};

let cachedDomains: { data: DynamicDomains; exp: number } | null = null;
let inflightDomains: Promise<DynamicDomains> | null = null;

function cleanOrigin(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && /^https?:\/\//i.test(raw)) {
    return raw.trim().replace(/\/+$/, '');
  }
  return fallback;
}

export async function getDynamicDomains(): Promise<DynamicDomains> {
  if (cachedDomains && Date.now() < cachedDomains.exp) {
    return cachedDomains.data;
  }
  if (inflightDomains) return inflightDomains;

  inflightDomains = (async () => {
    try {
      const res = await fetch('https://raw.githubusercontent.com/phisher98/TVVVV/main/domains.json', {
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        const data: DynamicDomains = {
          fourkhdhub: cleanOrigin(json['4khdhub'], DEFAULT_DOMAINS.fourkhdhub),
          moviesdrive: cleanOrigin(json['moviesdrive'], DEFAULT_DOMAINS.moviesdrive),
          hdhub4u: cleanOrigin(json['HDHUB4u'] ?? json['hdhub4u'], DEFAULT_DOMAINS.hdhub4u),
          hubcloud: cleanOrigin(json['hubcloud'], DEFAULT_DOMAINS.hubcloud),
          gdflix: cleanOrigin(json['gdflix'], DEFAULT_DOMAINS.gdflix),
        };
        cachedDomains = { data, exp: Date.now() + DOMAINS_TTL_MS };
        return data;
      }
    } catch {
      /* fallback below */
    }
    const fallback = cachedDomains?.data ?? DEFAULT_DOMAINS;
    cachedDomains = { data: fallback, exp: Date.now() + 10 * 60 * 1000 };
    return fallback;
  })().finally(() => {
    inflightDomains = null;
  });

  return inflightDomains;
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#8211;/g, '-')
    .replace(/&#8217;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

export function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function normalizeTitle(title: string): string {
  return decodeHtmlEntities(title)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/•.*$/, ' ')
    .replace(/\b(19|20)\d{2}\b\s*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

export function isSimilarTitle(candidateTitle: string, targets: string[]): number {
  const cardNorm = normalizeTitle(candidateTitle);
  if (!cardNorm) return -1;

  let best = -1;
  for (const t of targets) {
    const targetNorm = normalizeTitle(t);
    if (!targetNorm) continue;
    if (cardNorm === targetNorm) {
      best = Math.max(best, 100);
      continue;
    }
    const dist = levenshtein(cardNorm, targetNorm);
    const maxAllowed = Math.min(2, Math.floor(Math.min(cardNorm.length, targetNorm.length) / 5));
    if (dist <= maxAllowed) {
      best = Math.max(best, 85 - dist * 10);
    }
  }
  return best;
}

/** Detect low-grade theatrical CAM / Telesync / Telecine / PreDVD / Line audio releases. */
export function isCamRelease(text: string): boolean {
  return /\b(?:hdcam|camrip|cam-?rip|hdts|hdtc|telesync|telecine|predvd|pre-?dvd|dvdscr|screener|workprint|v2-?hdtc|clean-?cam|hqcam|line(?:\s+audio)?)\b|(?:^|[.\s_(-])(?:cam|ts|tc)(?:[.\s_)-]|$)/i.test(
    text || '',
  );
}

export function rot13(input: string): string {
  return input.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl.slice(0, 60);
  }
}

export function isCloudflareChallengeHtml(html: string): boolean {
  return /just a moment\.\.\.|cf-browser-verification|attention required! \| cloudflare|enable javascript and cookies to continue/i.test(
    html,
  );
}

export function formatHttpFailure(prefix: string, targetUrl: string, status: number, body = ''): string {
  const cfTag = isCloudflareChallengeHtml(body) ? ' Cloudflare challenge' : '';
  return `${prefix}(${safeHost(targetUrl)}) HTTP ${status}${cfTag}`;
}

export function parseSizeGb(text: string): number {
  const m = text.match(/(\d+(?:\.\d+)?)\s*(GB|MB)\b/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  return m[2].toUpperCase() === 'GB' ? val : val / 1024;
}

export function parseAudioTracks(text: string): Array<{ language: string; label: string }> {
  const tracks: Array<{ language: string; label: string }> = [];
  const lower = text.toLowerCase();
  const defs: Array<[RegExp, string, string]> = [
    [/\b(english|eng)\b/i, 'eng', 'English'],
    [/\b(hindi|hin)\b/i, 'hin', 'Hindi'],
    [/\b(tamil|tam)\b/i, 'tam', 'Tamil'],
    [/\b(telugu|tel)\b/i, 'tel', 'Telugu'],
    [/\b(japanese|jpn)\b/i, 'jpn', 'Japanese'],
    [/\b(korean|kor)\b/i, 'kor', 'Korean'],
    [/\b(spanish|spa|esp)\b/i, 'spa', 'Spanish'],
    [/\b(french|fre|fra)\b/i, 'fra', 'French'],
  ];
  for (const [re, language, label] of defs) {
    if (re.test(lower)) tracks.push({ language, label });
  }
  if (tracks.length === 0 && /\b(multi|dual)\b/i.test(lower)) {
    tracks.push({ language: 'eng', label: 'Multi-Audio (English)' });
  }
  return tracks;
}

/**
 * Optional HTTP CONNECT tunnel fetch when PROVIDER_PROXY_URL is configured (e.g. Cloudflare WARP
 * local proxy http://127.0.0.1:40000 or user-configured residential proxy on datacenter VPS).
 */
async function proxyConnectRequest(
  targetUrl: string,
  proxyUrl: string,
  headers: Record<string, string>,
  method: string,
  timeoutMs: number,
  maxRedirects = 5,
): Promise<{ status: number; url: string; headers: Record<string, string>; body: Buffer }> {
  const target = new URL(targetUrl);
  const proxy = new URL(proxyUrl);
  const isHttps = target.protocol === 'https:';
  const targetPort = Number(target.port) || (isHttps ? 443 : 80);
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);

  const authHeader =
    proxy.username || proxy.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
      : undefined;

  const execOnce = () =>
    new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Proxy request timeout')), timeoutMs);
      const cleanup = () => clearTimeout(timer);

      if (!isHttps) {
        const req = http.request(
          {
            host: proxy.hostname,
            port: proxyPort,
            method,
            path: target.href,
            headers: {
              ...headers,
              Host: target.host,
              ...(authHeader ? { 'Proxy-Authorization': authHeader } : {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            let bytes = 0;
            res.on('data', (c: Buffer) => {
              chunks.push(c);
              bytes += c.length;
              if (bytes >= 2 * 1024 * 1024 || headers['Range']) {
                res.destroy();
              }
            });
            res.on('end', () => {
              cleanup();
              resolve({
                status: res.statusCode || 0,
                headers: res.headers as Record<string, string>,
                body: Buffer.concat(chunks),
              });
            });
            res.on('close', () => {
              cleanup();
              resolve({
                status: res.statusCode || 0,
                headers: res.headers as Record<string, string>,
                body: Buffer.concat(chunks),
              });
            });
          },
        );
        req.on('error', (err) => {
          cleanup();
          reject(err);
        });
        req.end();
        return;
      }

      const connectReq = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:${targetPort}`,
        headers: authHeader ? { 'Proxy-Authorization': authHeader } : undefined,
      });

      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          cleanup();
          reject(new Error(`Proxy CONNECT ${res.statusCode}`));
          return;
        }
        const tlsSock = tls.connect({ socket, servername: target.hostname }, () => {
          const reqPath = `${target.pathname}${target.search}`;
          const lines = [`${method} ${reqPath} HTTP/1.1`, `Host: ${target.host}`, 'Connection: close'];
          for (const [k, v] of Object.entries(headers)) {
            lines.push(`${k}: ${v}`);
          }
          lines.push('', '');
          tlsSock.write(lines.join('\r\n'));
        });

        const chunks: Buffer[] = [];
        let total = 0;
        tlsSock.on('data', (c: Buffer) => {
          chunks.push(c);
          total += c.length;
          if (total >= 2 * 1024 * 1024 || (headers['Range'] && total >= 4096)) {
            tlsSock.end();
          }
        });
        tlsSock.on('end', () => {
          cleanup();
          const raw = Buffer.concat(chunks);
          const sep = raw.indexOf('\r\n\r\n');
          if (sep === -1) {
            reject(new Error('Malformed HTTP response over proxy'));
            return;
          }
          const headStr = raw.subarray(0, sep).toString('latin1');
          const [statusLine, ...hdrLines] = headStr.split('\r\n');
          const status = parseInt(statusLine.split(' ')[1] || '0', 10);
          const respHeaders: Record<string, string> = {};
          for (const hl of hdrLines) {
            const idx = hl.indexOf(':');
            if (idx > 0) {
              respHeaders[hl.slice(0, idx).trim().toLowerCase()] = hl.slice(idx + 1).trim();
            }
          }
          resolve({ status, headers: respHeaders, body: raw.subarray(sep + 4) });
        });
        tlsSock.on('error', (err) => {
          cleanup();
          reject(err);
        });
      });

      connectReq.on('error', (err) => {
        cleanup();
        reject(err);
      });
      connectReq.end();
    });

  const resp = await execOnce();
  if (resp.status >= 300 && resp.status < 400 && resp.headers.location && maxRedirects > 0) {
    const nextUrl = new URL(resp.headers.location, targetUrl).href;
    return proxyConnectRequest(nextUrl, proxyUrl, headers, method, timeoutMs, maxRedirects - 1);
  }
  return { ...resp, url: targetUrl };
}

export async function providerFetchText(
  url: string,
  referer?: string,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<{ status: number; url: string; text: string }> {
  const headers: Record<string, string> = { ...BROWSER_HEADERS };
  if (referer) headers['Referer'] = referer;

  const proxyUrl = process.env.PROVIDER_PROXY_URL?.trim();
  if (proxyUrl) {
    try {
      const r = await proxyConnectRequest(url, proxyUrl, headers, 'GET', timeoutMs);
      return { status: r.status, url: r.url, text: r.body.toString('utf8') };
    } catch {
      /* fallback to direct fetch if local proxy is offline */
    }
  }

  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, url: res.url, text: await res.text() };
}

export interface MediaMetadata {
  title: string;
  originalTitle: string;
  year: number | null;
  imdbId?: string;
}

const imdbCache = new Map<string, { imdbId?: string; exp: number }>();
const episodeTitleCache = new Map<string, { title: string; exp: number }>();

export async function resolveTmdbImdbId(tmdbId: number, kind: 'movie' | 'series'): Promise<string | undefined> {
  const key = `${kind}-${tmdbId}`;
  const cached = imdbCache.get(key);
  if (cached && Date.now() < cached.exp) return cached.imdbId;

  const tmdb = getSharedTmdb();
  if (!tmdb.enabled) return undefined;

  try {
    const json = await tmdb.getExternalIds(kind === 'movie' ? 'movie' : 'tv', tmdbId);
    const imdbId = json?.imdb_id?.trim() || undefined;
    if (imdbCache.size >= 500) {
      const oldest = imdbCache.keys().next().value;
      if (oldest) imdbCache.delete(oldest);
    }
    imdbCache.set(key, { imdbId, exp: Date.now() + 12 * 3600 * 1000 });
    return imdbId;
  } catch {
    return undefined;
  }
}

export async function resolveMediaMetadata(req: ProviderMediaRequest): Promise<MediaMetadata> {
  const [tmdb, fetchedImdb] = await Promise.all([
    getTmdbInfo(req.tmdbId, req.kind === 'movie' ? 'movie' : 'tv'),
    req.imdbId ? Promise.resolve(req.imdbId) : resolveTmdbImdbId(req.tmdbId, req.kind),
  ]);

  if (tmdb.title) {
    const y = tmdb.year ? parseInt(tmdb.year, 10) : NaN;
    return {
      title: tmdb.title,
      originalTitle: tmdb.originalTitle || '',
      year: Number.isFinite(y) ? y : null,
      imdbId: req.imdbId || fetchedImdb,
    };
  }

  if (fetchedImdb) {
    try {
      const kindSlug = req.kind === 'movie' ? 'movie' : 'series';
      const res = await fetch(`https://v3-cinemeta.strem.io/meta/${kindSlug}/${fetchedImdb}.json`, {
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const json = (await res.json()) as { meta?: { name?: string; year?: string | number } };
        const name = json.meta?.name || '';
        const y = json.meta?.year ? parseInt(String(json.meta.year), 10) : NaN;
        if (name) {
          return { title: name, originalTitle: '', year: Number.isFinite(y) ? y : null, imdbId: fetchedImdb };
        }
      }
    } catch {
      /* ignore fallback error */
    }
  }

  return { title: '', originalTitle: '', year: null, imdbId: fetchedImdb };
}

export async function resolveTmdbEpisodeTitle(
  tmdbId: number,
  season: number,
  episode: number,
): Promise<string> {
  const key = `${tmdbId}-s${season}e${episode}`;
  const cached = episodeTitleCache.get(key);
  if (cached && Date.now() < cached.exp) return cached.title;

  const tmdb = getSharedTmdb();
  if (!tmdb.enabled) return '';

  try {
    const json = await tmdb.getEpisodeDetail(tmdbId, season, episode, 'en-US');
    const title = (json?.name || '').trim();
    if (episodeTitleCache.size >= 500) {
      const oldest = episodeTitleCache.keys().next().value;
      if (oldest) episodeTitleCache.delete(oldest);
    }
    episodeTitleCache.set(key, { title, exp: Date.now() + 2 * 60 * 60 * 1000 });
    return title;
  } catch {
    return '';
  }
}

export interface ResolvedDirectStream {
  url: string;
  referer: string;
  isMkv: boolean;
}

export async function resolveDirectOrUnwrapVideoUrl(
  url: string,
  referer: string,
  reasons: string[],
  allowUnwrap = true,
  useRange = true,
): Promise<{ url: string; supportsRange: boolean } | null> {
  try {
    const headers: Record<string, string> = {
      ...BROWSER_HEADERS,
      Referer: referer,
    };
    if (useRange) headers['Range'] = 'bytes=0-15';

    const res = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if ((res.status === 405 || res.status === 416) && useRange) {
      await res.body?.cancel().catch(() => {});
      return await resolveDirectOrUnwrapVideoUrl(url, referer, reasons, allowUnwrap, false);
    }
    if (res.status !== 200 && res.status !== 206) {
      const snippet = await res.text().catch(() => '');
      reasons.push(formatHttpFailure('probe', res.url || url, res.status, snippet));
      return null;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // Unwrap HubCloud (?link=...) and GDFlix FastDL (?url=...) wrapper pages
    if (ct.includes('text/html')) {
      const finalUrl = res.url || url;
      if (!allowUnwrap) {
        await res.body?.cancel().catch(() => {});
        reasons.push(`probe(${safeHost(finalUrl)}) returned text/html`);
        return null;
      }
      try {
        const parsedUrl = new URL(finalUrl);
        const qTarget = parsedUrl.searchParams.get('link') || parsedUrl.searchParams.get('url');
        if (qTarget && /^https?:\/\//i.test(qTarget)) {
          await res.body?.cancel().catch(() => {});
          return await resolveDirectOrUnwrapVideoUrl(qTarget, finalUrl, reasons, false, useRange);
        }
      } catch {}

      const html = await res.text().catch(() => '');
      const directMatch = html.match(
        /https:\/\/(?:video-downloads\.googleusercontent\.com|[^"'\s<>]+\.r2\.cloudflarestorage\.com|[^"'\s<>]+\.workers\.dev)[^"'\s<>]*/i,
      );
      if (directMatch?.[0]) {
        return await resolveDirectOrUnwrapVideoUrl(
          decodeHtmlEntities(directMatch[0]),
          finalUrl,
          reasons,
          false,
          useRange,
        );
      }
      reasons.push(`probe(${safeHost(finalUrl)}) HTML without direct link`);
      return null;
    }

    if (ct.includes('application/json')) {
      await res.body?.cancel().catch(() => {});
      reasons.push(`probe(${safeHost(res.url || url)}) returned application/json`);
      return null;
    }

    // Read only the first chunk so 200-OK multi-GB streams without Range support never buffer into RAM
    if (res.body) {
      const reader = res.body.getReader();
      try {
        const { value } = await reader.read();
        if (value && value.length >= 4) {
          const head = Buffer.from(value.subarray(0, 8)).toString('utf8').trimStart().toLowerCase();
          if (head.startsWith('<!do') || head.startsWith('<htm') || head.startsWith('{')) {
            reasons.push(`probe(${safeHost(res.url || url)}) returned HTML/JSON body`);
            return null;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    return { url: res.url || url, supportsRange: res.status === 206 };
  } catch (err: any) {
    reasons.push(`probe(${safeHost(url)}) ${err?.name || 'Error'}: ${err?.message || err}`);
    return null;
  }
}

export async function unwrapRedirectUrl(rawUrl: string, referer: string): Promise<string> {
  if (/hubcloud\.|hubdrive\.|gdflix\.|only-apis\./i.test(rawUrl)) return rawUrl;
  const res = await providerFetchText(rawUrl, referer, 5000);
  if (/hubcloud\.|hubdrive\.|gdflix\.|only-apis\./i.test(res.url)) return res.url;
  if (res.status !== 200 || isCloudflareChallengeHtml(res.text)) {
    throw new Error(formatHttpFailure('unwrap', res.url || rawUrl, res.status, res.text));
  }

  const m = res.text.match(/'o','([^']+)'/);
  if (!m) {
    throw new Error(`unwrap(${safeHost(res.url || rawUrl)}) missing redirect token`);
  }

  const s1 = Buffer.from(m[1], 'base64').toString('utf8');
  const s2 = Buffer.from(s1, 'base64').toString('utf8');
  const s3 = rot13(s2);
  const s4 = Buffer.from(s3, 'base64').toString('utf8');
  const parsed = JSON.parse(s4) as { o?: string };
  if (!parsed?.o) {
    throw new Error(`unwrap(${safeHost(res.url || rawUrl)}) malformed payload`);
  }
  return Buffer.from(parsed.o, 'base64').toString('utf8');
}

export async function resolveHubCloud(
  hubCloudUrl: string,
  referer: string,
  isMkv: boolean,
  reasons: string[],
): Promise<ResolvedDirectStream | null> {
  let page = await providerFetchText(hubCloudUrl, referer);

  // If hardcoded host failed on a datacenter IP, retry using live domains.json hubcloud origin
  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    try {
      const domains = await getDynamicDomains();
      const target = new URL(hubCloudUrl);
      const liveOrigin = new URL(domains.hubcloud);
      if (target.hostname !== liveOrigin.hostname) {
        const altUrl = `${liveOrigin.origin}${target.pathname}${target.search}`;
        const retryPage = await providerFetchText(altUrl, referer);
        if (retryPage.status === 200 && !isCloudflareChallengeHtml(retryPage.text)) {
          page = retryPage;
        }
      }
    } catch {}
  }

  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    reasons.push(formatHttpFailure('hubcloud', page.url || hubCloudUrl, page.status, page.text));
    return null;
  }

  const varMatch = page.text.match(/var\s+url\s*=\s*'([^']+)'/);
  if (!varMatch?.[1]) {
    reasons.push(`hubcloud(${safeHost(page.url || hubCloudUrl)}) missing var url`);
    return null;
  }

  const linksPage = await providerFetchText(varMatch[1], page.url);
  if (linksPage.status !== 200 || isCloudflareChallengeHtml(linksPage.text)) {
    reasons.push(formatHttpFailure('linksPage', linksPage.url || varMatch[1], linksPage.status, linksPage.text));
    return null;
  }

  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const hostCandidates: Array<{ rank: number; url: string }> = [];
  let am: RegExpExecArray | null;

  while ((am = aRe.exec(linksPage.text))) {
    const attrs = am[1];
    const text = stripTags(am[2]);
    let href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href || !href.startsWith('http')) continue;
    if (/\/admin\b|t\.me\/|login/i.test(href) || /login|telegram/i.test(text)) continue;

    if (/pixeldrain/i.test(href)) {
      href = href.replace('/u/', '/api/file/');
    }

    // Prioritize datacenter-friendly CDNs (FSL/R2/Workers/Googleusercontent) above PixelDrain
    let rank = 0;
    if (/FSLv2|FSL Server/i.test(text) || /r2\.cloudflarestorage\.com/i.test(href)) rank = 100;
    else if (/Download File/i.test(text) || /workers\.dev/i.test(href)) rank = 95;
    else if (/Server\s*:\s*10Gbps|gpdl\.|pixel\.hubcloud/i.test(`${text} ${href}`)) rank = 90;
    else if (/PixelServer|pixeldrain/i.test(`${text} ${href}`)) rank = 55;
    else if (/Download/i.test(text)) rank = 50;
    else continue;

    hostCandidates.push({ rank, url: href });
  }

  if (hostCandidates.length === 0) {
    reasons.push(`linksPage(${safeHost(linksPage.url || varMatch[1])}) 0 mirror links`);
    return null;
  }

  hostCandidates.sort((a, b) => b.rank - a.rank);

  // Probe top 3 mirrors concurrently for sub-3s resolution, preferring HTTP 206 Range support
  const topBatch = hostCandidates.slice(0, 3);
  const outcomes = await Promise.allSettled(
    topBatch.map(async (cand) => {
      const probed = await resolveDirectOrUnwrapVideoUrl(cand.url, linksPage.url, reasons);
      return probed ? { cand, probed } : null;
    }),
  );

  let fallback200: ResolvedDirectStream | null = null;
  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled' || !outcome.value) continue;
    const { probed } = outcome.value;
    const resolved: ResolvedDirectStream = { url: probed.url, referer: linksPage.url, isMkv };
    if (probed.supportsRange) return resolved;
    if (!fallback200) fallback200 = resolved;
  }
  if (fallback200) return fallback200;

  // Fallback sequentially to any remaining mirrors if top 3 all failed
  for (const cand of hostCandidates.slice(3)) {
    const probed = await resolveDirectOrUnwrapVideoUrl(cand.url, linksPage.url, reasons);
    if (!probed) continue;
    return { url: probed.url, referer: linksPage.url, isMkv };
  }
  return null;
}

export async function resolveHubDriveToCloudUrl(
  hubDriveUrl: string,
  referer: string,
  reasons: string[],
): Promise<string | null> {
  const page = await providerFetchText(hubDriveUrl, referer);
  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    reasons.push(formatHttpFailure('hubdrive', page.url || hubDriveUrl, page.status, page.text));
    return null;
  }
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = aRe.exec(page.text))) {
    const label = stripTags(am[2]);
    const href = am[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (href && /HubCloud/i.test(label)) {
      return new URL(href, page.url || hubDriveUrl).href;
    }
  }
  reasons.push(`hubdrive(${safeHost(page.url || hubDriveUrl)}) missing HubCloud link`);
  return null;
}

/**
 * Resolve GDFlix / Only-APIs pages (`Instant DL` -> `fastdl-one.pages.dev/?url=...` / direct CDN).
 */
export async function resolveGdflix(
  gdflixUrl: string,
  referer: string,
  isMkv: boolean,
  reasons: string[],
): Promise<ResolvedDirectStream | null> {
  let page = await providerFetchText(gdflixUrl, referer);

  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    try {
      const domains = await getDynamicDomains();
      const target = new URL(gdflixUrl);
      const liveOrigin = new URL(domains.gdflix);
      if (target.hostname !== liveOrigin.hostname) {
        const altUrl = `${liveOrigin.origin}${target.pathname}${target.search}`;
        const retryPage = await providerFetchText(altUrl, referer);
        if (retryPage.status === 200 && !isCloudflareChallengeHtml(retryPage.text)) {
          page = retryPage;
        }
      }
    } catch {}
  }

  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    reasons.push(formatHttpFailure('gdflix', page.url || gdflixUrl, page.status, page.text));
    return null;
  }

  const pageUrl = page.url || gdflixUrl;
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const candidates: Array<{ rank: number; url: string }> = [];
  let am: RegExpExecArray | null;

  while ((am = aRe.exec(page.text))) {
    const label = stripTags(am[2]);
    const rawHref = am[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!rawHref || rawHref.startsWith('#') || /\/login|telegram|t\.me\//i.test(rawHref)) continue;

    let absHref: string;
    try {
      absHref = new URL(decodeHtmlEntities(rawHref), pageUrl).href;
    } catch {
      continue;
    }

    if (/Instant\s*DL|busycdn|instadl/i.test(`${label} ${absHref}`)) {
      candidates.push({ rank: 100, url: absHref });
    } else if (/FAST\s*CLOUD|Cloudflare/i.test(label) && !/\/cflare\//i.test(absHref)) {
      candidates.push({ rank: 85, url: absHref });
    } else if (/PixelDrain/i.test(`${label} ${absHref}`)) {
      candidates.push({ rank: 55, url: absHref.replace('/u/', '/api/file/') });
    }
  }

  if (candidates.length === 0) {
    reasons.push(`gdflix(${safeHost(pageUrl)}) 0 direct candidates`);
    return null;
  }

  candidates.sort((a, b) => b.rank - a.rank);
  for (const cand of candidates.slice(0, 3)) {
    const probed = await resolveDirectOrUnwrapVideoUrl(cand.url, pageUrl, reasons);
    if (probed) {
      return { url: probed.url, referer: pageUrl, isMkv };
    }
  }
  return null;
}
