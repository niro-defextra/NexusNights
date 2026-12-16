import { CHROME_UA } from '../../core/net/constants';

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

export const AD_PATH_RE = /[\b/._-](ads?|preroll|midroll|popads|vast|vpaid|beacon|track|syndication|telemetry|analytics|ping)[\b/._-]/i;
export const NON_VIDEO_PLAYLIST_URL_RE = /(?:^|[\/_.-])(?:sub|subs|subtitle|subtitles|caption|captions|vtt|srt|thumb|thumbs|thumbnail|thumbnails|storyboard|sprite|preview|trickplay|bif|audio[_-]?only)(?:[\/_.-]|\?|$)|(?:^|\/)audio(?:[_.-][^\/?#]*)?\.m3u8(?:\?|$)|[?&](?:type|kind)=audio(?:&|$)/i;
export const SEGMENT_EXT_RE = /\.(ts|m4s(?:\.p)?|m4a|aac|vtt|srt|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|eot)(\?|$)/i;
export const M3U8_CANDIDATE_RE = /https?:\\?\/\\?\/[^\s"'<>`]+\.m3u8[^\s"'<>`\\]*/gi;
export const BASE64_URL_RE = /atob\s*\(\s*["']([A-Za-z0-9+/=]{24,})["']\s*\)/g;

export type PlaylistKind = 'master' | 'media' | 'invalid';
export type SegmentHealth = 'alive' | 'dead' | 'unknown';

const DEAD_SEGMENT_STATUSES = new Set([401, 403, 404, 410, 451]);
const SAFE_PROBE_HEADER_KEYS = new Set(['user-agent', 'referer', 'origin', 'cookie', 'accept', 'accept-language']);

function sanitizeProbeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { 'User-Agent': CHROME_UA };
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
  baseUrl: string,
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

function isDisguisedImageBytes(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (buf[0] === 0x47) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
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

async function fetchChunkHealth(
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs = 2200,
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
 */
export async function probeStreamReachability(
  streamUrl: string,
  headers: Record<string, string>,
  prefetchedBody?: string,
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

export function needsIframeWrapper(url: string): boolean {
  return /vidrift\.net/i.test(url);
}

export function buildIframeHostHtml(embedUrl: string): string {
  const safeUrl = embedUrl
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html><html><body style="margin:0;background:#000"><iframe src="${safeUrl}" allow="autoplay; fullscreen; encrypted-media" referrerpolicy="origin" style="width:100%;height:100%;border:0"></iframe></body></html>`;
}
