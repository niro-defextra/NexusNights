/**
 * Provider Stream Proxy
 * Proxies HLS streams from providers (e.g., Dizibal) with required headers to bypass CORS.
 */

import express, { type Request, type Response } from 'express';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { loadConfig } from '../config';
import type { ProviderSource } from './types';
import { getSegment, setSegment, SEGMENT_CACHE_MAX_ITEM_BYTES } from './segment-cache';
import { isDiscordRequest } from './stream-proxy';

const proxyCfg = loadConfig();

export const providerStreamProxyRouter = express.Router();

interface StoredProviderStream {
  source: ProviderSource;
  timestamp: number;
}

// Simple in-memory registry for provider streams (keyed by source.id)
const providerStreams = new Map<string, StoredProviderStream>();

// Cleanup old entries every 30 minutes
setInterval(() => {
  const now = Date.now();
  const maxAge = 2 * 60 * 60 * 1000; // 2 hours
  for (const [id, stored] of providerStreams.entries()) {
    if (now - stored.timestamp > maxAge) {
      providerStreams.delete(id);
    }
  }
}, 30 * 60 * 1000);

/**
 * Register a provider source for proxying
 */
export function registerProviderStream(source: ProviderSource): void {
  if ((source.type === 'hls' || source.type === 'mp4') && source.headers) {
    providerStreams.set(source.id, {
      source,
      timestamp: Date.now(),
    });
  }
}

/**
 * Get provider source by ID
 */
export function getProviderStream(id: string): ProviderSource | null {
  const stored = providerStreams.get(id);
  return stored ? stored.source : null;
}

/**
 * Check if a URL is likely an HLS playlist (not a binary segment).
 */
function isPlaylistUrl(url: string): boolean {
  return url.includes('.m3u8') || /stream\.php\b/.test(url);
}

/**
 * Rewrite HLS manifest:
 * - Playlists and keys → always proxy (they need server-side CORS + rewriting)
 * - Video/audio segments → always proxy as well. The Dizibal CDN sends
 *   Access-Control-Allow-Origin: * but rejects requests carrying our page Origin
 *   with 403, so a browser-side direct fetch never works. The proxy sets the
 *   provider's own Referer/Origin and makes 720p playback reliable.
 */
