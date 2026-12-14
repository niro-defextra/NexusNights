/**
 * HLS Stream Proxy
 * Proxies HLS manifests (.m3u8) and video segments (.ts / .m4s / .key)
 * with the required Referer and Origin headers to bypass CORS and hotlinking blocks.
 *
 * Auto re-resolve: when the upstream playlist returns 403/410 (token expired),
 * the proxy evicts the cache entry and kicks off a new browser resolution.
 */

import express, { type Request, type Response } from 'express';
import { Readable } from 'node:stream';
import { streamResolver, type ResolvedStream } from './stream-resolver';
import { trailerSniffer } from './trailer-sniffer';
import { getSegment, setSegment, SEGMENT_CACHE_MAX_ITEM_BYTES } from './segment-cache';
import { subtitleBufferToVtt } from '../library/subtitles';
import { isSafePublicUrl } from '../util/ssrf';

export const streamProxyRouter = express.Router();

export function isDiscordRequest(req: Request): boolean {
  if (req.query.discord === '1') return true;
  const referer = req.get('referer') || '';
  const origin = req.get('origin') || '';
  const xForwardedHost = req.get('x-forwarded-host') || '';
  const xForwardedUri = (req.headers['x-forwarded-uri'] as string) || '';
  const originalUrl = req.originalUrl || req.url || '';

  return (
    originalUrl.startsWith('/.proxy/') ||
    xForwardedUri.startsWith('/.proxy/') ||
    referer.includes('discordsays.com') ||
    origin.includes('discordsays.com') ||
    xForwardedHost.includes('discordsays.com')
  );
}

function rewriteManifest(manifestText: string, baseUrl: string, streamId: string, serverOrigin = '', isDiscord = false): string {
  const lines = manifestText.split('\n');
  const rewrittenLines: string[] = [];
  const prefix = isDiscord
    ? '/.proxy/api/stream-proxy/segment'
    : (serverOrigin ? `${serverOrigin}/api/stream-proxy/segment` : '/api/stream-proxy/segment');
  const discordQuery = isDiscord ? '&discord=1' : '';

  for (let line of lines) {
    const trimmed = line.trim();

    // Handle URI attributes in tags like #EXT-X-KEY or #EXT-X-MEDIA
    if (trimmed.startsWith('#') && trimmed.includes('URI="')) {
      const rewrittenTag = trimmed.replace(/URI="([^"]+)"/g, (_match, uri) => {
        try {
          const absoluteUrl = new URL(uri, baseUrl).href;
          const proxiedUrl = `${prefix}?id=${streamId}&url=${encodeURIComponent(absoluteUrl)}${discordQuery}`;
          return `URI="${proxiedUrl}"`;
        } catch {
          return `URI="${uri}"`;
        }
      });
      rewrittenLines.push(rewrittenTag);
      continue;
    }

    // Ignore comments or empty lines
    if (trimmed.startsWith('#') || trimmed.length === 0) {
      rewrittenLines.push(line);
      continue;
    }

    // Rewrite media segment or sub-playlist URL
    try {
      const absoluteUrl = new URL(trimmed, baseUrl).href;
      const proxiedUrl = `${prefix}?id=${streamId}&url=${encodeURIComponent(absoluteUrl)}${discordQuery}`;
      rewrittenLines.push(proxiedUrl);
    } catch {
      rewrittenLines.push(line);
    }
  }

  return rewrittenLines.join('\n');
}

/** Returns headers needed to pass hotlink / CORS protection without duplicate casing or spoofed sec-* mismatches */
function proxyHeaders(stream: ResolvedStream): Record<string, string> {
  const safeHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(stream.headers || {})) {
    const lk = k.toLowerCase();
    if (!v) continue;
    if (['host', 'connection', 'content-length', 'accept-encoding', 'user-agent', 'referer', 'origin'].includes(lk)) continue;
    if (lk.startsWith('sec-') || lk.startsWith(':')) continue;
    safeHeaders[lk] = v;
  }

  let referer = stream.headers['referer'] || stream.headers['Referer'];
  if (!referer && stream.playlistUrl) {
    try {
      referer = new URL(stream.playlistUrl).origin + '/';
    } catch {}
  }
  referer = referer || 'https://vixsrc.to/';

  let origin = stream.headers['origin'] || stream.headers['Origin'];
  if (!origin && referer) {
    try {
      origin = new URL(referer).origin;
    } catch {}
  }
  origin = origin || 'https://vixsrc.to';

  return {
    ...safeHeaders,
    'User-Agent':
      stream.headers['user-agent'] ||
      stream.headers['User-Agent'] ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Referer': referer,
    'Origin': origin,
  };
}