function rewriteManifest(manifestText: string, baseUrl: string, sourceId: string, serverOrigin = '', isDiscord = false): string {
  const lines = manifestText.split('\n');
  const rewrittenLines: string[] = [];
  const prefix = isDiscord
    ? '/.proxy/api/provider-stream-proxy/segment'
    : (serverOrigin ? `${serverOrigin}/api/provider-stream-proxy/segment` : '/api/provider-stream-proxy/segment');
  const discordQuery = isDiscord ? '&discord=1' : '';

  for (let line of lines) {
    const trimmed = line.trim();

    // Handle URI attributes in tags like #EXT-X-KEY, #EXT-X-MEDIA
    if (trimmed.startsWith('#') && trimmed.includes('URI="')) {
      const rewrittenTag = trimmed.replace(/URI="([^"]+)"/g, (_match, uri) => {
        try {
          const absoluteUrl = new URL(uri, baseUrl).href;
          // URI in tags are always playlists or keys → always proxy
          const proxiedUrl = `${prefix}?id=${sourceId}&url=${encodeURIComponent(absoluteUrl)}${discordQuery}`;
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

    // Non-comment lines: sub-playlists or media segments
    try {
      const absoluteUrl = new URL(trimmed, baseUrl).href;
      const proxiedUrl = `${prefix}?id=${sourceId}&url=${encodeURIComponent(absoluteUrl)}${discordQuery}`;
      rewrittenLines.push(proxiedUrl);
    } catch {
      rewrittenLines.push(line);
    }
  }

  return rewrittenLines.join('\n');
}

/**
 * GET /api/provider-stream-proxy/master/:id.m3u8
 * Fetches and rewrites the master/media playlist
 */
providerStreamProxyRouter.get('/master/:id.m3u8', async (req: Request, res: Response) => {
  const { id } = req.params;
  const source = getProviderStream(id);

  if (!source) {
    console.warn(`[ProviderStreamProxy] Stream ${id} not found or expired`);
    res.status(404).send('Provider stream not found or expired');
    return;
  }

  console.log(`[ProviderStreamProxy] Fetching master playlist from: ${source.url.substring(0, 100)}...`);

  try {
    const upstream = await fetch(source.url, {
      headers: source.headers || {},
      signal: AbortSignal.timeout(10000),
    });

    if (!upstream.ok) {
      console.error(`[ProviderStreamProxy] Upstream error ${upstream.status} for ${source.url.substring(0, 100)}`);
      res.status(502).send(`Upstream server returned ${upstream.status}`);
      return;
    }

    const manifestText = await upstream.text();
    if (!manifestText.includes('#EXTM3U')) {
      console.error(`[ProviderStreamProxy] Upstream did not return M3U8 for ${id}. Preview: ${manifestText.slice(0, 150)}`);
      res.status(502).send('Upstream server returned invalid playlist');
      return;
    }
    console.log(`[ProviderStreamProxy] Master playlist fetched: ${manifestText.length} bytes`);
    
    const isDiscord = isDiscordRequest(req);
    const hostHeader = req.get('x-forwarded-host') || req.get('host') || 'nexusunights.tech';
    const protoHeader = req.get('x-forwarded-proto') || req.protocol || 'https';
    const serverOrigin = `${protoHeader}://${hostHeader}`;
    const baseUrl = source.url;
    const rewritten = rewriteManifest(manifestText, baseUrl, id, serverOrigin, isDiscord);

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(rewritten);
    
    console.log(`[ProviderStreamProxy] Master playlist sent successfully`);
  } catch (error: any) {
    console.error('[ProviderStreamProxy] Master fetch error:', error.message);
    res.status(502).send('Failed to fetch upstream playlist');
  }
});

/**
 * GET /api/provider-stream-proxy/segment?id=...&url=...
 * Proxies video segments, sub-playlists, and encryption keys
 */
providerStreamProxyRouter.get('/segment', async (req: Request, res: Response) => {
  const { id, url } = req.query as { id?: string; url?: string };

  if (!id || !url) {
    res.status(400).send('Missing id or url');
    return;
  }

  const source = getProviderStream(id);
  if (!source) {
    console.warn(`[ProviderStreamProxy] Stream ${id} not found or expired`);
    res.status(404).send('Provider stream not found');
    return;
  }

  const cacheKey = `${id}:${url}`;
  try {
    const cachedSegment = req.headers.range ? undefined : getSegment(cacheKey);
    if (cachedSegment) {
      res.setHeader('Content-Type', cachedSegment.contentType || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=3600, immutable');
      res.setHeader('Content-Length', String(cachedSegment.body.length));
      res.send(cachedSegment.body);
      return;
    }

    const upstream = await fetch(url, {
      headers: source.headers || {},
      signal: AbortSignal.timeout(30000),
    });

    if (!upstream.ok) {
      console.error(`[ProviderStreamProxy] Segment error ${upstream.status} for ${url.substring(0, 100)}`);
      res.status(upstream.status).send(`Upstream error ${upstream.status}`);
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';

    // Detect sub-playlists: check content-type, extension, AND stream.php pattern (Dizibal)
    const isSegment =
      url.includes('.ts') ||
      url.includes('.m4s') ||
      url.includes('file=seg.ts') ||
      contentType.includes('video/') ||
      contentType.includes('audio/mp4');

    const looksLikePlaylist =
      !isSegment &&
      (contentType.includes('mpegurl') ||
        url.includes('.m3u8') ||
        isPlaylistUrl(url));

    if (looksLikePlaylist) {
      const manifestText = await upstream.text();

      // Verify it's actually an HLS playlist (stream.php may return different content types)
      if (manifestText.includes('#EXTM3U')) {
        const isDiscord = isDiscordRequest(req);
        const hostHeader = req.get('x-forwarded-host') || req.get('host') || 'nexusunights.tech';
        const protoHeader = req.get('x-forwarded-proto') || req.protocol || 'https';
        const serverOrigin = `${protoHeader}://${hostHeader}`;
        const baseUrl = url;
        const rewritten = rewriteManifest(manifestText, baseUrl, id, serverOrigin, isDiscord);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }

      // Not a playlist after all — send as-is
      res.setHeader('Content-Type', contentType || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.send(manifestText);
      return;
    }

    // Forward content headers immediately for low Time-To-First-Byte (TTFB)
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600, immutable');

    const contentLength = upstream.headers.get('content-length');
    const length = contentLength ? Number(contentLength) : 0;
    if (contentLength) res.setHeader('Content-Length', contentLength);

    if (!upstream.body) {
      res.end();
      return;
    }

    // Stream binary video segments directly to the response with backpressure.
    // Simultaneously buffer chunks to populate the in-memory LRU cache so subsequent requests/rewinds hit RAM.
    const canBuffer = !req.headers.range && (!length || length <= SEGMENT_CACHE_MAX_ITEM_BYTES);
    const nodeStream = Readable.fromWeb(upstream.body as any);
    const chunks: Buffer[] = [];
    let collectedBytes = 0;

    nodeStream.on('data', (chunk: Buffer) => {
      if (canBuffer && collectedBytes + chunk.length <= SEGMENT_CACHE_MAX_ITEM_BYTES) {
        chunks.push(chunk);
        collectedBytes += chunk.length;
      }
    });

    nodeStream.on('end', () => {
      if (canBuffer && chunks.length > 0 && collectedBytes <= SEGMENT_CACHE_MAX_ITEM_BYTES) {
        try {
          const body = Buffer.concat(chunks);
          setSegment(cacheKey, body, contentType || 'application/octet-stream');
        } catch {}
      }
    });

    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });

    nodeStream.pipe(res);

    req.on('close', () => {
      nodeStream.destroy();
    });
  } catch (error: any) {
    if (!res.headersSent) {
      console.error(`[ProviderStreamProxy] Segment fetch error for ${url.substring(0, 100)}:`, error.message);
      res.status(502).send('Failed to fetch segment');
    }
  }
});

/**
 * Resolve appropriate video Content-Type for direct binary video streams.
 */
function resolveDirectContentType(upstreamType: string | null, formatHint: string | undefined, url: string): string {
  if (formatHint === 'mkv' || /\.mkv(?:[?#]|$)/i.test(url)) return 'video/x-matroska';
  if (formatHint === 'mp4' || /\.mp4(?:[?#]|$)/i.test(url)) return 'video/mp4';
  if (upstreamType && upstreamType.startsWith('video/')) return upstreamType;
  return 'video/mp4';
}

/**
 * Strip internal hint headers before forwarding headers to upstream CDN.
 */
function buildUpstreamHeaders(
  sourceHeaders: Record<string, string> | undefined,
  clientRange: string | undefined,
  clientIfRange: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (sourceHeaders) {
    for (const [k, v] of Object.entries(sourceHeaders)) {
      if (!k.toLowerCase().startsWith('x-stream-')) out[k] = v;
    }
  }
  if (clientRange) out['Range'] = clientRange;
  if (clientIfRange) out['If-Range'] = clientIfRange;
  return out;
}

/**
 * GET / HEAD /api/provider-stream-proxy/direct/:id
 * Byte-range proxy for direct MP4/MKV streams requiring headers or CORS bypass.
 */
providerStreamProxyRouter.all('/direct/:id', async (req: Request, res: Response) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).send('Method not allowed');
    return;
  }

  const id = String(req.params.id || '');
  const source = getProviderStream(id);
  if (!source) {
    res.status(404).send('Provider stream not found');
    return;
  }

  const formatHint = source.headers?.['X-Stream-Format'] || source.headers?.['x-stream-format'];
  const upstreamHeaders = buildUpstreamHeaders(
    source.headers,
    typeof req.headers.range === 'string' ? req.headers.range : undefined,
    typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : undefined,
  );

  const ac = new AbortController();
  req.on('close', () => ac.abort());

  try {
    const upstream = await fetch(source.url, {
      method: req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: ac.signal,
    });

    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status).send(`Upstream error ${upstream.status}`);
      return;
    }

    const contentType = resolveDirectContentType(upstream.headers.get('content-type'), formatHint, source.url);
    const upstreamAcceptRanges = upstream.headers.get('accept-ranges');
    const acceptRanges =
      upstream.status === 206
        ? 'bytes'
        : req.headers.range
          ? 'none'
          : upstreamAcceptRanges || 'bytes';
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Accept-Ranges', acceptRanges);

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as any);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
    req.on('close', () => nodeStream.destroy());
  } catch (error: any) {
    if (error?.name === 'AbortError') return;
    if (!res.headersSent) {
      console.error(`[ProviderStreamProxy] Direct proxy error for ${id}:`, error.message);
      res.status(502).send('Failed to proxy direct stream');
    }
  }
});

// ── On-demand FFmpeg HLS remux/audio-transcode for MKV/EAC3 browser playback ─

interface ProbedStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  tags?: { language?: string; title?: string };
}

interface DirectProbeResult {
  videoCopy: boolean;
  audioTracks: ProbedStream[];
  supportsRange: boolean;
  durationSec: number;
}

interface ProviderHlsJob {
  key: string;
  id: string;
  startSec: number;
  dir: string;
  state: 'starting' | 'running' | 'done' | 'error';
  proc?: ChildProcess;
  error?: string;
  variants: number;
  supportsRange: boolean;
  durationSec: number;
  lastTouch: number;
  readyPromise: Promise<void>;
}

const HLS_BASE_DIR = path.join(os.tmpdir(), 'nexusnight-provider-hls');
const providerHlsJobs = new Map<string, ProviderHlsJob>();
const directProbeCache = new Map<string, DirectProbeResult>();
const HLS_JOB_IDLE_MS = 4 * 60 * 1000;

function formatFfmpegHeaders(headers: Record<string, string> | undefined): string {
  if (!headers) return '';
  return Object.entries(headers)
    .filter(([k, v]) => v && !k.toLowerCase().startsWith('x-stream-') && !['host', 'connection', 'content-length'].includes(k.toLowerCase()))
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n');
}

async function probeDirectSource(id: string, source: ProviderSource): Promise<DirectProbeResult> {
  const cached = directProbeCache.get(id);
  if (cached) return cached;

  const hdrs = formatFfmpegHeaders(source.headers);
  const args = [
    '-v', 'error',
    ...(hdrs ? ['-headers', `${hdrs}\r\n`] : []),
    '-show_entries', 'format=duration:stream=index,codec_type,codec_name,pix_fmt:stream_tags=language,title',
    '-of', 'json',
    source.url,
  ];
  const probePromise = new Promise<string>((resolve, reject) => {
    execFile(proxyCfg.ffprobe, args, { timeout: 12000, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  }).catch(() => '{"streams":[]}');

  const rangePromise = (async () => {
    try {
      const r = await fetch(source.url, {
        headers: { ...buildUpstreamHeaders(source.headers, 'bytes=0-15', undefined) },
        redirect: 'follow',
        signal: AbortSignal.timeout(5000),
      });
      await r.body?.cancel().catch(() => {});
      return r.status === 206;
    } catch {
      return false;
    }
  })();

  const [raw, supportsRange] = await Promise.all([probePromise, rangePromise]);

  let streams: ProbedStream[] = [];
  let durationSec = 0;
  try {
    const parsed = JSON.parse(raw);
    streams = (parsed.streams || []) as ProbedStream[];
    const d = Number(parsed.format?.duration);
    if (Number.isFinite(d) && d > 0) durationSec = d;
  } catch {}

  const video = streams.find((s) => s.codec_type === 'video');
  const videoCopy = !video || (video.codec_name === 'h264' && !(video.pix_fmt || '').includes('10'));

  const audios = streams.filter((s) => s.codec_type === 'audio');
  const isEnglish = (s: ProbedStream) => {
    const meta = `${s.tags?.language || ''} ${s.tags?.title || ''}`.toLowerCase();
    return /\b(en|eng|english)\b/.test(meta);
  };
  audios.sort((a, b) => (isEnglish(a) ? 0 : 1) - (isEnglish(b) ? 0 : 1));

  const result: DirectProbeResult = { videoCopy, audioTracks: audios.slice(0, 4), supportsRange, durationSec };
  directProbeCache.set(id, result);
  return result;
}

async function cleanupProviderHlsJob(job: ProviderHlsJob): Promise<void> {
  providerHlsJobs.delete(job.key);
  if (job.proc && !job.proc.killed) {
    try { job.proc.kill('SIGKILL'); } catch {}
  }
  await fs.rm(job.dir, { recursive: true, force: true }).catch(() => {});
}

setInterval(() => {
  const now = Date.now();
  for (const job of providerHlsJobs.values()) {
    if (now - job.lastTouch > HLS_JOB_IDLE_MS) {
      void cleanupProviderHlsJob(job);
    }
  }
}, 60 * 1000).unref();

for (const sig of ['SIGINT', 'SIGTERM', 'beforeExit'] as const) {
  process.once(sig, () => {
    for (const job of providerHlsJobs.values()) {
      void cleanupProviderHlsJob(job);
    }
  });
}

function buildFfmpegHlsArgs(source: ProviderSource, dir: string, videoCopy: boolean, audioTracks: ProbedStream[], startSec = 0): string[] {
  const hdrs = formatFfmpegHeaders(source.headers);
  const args = [
    '-nostdin', '-v', 'error', '-nostats', '-y',
    ...(hdrs ? ['-headers', `${hdrs}\r\n`] : []),
    '-fflags', '+genpts',
    ...(startSec > 0 ? ['-ss', String(startSec)] : []),
    '-i', source.url,
    '-map', '0:v:0',
  ];

  const n = audioTracks.length;
  if (n > 0) {
    for (const a of audioTracks) args.push('-map', `0:${a.index}`);
  } else {
    args.push('-map', '0:a:0?');
  }
  args.push('-sn', '-dn');

  if (videoCopy) {
    args.push('-c:v', 'copy');
  } else {
    args.push(
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
      '-profile:v', 'high', '-level', '4.1',
      '-vf', "scale='min(1920,iw)':-2",
      '-force_key_frames', 'expr:gte(t,n_forced*4)', '-sc_threshold', '0',
    );
  }

  if (n > 0) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-af', 'aresample=async=1:first_pts=0');
  }

  let map: string;
  if (n <= 1) {
    map = n === 1 ? 'v:0,a:0,name:main' : 'v:0,name:main';
  } else {
    const parts = ['v:0,agroup:aud,name:video'];
    for (let i = 0; i < n; i++) {
      const lang = (audioTracks[i].tags?.language || '').replace(/[^a-zA-Z-]/g, '');
      parts.push(`a:${i},agroup:aud${lang ? `,language:${lang}` : ''},name:audio${i}${i === 0 ? ',default:yes' : ''}`);
    }
    map = parts.join(' ');
  }

  args.push(
    '-avoid_negative_ts', 'make_zero',
    '-muxdelay', '0', '-muxpreload', '0',
    '-max_muxing_queue_size', '2048',
    '-f', 'hls',
    '-hls_time', '4',
    '-hls_playlist_type', 'event',
    '-hls_list_size', '0',
    '-hls_segment_type', 'mpegts',
    '-hls_flags', 'independent_segments+temp_file',
    '-master_pl_name', 'master.m3u8',
    '-hls_segment_filename', path.join(dir, '%v_%05d.ts'),
    '-var_stream_map', map,
    path.join(dir, '%v.m3u8'),
  );
  return args;
}

function startProviderHlsJob(id: string, source: ProviderSource, startSec = 0): ProviderHlsJob {
  const cleanStart = Math.max(0, Math.floor(startSec));
  const key = `${id}@${cleanStart}`;
  const existing = providerHlsJobs.get(key);
  if (existing && existing.state !== 'error') {
    existing.lastTouch = Date.now();
    return existing;
  }

  // Stop any older offset remux for this same stream ID so only one FFmpeg runs per viewer
  for (const job of providerHlsJobs.values()) {
    if (job.id === id && job.key !== key) {
      void cleanupProviderHlsJob(job);
    }
  }

  const safeId = key.replace(/[^a-zA-Z0-9_@-]/g, '_');
  const dir = path.join(HLS_BASE_DIR, safeId);
  const job: ProviderHlsJob = {
    key,
    id,
    startSec: cleanStart,
    dir,
    state: 'starting',
    variants: 1,
    supportsRange: false,
    durationSec: 0,
    lastTouch: Date.now(),
    readyPromise: Promise.resolve(),
  };

  job.readyPromise = (async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(dir, { recursive: true });

    const probe = await probeDirectSource(id, source);
    job.supportsRange = probe.supportsRange;
    job.durationSec = probe.durationSec;
    job.variants = probe.audioTracks.length > 1 ? 1 + probe.audioTracks.length : 1;
    const effectiveStart = probe.supportsRange ? cleanStart : 0;
    const args = buildFfmpegHlsArgs(source, dir, probe.videoCopy, probe.audioTracks, effectiveStart);

    const proc = spawn(proxyCfg.ffmpeg, args, { windowsHide: true });
    job.proc = proc;
    job.state = 'running';
    let stderr = '';
    proc.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-1500); });

    proc.on('error', (err) => {
      job.state = 'error';
      job.error = err.message;
      job.proc = undefined;
    });
    proc.on('close', (code) => {
      job.proc = undefined;
      if (code === 0) {
        job.state = 'done';
      } else if (job.state !== 'error') {
        job.state = 'error';
        job.error = stderr.trim() || `ffmpeg exited ${code}`;
      }
    });

    const deadline = Date.now() + 20000;
    const minSegs = Math.max(2, job.variants * 2);
    while (Date.now() < deadline) {
      const state = (job as { state: ProviderHlsJob['state'] }).state;
      if (state === 'error') throw new Error(job.error || 'FFmpeg remux failed');
      const files = await fs.readdir(dir).catch(() => [] as string[]);
      if (files.includes('master.m3u8')) {
        const tsCount = files.filter((f) => f.endsWith('.ts')).length;
        if (tsCount >= minSegs || state === 'done') return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('FFmpeg HLS startup timed out');
  })().catch((err: any) => {
    job.state = 'error';
    job.error = err?.message || 'HLS initialization error';
    throw err;
  });

  providerHlsJobs.set(key, job);
  return job;
}

async function serveProviderHlsAsset(req: Request, res: Response, id: string, file: string, startSec: number): Promise<void> {
  const source = getProviderStream(id);
  if (!source) {
    res.status(404).send('Provider stream not found');
    return;
  }
  if (!file || (!file.endsWith('.m3u8') && !file.endsWith('.ts'))) {
    res.status(400).send('Invalid HLS asset');
    return;
  }

  try {
    const job = startProviderHlsJob(id, source, startSec);
    await job.readyPromise;
    job.lastTouch = Date.now();

    const filePath = path.join(job.dir, file);
    if (file.endsWith('.m3u8')) {
      let text: string | null = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          text = await fs.readFile(filePath, 'utf8');
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 120));
        }
      }
      if (!text) {
        res.status(404).send('Playlist not ready');
        return;
      }
      if (isDiscordRequest(req)) {
        text = text
          .replace(/URI="([^"]+)"/g, (_m, u) => `URI="${u}${u.includes('?') ? '&' : '?'}discord=1"`)
          .replace(/^([^#\s].*\.(?:m3u8|ts))$/gm, (u) => `${u}?discord=1`);
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('X-Provider-Seekable', job.supportsRange ? '1' : '0');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(text);
      return;
    }

    const buf = await fs.readFile(filePath);
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).send(`Provider HLS error: ${err?.message || err}`);
    }
  }
}