/** True when the upstream status indicates an expired / revoked token */
function isTokenExpired(status: number): boolean {
  return status === 403 || status === 401 || status === 410 || status === 400;
}

/** Swap between sibling Aether m3u8-proxy hosts when one edge hiccups or rate-limits. */
function alternateRaccoonProxyUrl(rawUrl: string): string | null {
  if (rawUrl.includes('just.raccoonunbutteredbagel.zip')) {
    return rawUrl.replace('just.raccoonunbutteredbagel.zip', 'justice.raccoonunbutteredbagel.zip');
  }
  if (rawUrl.includes('justice.raccoonunbutteredbagel.zip')) {
    return rawUrl.replace('justice.raccoonunbutteredbagel.zip', 'just.raccoonunbutteredbagel.zip');
  }
  return null;
}

/**
 * Fetch an upstream URL with separate connect-header and body-inactivity timeouts.
 * Prevents Node's single-shot AbortSignal.timeout from killing active slow large segment transfers
 * while still failing fast on dead TCP connects or stalled upstream sockets.
 */
async function fetchWithSplitTimeout(
  url: string,
  init: { method?: string; headers: Record<string, string>; redirect?: 'follow' | 'error' | 'manual' },
  opts: { connectMs?: number; inactivityMs?: number; maxTotalMs?: number; clientSignal?: AbortSignal } = {},
): Promise<{
  response: globalThis.Response;
  resetInactivity: () => void;
  clearTimers: () => void;
  abortController: AbortController;
}> {
  const connectMs = opts.connectMs ?? 9000;
  const inactivityMs = opts.inactivityMs ?? 16000;
  const maxTotalMs = opts.maxTotalMs ?? 75000;
  const abortController = new AbortController();

  const onClientAbort = () => abortController.abort(new Error('Client disconnected'));
  if (opts.clientSignal) {
    if (opts.clientSignal.aborted) {
      abortController.abort(opts.clientSignal.reason);
    } else {
      opts.clientSignal.addEventListener('abort', onClientAbort, { once: true });
    }
  }

  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => abortController.abort(new DOMException('Connect/header timeout', 'TimeoutError')),
    connectMs,
  );
  let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => abortController.abort(new DOMException('Max transfer duration exceeded', 'TimeoutError')),
    maxTotalMs,
  );

  const clearTimers = () => {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    if (inactivityTimer) { clearTimeout(inactivityTimer); inactivityTimer = null; }
    if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
    opts.clientSignal?.removeEventListener('abort', onClientAbort);
  };

  const resetInactivity = () => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    if (!abortController.signal.aborted && inactivityMs > 0) {
      inactivityTimer = setTimeout(
        () => abortController.abort(new DOMException('Upstream body stall timeout', 'TimeoutError')),
        inactivityMs,
      );
    }
  };

  try {
    const response = await fetch(url, {
      ...init,
      signal: abortController.signal,
    });
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    resetInactivity();
    return { response, resetInactivity, clearTimers, abortController };
  } catch (err) {
    clearTimers();
    throw err;
  }
}

/** Precomputed MPEG-2 CRC32 table for PSI section rewriting (PAT/PMT). */
const MPEG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = (c & 0x80000000) ? ((c << 1) ^ 0x04c11db7) : (c << 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function mpegCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc << 8) ^ MPEG_CRC_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function isAudioStreamType(stype: number): boolean {
  return stype === 0x0f || stype === 0x03 || stype === 0x04 || stype === 0x81 || stype === 0xcf || stype === 0xc1;
}

function isEnglishEsEntry(entry: Buffer): boolean {
  if (!isAudioStreamType(entry[0])) return false;
  let pos = 5;
  while (pos + 2 <= entry.length) {
    const tag = entry[pos];
    const dlen = entry[pos + 1];
    if (pos + 2 + dlen > entry.length) break;
    if (tag === 0x0a && dlen >= 3) {
      const iso = entry.subarray(pos + 2, pos + 5).toString('ascii').toLowerCase();
      if (iso === 'eng' || iso === 'en\0' || iso.startsWith('en')) return true;
    }
    pos += 2 + dlen;
  }
  return false;
}

/**
 * Creates a streaming 188-byte MPEG-TS PMT compactor & audio language normalizer.
 * 1) Reorders audio elementary streams so English ("eng") appears first in the PMT (fixing
 *    multi-language TS CDNs like Vidrift where Turkish/other dubs sit on PID 0x101 ahead of English).
 * 2) Compacts oversized multi-packet PMTs (>183B) into 1 TS packet with a fresh CRC32 and turns
 *    PUSI=0 continuation packets into Null PID 0x1FFF (fixing hls.js tsdemuxer "Found no media").
 */
function createTsPmtSanitizer(): { push(chunk: Buffer): Buffer; flush(): Buffer } {
  let remainder: Buffer = Buffer.alloc(0);
  let pmtPid = -1;
  let compactedThisPmt = false;

  const processAligned = (buf: Buffer): Buffer => {
    let cloned: Buffer | null = null;
    const ensureWritable = (): Buffer => {
      if (!cloned) cloned = Buffer.from(buf);
      return cloned;
    };

    for (let off = 0; off + 188 <= buf.length; off += 188) {
      if (buf[off] !== 0x47) continue;
      const pusi = (buf[off + 1] & 0x40) !== 0;
      const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
      const afc = (buf[off + 3] >> 4) & 0x03;
      let payloadStart = off + 4;
      if (afc === 2) continue;
      if (afc === 3) payloadStart += 1 + buf[off + 4];
      if (payloadStart >= off + 188) continue;

      if (pid === 0 && pusi) {
        const secOff = payloadStart + 1 + buf[payloadStart];
        if (secOff + 12 <= off + 188) {
          const secLen = ((buf[secOff + 1] & 0x0f) << 8) | buf[secOff + 2];
          const patEnd = Math.min(off + 188, secOff + 3 + secLen - 4);
          for (let p = secOff + 8; p + 4 <= patEnd; p += 4) {
            if (((buf[p] << 8) | buf[p + 1]) !== 0) {
              pmtPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
              break;
            }
          }
        }
        continue;
      }

      if (pmtPid > 0 && pid === pmtPid) {
        if (!pusi) {
          if (compactedThisPmt) {
            const out = ensureWritable();
            out[off] = 0x47;
            out[off + 1] = 0x1f;
            out[off + 2] = 0xff;
            out[off + 3] = 0x10;
            out.fill(0xff, off + 4, off + 188);
          }
          continue;
        }

        compactedThisPmt = false;
        const secOff = payloadStart + 1 + buf[payloadStart];
        if (secOff + 12 > off + 188) continue;
        const secLen = ((buf[secOff + 1] & 0x0f) << 8) | buf[secOff + 2];
        const pktAvail = off + 188 - secOff;
        const isOversized = 3 + secLen > pktAvail;

        const progInfoLen = ((buf[secOff + 10] & 0x0f) << 8) | buf[secOff + 11];
        const esStart = secOff + 12 + progInfoLen;
        const parseLimit = isOversized ? (off + 188) : Math.min(off + 188, secOff + 3 + secLen - 4);

        const nonAudio: Buffer[] = [];
        const engAudio: Buffer[] = [];
        const otherAudio: Buffer[] = [];
        let firstAudioWasEng = true;
        let seenAudio = false;

        let esPos = esStart;
        while (esPos + 5 <= parseLimit) {
          const esInfoLen = ((buf[esPos + 3] & 0x0f) << 8) | buf[esPos + 4];
          const entryEnd = esPos + 5 + esInfoLen;
          if (entryEnd > parseLimit) break;
          const entry = buf.subarray(esPos, entryEnd);
          if (isAudioStreamType(entry[0])) {
            const isEng = isEnglishEsEntry(entry);
            if (!seenAudio) {
              seenAudio = true;
              firstAudioWasEng = isEng;
            }
            if (isEng) engAudio.push(entry);
            else otherAudio.push(entry);
          } else {
            nonAudio.push(entry);
          }
          esPos = entryEnd;
        }

        const needAudioReorder = engAudio.length > 0 && !firstAudioWasEng;
        if (!isOversized && !needAudioReorder) continue;

        const ordered = [...nonAudio, ...engAudio, ...otherAudio];
        const maxWriteEnd = off + 188 - 4;
        const out = ensureWritable();
        let writePos = esStart;
        for (const entry of ordered) {
          if (writePos + entry.length > maxWriteEnd) break;
          entry.copy(out, writePos);
          writePos += entry.length;
        }

        if (writePos > esStart) {
          const newSecLen = (writePos + 4) - (secOff + 3);
          out[secOff + 1] = (out[secOff + 1] & 0xf0) | ((newSecLen >> 8) & 0x0f);
          out[secOff + 2] = newSecLen & 0xff;
          const crc = mpegCrc32(out.subarray(secOff, writePos));
          out.writeUInt32BE(crc, writePos);
          out.fill(0xff, writePos + 4, off + 188);
          compactedThisPmt = isOversized;
        }
      }
    }
    return cloned || buf;
  };

  return {
    push(chunk: Buffer): Buffer {
      const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      const alignedLen = Math.floor(combined.length / 188) * 188;
      remainder = alignedLen < combined.length ? Buffer.from(combined.subarray(alignedLen)) : Buffer.alloc(0);
      if (alignedLen === 0) return Buffer.alloc(0);
      return processAligned(combined.subarray(0, alignedLen));
    },
    flush(): Buffer {
      const tail = remainder;
      remainder = Buffer.alloc(0);
      return tail;
    },
  };
}