/**
 * GET /api/provider-stream-proxy/hls/:id/info
 * Reports whether upstream direct stream supports HTTP byte-range seeking (206).
 */
providerStreamProxyRouter.get('/hls/:id/info', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const source = getProviderStream(id);
  if (!source) {
    res.status(404).json({ ok: false });
    return;
  }
  const probe = await probeDirectSource(id, source);
  res.json({ ok: true, supportsRange: probe.supportsRange, durationSec: probe.durationSec });
});

/**
 * GET /api/provider-stream-proxy/hls/:id/seek/:startSec/:file
 * Range-seeked FFmpeg HLS entry point for 206-capable mirrors.
 */
providerStreamProxyRouter.get('/hls/:id/seek/:startSec/:file', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const startSec = Math.max(0, Number(req.params.startSec) || 0);
  const file = path.basename(String(req.params.file || ''));
  await serveProviderHlsAsset(req, res, id, file, startSec);
});

/**
 * GET /api/provider-stream-proxy/hls/:id/:file
 * On-demand FFmpeg HLS remux/audio-transcode so MKV/EAC3 browser streams play with audio & seek.
 */
providerStreamProxyRouter.get('/hls/:id/:file', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const file = path.basename(String(req.params.file || ''));
  await serveProviderHlsAsset(req, res, id, file, 0);
});