/**
 * Unwraps PNG-disguised MPEG-TS segments carrying a custom "tsDa" chunk (e.g. planetaryodyssey CDN).
 * Strips the leading fake PNG header and trailing PNG CRC + IEND bytes when 0x47 TS sync aligns.
 */
function unwrapPngWrappedTs(buf: Buffer): Buffer | null {
  if (buf.length < 72 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return null;
  }
  const tagIdx = buf.subarray(0, Math.min(buf.length, 512)).indexOf('tsDa');
  if (tagIdx < 4) return null;

  const tsLen = buf.readUInt32BE(tagIdx - 4);
  const dataStart = tagIdx + 4;
  if (tsLen <= 0 || dataStart + tsLen > buf.length) return null;
  if (buf[dataStart] !== 0x47) return null;

  return buf.subarray(dataStart, dataStart + tsLen);
}

// Micro-cache for master playlists (3 seconds) to handle concurrent watchers in Discord watch parties
const masterPlaylistCache = new Map<string, { text: string; expiresAt: number }>();

function deleteMasterCache(id: string): void {
  masterPlaylistCache.delete(`${id}:normal`);
  masterPlaylistCache.delete(`${id}:discord`);
}

export function clearStreamProxyCache(): void {
  masterPlaylistCache.clear();
}

/**
 * GET /api/stream-proxy/master/:id.m3u8
 * Fetches and rewrites the master playlist.
 * On token expiry (403/401/410), kicks off a background re-resolution and
 * returns a 302 redirect to the new master playlist once it's ready.
 */
streamProxyRouter.get('/master/:id.m3u8', async (req: Request, res: Response) => {
  const { id } = req.params;
  const isDiscord = isDiscordRequest(req);
  const cacheKey = `${id}:${isDiscord ? 'discord' : 'normal'}`;

  // Check micro-cache first
  const cached = masterPlaylistCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(cached.text);
    return;
  }
  const hostHeader = req.get('x-forwarded-host') || req.get('host') || 'nexusunights.tech';
  const protoHeader = req.get('x-forwarded-proto') || req.protocol || 'https';
  const serverOrigin = `${protoHeader}://${hostHeader}`;
  let stream = streamResolver.getById(id);

  if (!stream && id.startsWith('trailer-')) {
    const key = id.replace('trailer-', '');
    await trailerSniffer.sniffTrailer(key);
    stream = streamResolver.getById(id);
  } else if (!stream) {
    stream = await streamResolver.reResolveById(id).catch(() => undefined);
  }

  if (!stream) {
    // Stream ID unknown — maybe server restarted; nothing we can do
    res.status(404).send('Stream session expired or not found. Reload the page.');
    return;
  }

  try {
    // Support in-memory synthetic master playlists (e.g. YouTube split HLS video + audio trailers)
    const DATA_M3U8_PREFIX = 'data:application/vnd.apple.mpegurl;base64,';
    if (stream.playlistUrl.startsWith(DATA_M3U8_PREFIX)) {
      const manifestText = Buffer.from(stream.playlistUrl.slice(DATA_M3U8_PREFIX.length), 'base64').toString('utf8');
      const rewritten = rewriteManifest(manifestText, 'https://www.youtube.com/', stream.id, serverOrigin, isDiscord);
      masterPlaylistCache.set(cacheKey, { text: rewritten, expiresAt: Date.now() + 3000 });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(rewritten);
      return;
    }

    let upstream = await fetch(stream.playlistUrl, {
      headers: proxyHeaders(stream),
      signal: AbortSignal.timeout(10000),
    });

    if (!upstream.ok && (isTokenExpired(upstream.status) || upstream.status >= 502)) {
      const siblingUrl = alternateRaccoonProxyUrl(stream.playlistUrl);
      if (siblingUrl) {
        await upstream.body?.cancel().catch(() => {});
        const siblingUpstream = await fetch(siblingUrl, {
          headers: proxyHeaders(stream),
          signal: AbortSignal.timeout(8000),
        }).catch(() => null);
        if (siblingUpstream?.ok) {
          stream.playlistUrl = siblingUrl;
          upstream = siblingUpstream;
        } else {
          await siblingUpstream?.body?.cancel().catch(() => {});
        }
      }
    }

    if (!upstream.ok) {
      if (isTokenExpired(upstream.status)) {
        console.log(`[StreamProxy] Token expired (${upstream.status}) for stream ${id}. Re-resolving…`);
        try {
          const freshStream = await streamResolver.reResolveById(id);
          if (freshStream && freshStream.id !== id) {
            // Redirect to the new stream master
            const redirectUrl = isDiscord 
              ? `/.proxy/api/stream-proxy/master/${freshStream.id}.m3u8?discord=1`
              : `/api/stream-proxy/master/${freshStream.id}.m3u8`;
            res.redirect(302, redirectUrl);
          } else if (freshStream) {
            // Same ID but refreshed — serve immediately
            const freshUpstream = await fetch(freshStream.playlistUrl, {
              headers: proxyHeaders(freshStream),
              signal: AbortSignal.timeout(10000),
            });
            if (!freshUpstream.ok) {
              res.status(502).send(`Re-resolve upstream error: ${freshUpstream.statusText}`);
              return;
            }
            const manifestText = await freshUpstream.text();
            const rewritten = rewriteManifest(manifestText, freshStream.playlistUrl, freshStream.id, serverOrigin, isDiscord);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.send(rewritten);
          } else {
            res.status(502).send('Stream token expired and re-resolution failed.');
          }
        } catch (reErr: any) {
          console.error(`[StreamProxy] Re-resolve failed: ${reErr.message}`);
          res.status(502).send(`Stream token expired and re-resolution failed: ${reErr.message}`);
        }
        return;
      }
      res.status(upstream.status).send(`Upstream playlist error: ${upstream.statusText}`);
      return;
    }

    const manifestText = await upstream.text();
    if (!manifestText.includes('#EXTM3U')) {
      console.warn(`[StreamProxy] Upstream response for stream ${id} is not an M3U8 manifest. Content preview: ${manifestText.slice(0, 150)}`);
      try {
        const freshStream = await streamResolver.reResolveById(id);
        if (freshStream) {
          const freshUpstream = await fetch(freshStream.playlistUrl, {
            headers: proxyHeaders(freshStream),
            signal: AbortSignal.timeout(10000),
          });
          const freshText = await freshUpstream.text();
          if (freshText.includes('#EXTM3U')) {
            const rewritten = rewriteManifest(freshText, freshStream.playlistUrl, freshStream.id, serverOrigin, isDiscord);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.send(rewritten);
            return;
          }
        }
      } catch (reErr: any) {
        console.error(`[StreamProxy] Re-resolve failed: ${reErr.message}`);
      }
      res.status(502).send('Upstream playlist returned invalid content or error page.');
      return;
    }
    const rewritten = rewriteManifest(manifestText, stream.playlistUrl, stream.id, serverOrigin, isDiscord);
    masterPlaylistCache.set(cacheKey, { text: rewritten, expiresAt: Date.now() + 3000 });

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(rewritten);
  } catch (err: any) {
    console.error(`[StreamProxy] Error serving master playlist ${id}:`, err.message);
    res.status(502).send(`Gateway Error: ${err.message}`);
  }
});

/**
 * GET /api/stream-proxy/segment
 * Proxies sub-playlists, video segments (.ts/.m4s), and encryption keys.
 * On token expiry, returns 410 so HLS.js triggers a manifest reload from the master.
 */
streamProxyRouter.get('/segment', async (req: Request, res: Response) => {
  const { id, url } = req.query as { id?: string; url?: string };

  if (!id || !url || !isSafePublicUrl(url)) {
    res.status(400).send('Invalid or missing id/url parameter');
    return;
  }

  let stream = streamResolver.getById(id);
  if (!stream && id.startsWith('trailer-')) {
    const key = id.replace('trailer-', '');
    await trailerSniffer.sniffTrailer(key);
    stream = streamResolver.getById(id);
  }

  if (!stream) {
    res.status(404).send('Stream session expired or not found');
    return;
  }

  const cacheKey = `${id}:${url}`;

  try {
    const cached = req.headers.range ? undefined : getSegment(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Length', String(cached.body.length));
      res.send(cached.body);
      return;
    }

    const headers: Record<string, string> = {
      ...proxyHeaders(stream),
    };

    // Forward Range header if requested (e.g. for seeking or partial byte fetching)
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const clientAc = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) {
        clientClosed = true;
        clientAc.abort();
      }
    });

    // Retry once on transient network reset/connect timeout or 502/503/504 edge hiccups,
    // plus sibling proxy fallback for Aether m3u8-proxy transient 403/5xx responses.
    let activeFetch: Awaited<ReturnType<typeof fetchWithSplitTimeout>>;
    const fetchOpts = { connectMs: 9000, inactivityMs: 16000, maxTotalMs: 75000, clientSignal: clientAc.signal };
    try {
      activeFetch = await fetchWithSplitTimeout(url, { headers }, fetchOpts);
      if (activeFetch.response.status >= 502 && activeFetch.response.status <= 504 && !clientClosed) {
        activeFetch.clearTimers();
        await activeFetch.response.body?.cancel().catch(() => {});
        activeFetch = await fetchWithSplitTimeout(url, { headers }, fetchOpts);
      }
    } catch (firstErr) {
      if (clientClosed) return;
      const siblingOnErr = alternateRaccoonProxyUrl(url);
      activeFetch = await fetchWithSplitTimeout(siblingOnErr || url, { headers }, fetchOpts);
    }

    let upstream = activeFetch.response;

    if (!upstream.ok && upstream.status !== 206 && (isTokenExpired(upstream.status) || upstream.status >= 502)) {
      const siblingUrl = alternateRaccoonProxyUrl(url);
      if (siblingUrl && !clientClosed) {
        activeFetch.clearTimers();
        await upstream.body?.cancel().catch(() => {});
        activeFetch = await fetchWithSplitTimeout(siblingUrl, { headers }, fetchOpts);
        upstream = activeFetch.response;
      }
    }

    const { resetInactivity, clearTimers } = activeFetch;

    if (!upstream.ok && upstream.status !== 206) {
      clearTimers();
      await upstream.body?.cancel().catch(() => {});
      if (isTokenExpired(upstream.status)) {
        // Evict expired stream from resolver cache so next playback or reload gets a fresh token
        console.log(`[StreamProxy] Segment token expired (${upstream.status}) for stream ${id}. Evicting from cache.`);
        deleteMasterCache(id);
        streamResolver.evict(id);
        res.status(410).send('Segment token expired');
        return;
      }
      res.status(upstream.status).send(`Upstream segment error: ${upstream.statusText}`);
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';

    // Check if upstream returned another playlist (e.g. sub-variant playlist)
    const isSegment =
      url.includes('.ts') ||
      url.includes('.m4s') ||
      url.includes('file=seg.ts') ||
      contentType.includes('video/') ||
      contentType.includes('audio/mp4');

    const isPlaylist =
      !isSegment &&
      (contentType.includes('application/vnd.apple.mpegurl') ||
        contentType.includes('application/x-mpegurl') ||
        contentType.includes('audio/x-mpegurl') ||
        url.includes('.m3u8'));

    if (isPlaylist) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      clearTimers();
      const manifestText = buf.toString('utf8');
      if (manifestText.includes('#EXTM3U')) {
        const isDiscord = isDiscordRequest(req);
        const hostHeader = req.get('x-forwarded-host') || req.get('host');
        const protoHeader = req.get('x-forwarded-proto') || req.protocol || 'https';
        const serverOrigin = hostHeader ? `${protoHeader}://${hostHeader}` : '';
        const rewritten = rewriteManifest(manifestText, url, stream.id, serverOrigin, isDiscord);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Length', String(buf.length));
      res.send(buf);
      return;
    }

    // Reject obvious non-media error pages returned with HTTP 200 before polluting MSE/HLS transmuxer
    const lowerCt = contentType.toLowerCase();
    if (isSegment && (lowerCt.includes('text/html') || lowerCt.includes('application/xhtml') || lowerCt.includes('application/json'))) {
      clearTimers();
      await upstream.body?.cancel().catch(() => {});
      deleteMasterCache(id);
      streamResolver.evict(id);
      res.status(410).send('Upstream returned block page instead of video segment');
      return;
    }

    if (!upstream.body) {
      clearTimers();
      res.status(502).send('Upstream returned empty segment body');
      return;
    }

    // Peek at the very first chunk before sending 200 OK so empty bodies or 200-OK Cloudflare HTML/JSON
    // pages never reach hls.js and trigger fragParsingError / transmuxer-interface flush error.
    const reader = upstream.body.getReader();
    let firstRead: Awaited<ReturnType<typeof reader.read>>;
    try {
      firstRead = await reader.read();
    } catch (readErr) {
      clearTimers();
      await reader.cancel().catch(() => {});
      throw readErr;
    }
    resetInactivity();
    const firstChunk = firstRead.value ? Buffer.from(firstRead.value) : null;
    if (firstRead.done || !firstChunk || firstChunk.length === 0) {
      clearTimers();
      await reader.cancel().catch(() => {});
      res.status(502).send('Upstream segment was empty');
      return;
    }

    const headSample = firstChunk.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
    if (
      headSample.startsWith('<!doctype') ||
      headSample.startsWith('<html') ||
      headSample.startsWith('<?xml') ||
      headSample.includes('just a moment...') ||
      headSample.includes('website access blocked')
    ) {
      clearTimers();
      await reader.cancel().catch(() => {});
      deleteMasterCache(id);
      streamResolver.evict(id);
      res.status(410).send('Upstream segment body was an HTML block page');
      return;
    }

    const contentLength = upstream.headers.get('content-length');
    const length = contentLength ? Number(contentLength) : 0;
    const contentRange = upstream.headers.get('content-range');

    // Detect PNG-masked MPEG-TS ("tsDa" chunk): buffer segment cleanly, strip PNG wrapper, and serve pure video/mp2t
    const looksPngWrapped =
      !req.headers.range &&
      firstChunk.length >= 16 &&
      firstChunk[0] === 0x89 &&
      firstChunk[1] === 0x50 &&
      firstChunk[2] === 0x4e &&
      firstChunk[3] === 0x47 &&
      firstChunk.subarray(0, Math.min(firstChunk.length, 512)).includes('tsDa');

    if (looksPngWrapped && (!length || length <= SEGMENT_CACHE_MAX_ITEM_BYTES)) {
      const segChunks: Buffer[] = [firstChunk];
      let total = firstChunk.length;
      try {
        while (!clientClosed) {
          const { done, value } = await reader.read();
          if (done) break;
          resetInactivity();
          if (!value || value.length === 0) continue;
          const c = Buffer.from(value);
          total += c.length;
          if (total > SEGMENT_CACHE_MAX_ITEM_BYTES) {
            await reader.cancel().catch(() => {});
            res.status(502).send('Wrapped segment exceeded safe buffer limit');
            return;
          }
          segChunks.push(c);
        }
      } finally {
        clearTimers();
      }
      if (clientClosed) {
        await reader.cancel().catch(() => {});
        return;
      }

      const full = segChunks.length === 1 ? segChunks[0] : Buffer.concat(segChunks);
      let unwrapped = unwrapPngWrappedTs(full) || full;
      const outType = unwrapped[0] === 0x47 ? 'video/mp2t' : contentType;
      if (outType === 'video/mp2t') {
        const sanitizer = createTsPmtSanitizer();
        unwrapped = Buffer.concat([sanitizer.push(unwrapped), sanitizer.flush()]);
      }
      setSegment(cacheKey, unwrapped, outType);
      res.setHeader('Content-Type', outType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Length', String(unwrapped.length));
      res.send(unwrapped);
      return;
    }

    if (contentRange) {
      res.status(206);
      res.setHeader('Content-Range', contentRange);
    }
    const effectiveType = firstChunk[0] === 0x47 ? 'video/mp2t' : contentType;
    res.setHeader('Content-Type', effectiveType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const tsSanitizer = !req.headers.range && firstChunk[0] === 0x47 ? createTsPmtSanitizer() : null;
    const canBuffer = !req.headers.range && (!length || length <= SEGMENT_CACHE_MAX_ITEM_BYTES);
    const chunks: Buffer[] = [];
    let collectedBytes = 0;

    const writeChunk = (buf: Buffer): Promise<void> => {
      if (buf.length === 0 || res.destroyed || res.writableEnded || clientClosed) return Promise.resolve();
      if (res.write(buf)) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          res.off('drain', done);
          res.off('close', done);
          res.off('error', done);
          resolve();
        };
        res.once('drain', done);
        res.once('close', done);
        res.once('error', done);
      });
    };

    const emitSegmentBytes = async (raw: Buffer): Promise<void> => {
      collectedBytes += raw.length;
      const out = tsSanitizer ? tsSanitizer.push(raw) : raw;
      if (out.length === 0) return;
      if (canBuffer && collectedBytes <= SEGMENT_CACHE_MAX_ITEM_BYTES) {
        chunks.push(out);
      }
      await writeChunk(out);
    };

    try {
      await emitSegmentBytes(firstChunk);
      while (!clientClosed) {
        const { done, value } = await reader.read();
        if (done) break;
        resetInactivity();
        if (!value || value.length === 0) continue;
        await emitSegmentBytes(Buffer.from(value));
      }

      if (clientClosed) {
        await reader.cancel().catch(() => {});
        return;
      }

      if (tsSanitizer) {
        const tail = tsSanitizer.flush();
        if (tail.length > 0) {
          if (canBuffer && collectedBytes <= SEGMENT_CACHE_MAX_ITEM_BYTES) {
            chunks.push(tail);
          }
          await writeChunk(tail);
        }
      }

      // If upstream sent fewer bytes than Content-Length, abort the socket so hls.js
      // treats it as a network error/retry instead of parsing truncated MPEG-TS bytes.
      if (length > 0 && collectedBytes < length) {
        if (!res.destroyed) res.destroy(new Error(`Truncated segment: ${collectedBytes}/${length} bytes`));
        return;
      }

      if (canBuffer && chunks.length > 0 && collectedBytes > 0 && collectedBytes <= SEGMENT_CACHE_MAX_ITEM_BYTES) {
        try {
          setSegment(cacheKey, chunks.length === 1 ? chunks[0] : Buffer.concat(chunks), effectiveType);
        } catch {}
      }
      if (!res.writableEnded) res.end();
    } catch (streamErr) {
      void reader.cancel().catch(() => {});
      if (!clientClosed && !res.destroyed) {
        res.destroy(streamErr instanceof Error ? streamErr : undefined);
      }
    } finally {
      clearTimers();
    }
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).send(`Gateway Error: ${err.message}`);
    }
  }
});

/**
 * GET /api/stream-proxy/direct/:id.mp4
 * Byte-range HTTP proxy for progressive MP4 streams (e.g. YouTube progressive trailers)
 * whose upstream URLs are IP-locked to the server.
 */
streamProxyRouter.get('/direct/:id.mp4', async (req: Request, res: Response) => {
  const { id } = req.params;
  let stream = streamResolver.getById(id);

  if (!stream && id.startsWith('trailer-')) {
    const key = id.replace('trailer-', '');
    await trailerSniffer.sniffTrailer(key);
    stream = streamResolver.getById(id);
  } else if (!stream) {
    stream = await streamResolver.reResolveById(id).catch(() => undefined);
  }

  if (!stream) {
    res.status(404).send('Stream session expired or not found.');
    return;
  }

  try {
    const headers: Record<string, string> = { ...proxyHeaders(stream) };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const clientAc = new AbortController();
    let directClosed = false;
    res.on('close', () => {
      if (!res.writableFinished) {
        directClosed = true;
        clientAc.abort();
      }
    });

    // Use a connect-only timeout so progressive MP4 streaming is never aborted mid-playback after 20s
    let activeDirect = await fetchWithSplitTimeout(
      stream.playlistUrl,
      { headers },
      { connectMs: 12000, inactivityMs: 0, maxTotalMs: 6 * 3600 * 1000, clientSignal: clientAc.signal },
    );
    let upstream = activeDirect.response;

    if (!upstream.ok && upstream.status !== 206 && isTokenExpired(upstream.status) && id.startsWith('trailer-')) {
      activeDirect.clearTimers();
      await upstream.body?.cancel().catch(() => {});
      streamResolver.evict(id);
      const key = id.replace('trailer-', '');
      await trailerSniffer.sniffTrailer(key);
      const freshStream = streamResolver.getById(id);
      if (freshStream && !directClosed) {
        stream = freshStream;
        const freshHeaders: Record<string, string> = { ...proxyHeaders(stream) };
        if (req.headers.range) freshHeaders['Range'] = req.headers.range;
        activeDirect = await fetchWithSplitTimeout(
          stream.playlistUrl,
          { headers: freshHeaders },
          { connectMs: 12000, inactivityMs: 0, maxTotalMs: 6 * 3600 * 1000, clientSignal: clientAc.signal },
        );
        upstream = activeDirect.response;
      }
    }

    if (!upstream.ok && upstream.status !== 206) {
      activeDirect.clearTimers();
      await upstream.body?.cancel().catch(() => {});
      res.status(upstream.status).send(`Upstream error: ${upstream.statusText}`);
      return;
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('Cache-Control', 'no-cache');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      activeDirect.clearTimers();
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as any);
    nodeStream.on('error', () => {
      activeDirect.clearTimers();
      if (!res.writableEnded) res.end();
    });
    nodeStream.on('end', () => activeDirect.clearTimers());
    nodeStream.pipe(res);
    res.on('close', () => {
      if (!res.writableFinished) {
        activeDirect.clearTimers();
        nodeStream.destroy();
      }
    });
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).send(`Gateway Error: ${err.message}`);
    }
  }
});

/**
 * GET /api/stream-proxy/subtitle/:id/:idx.vtt
 * Proxies standalone .vtt/.srt subtitle files captured alongside a sniffed stream,
 * passing the session's Referer/Origin headers and normalizing to UTF-8 WebVTT.
 */
streamProxyRouter.get('/subtitle/:id/:idx.vtt', async (req: Request, res: Response) => {
  const { id, idx } = req.params;
  const subIndex = parseInt(idx, 10);
  if (!id || isNaN(subIndex) || subIndex < 0) {
    res.status(400).send('Invalid subtitle reference');
    return;
  }

  let stream = streamResolver.getById(id);
  if (!stream) {
    stream = await streamResolver.reResolveById(id).catch(() => undefined);
  }
  const sub = stream?.subtitles?.[subIndex];
  if (!stream || !sub) {
    res.status(404).send('Subtitle not found or expired');
    return;
  }

  try {
    const upstream = await fetch(sub.url, {
      headers: proxyHeaders(stream),
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).send(`Upstream subtitle error: ${upstream.statusText}`);
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    const vtt = subtitleBufferToVtt(buf, sub.language);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(vtt);
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).send(`Subtitle proxy error: ${err.message}`);
    }
  }
});
