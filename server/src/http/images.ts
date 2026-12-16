import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config';
import { exists, shortId, writeFileAtomic } from '../util/fsx';
import { Limiter } from '../util/limiter';

const SIZE = { hero: 'original', poster: 'w500', backdrop: 'w1280', still: 'w780', logo: 'w500', thumb: 'w185', card: 'w342' } as const;
export type ArtKind = keyof typeof SIZE;

const WEBP_PROFILE: Record<ArtKind, { quality: number; maxWidth: number }> = {
  hero: { quality: 84, maxWidth: 1920 },
  backdrop: { quality: 82, maxWidth: 1280 },
  still: { quality: 80, maxWidth: 780 },
  poster: { quality: 80, maxWidth: 500 },
  logo: { quality: 86, maxWidth: 500 },
  card: { quality: 78, maxWidth: 342 },
  thumb: { quality: 76, maxWidth: 185 },
};

const TMDB_PATH = /^\/[\w-]+\.(jpg|jpeg|png|webp)$/i;
const MAX_BYTES = 10 * 1024 * 1024;
/**
 * Bump whenever the format or headers artwork is served with change so browsers and
 * CDNs stop reusing copies cached under the old format.
 */
const ARTWORK_URL_VERSION = 3;

const imageEncodeLimiter = new Limiter(4);
let libwebpUnavailable = false;

export function tmdbArtworkUrl(kind: ArtKind, tmdbPath: string | null | undefined): string | null {
  if (!tmdbPath || !TMDB_PATH.test(tmdbPath)) return null;
  return `/api/images/tmdb/${kind}/${encodeURIComponent(tmdbPath.slice(1))}?v=${ARTWORK_URL_VERSION}`;
}

export function isWebpBuffer(buf: Buffer): boolean {
  return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
}

export function wantsWebp(acceptHeader?: string): boolean {
  if (!acceptHeader) return true;
  const lower = acceptHeader.toLowerCase();
  if (lower.includes('image/webp') || lower.includes('*/*')) return true;
  return false;
}

/**
 * Transcodes JPG/PNG image bytes in memory to compressed WebP via FFmpeg (`libwebp`).
 * Returns `null` if FFmpeg is missing `libwebp` or fails so callers can safely fall back.
 */
export async function convertBufferToWebp(
  ffmpegPath: string,
  input: Buffer,
  opts: { quality?: number; maxWidth?: number } = {},
): Promise<Buffer | null> {
  if (!input.length || input.length > MAX_BYTES) return null;
  if (isWebpBuffer(input) && !opts.maxWidth) return input;
  if (libwebpUnavailable) return null;

  const quality = Math.max(40, Math.min(95, Math.round(opts.quality ?? 82)));
  const args = ['-nostdin', '-v', 'error', '-i', 'pipe:0'];
  if (opts.maxWidth && opts.maxWidth > 0) {
    args.push('-vf', `scale='min(${Math.round(opts.maxWidth)},iw)':-2`);
  }
  args.push('-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '4', '-f', 'webp', 'pipe:1');

  return imageEncodeLimiter.run(
    () =>
      new Promise<Buffer | null>((resolve) => {
        const child = execFile(
          ffmpegPath,
          args,
          { encoding: 'buffer', maxBuffer: MAX_BYTES, timeout: 12_000, windowsHide: true },
          (err, stdout, stderr) => {
            if (err) {
              const msg = String(stderr || err.message || '');
              if (/Unknown encoder 'libwebp'|ENOENT/i.test(msg)) {
                libwebpUnavailable = true;
              }
              resolve(null);
              return;
            }
            const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
            resolve(isWebpBuffer(out) ? out : null);
          },
        );
        try {
          child.stdin?.end(input);
        } catch {
          resolve(null);
        }
      }),
  );
}

/**
 * Downloads TMDB artwork once, transcodes it to WebP on disk, and serves it locally afterwards.
 * The browser therefore only ever talks to OUR server, never directly to image.tmdb.org.
 */
export class ImageCache {
  private inflight = new Map<string, Promise<string | null>>();
  private missing = new Map<string, number>();
  private readonly NEGATIVE_TTL_MS = 5 * 60 * 1000;
  constructor(private cfg: Config) {}

  get(kind: ArtKind, tmdbPath: string, opts: { acceptWebp?: boolean } = {}): Promise<string | null> {
    if (!TMDB_PATH.test(tmdbPath)) return Promise.resolve(null); // also blocks SSRF-ish paths like "/../x"
    const preferWebp = opts.acceptWebp !== false && !libwebpUnavailable;
    const ext = path.extname(tmdbPath).toLowerCase();
    const baseName = `${kind}-${shortId(tmdbPath, 16)}`;
    const webpFile = path.join(this.cfg.cacheDir, 'images', `${baseName}.webp`);
    const origFile = path.join(this.cfg.cacheDir, 'images', `${baseName}${ext}`);
    const key = preferWebp ? webpFile : origFile;

    const missedAt = this.missing.get(key);
    if (missedAt && Date.now() - missedAt < this.NEGATIVE_TTL_MS) return Promise.resolve(null);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = this.resolveFile(kind, tmdbPath, webpFile, origFile, preferWebp).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async resolveFile(
    kind: ArtKind,
    tmdbPath: string,
    webpFile: string,
    origFile: string,
    preferWebp: boolean,
  ): Promise<string | null> {
    if (preferWebp) {
      if (await exists(webpFile)) return webpFile;
      // Upgrade previously cached JPG/PNG artwork on disk into WebP without re-fetching TMDB
      if (await exists(origFile)) {
        try {
          const raw = await fs.readFile(origFile);
          const profile = WEBP_PROFILE[kind];
          const webp = await convertBufferToWebp(this.cfg.ffmpeg, raw, profile);
          if (webp) {
            await writeFileAtomic(webpFile, webp);
            return webpFile;
          }
        } catch { /* fall through to returning original or fetching */ }
        return origFile;
      }
    } else if (await exists(origFile)) {
      return origFile;
    }

    try {
      const res = await fetch(`${this.cfg.tmdb.imageBase}/${SIZE[kind]}${tmdbPath}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) {
        if (this.missing.size >= 500) {
          const oldest = this.missing.keys().next().value;
          if (oldest) this.missing.delete(oldest);
        }
        this.missing.set(preferWebp ? webpFile : origFile, Date.now());
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0 || buf.length > MAX_BYTES) return null;

      if (preferWebp) {
        const profile = WEBP_PROFILE[kind];
        const webp = await convertBufferToWebp(this.cfg.ffmpeg, buf, profile);
        if (webp) {
          await writeFileAtomic(webpFile, webp);
          this.missing.delete(webpFile);
          return webpFile;
        }
      }

      await writeFileAtomic(origFile, buf);
      this.missing.delete(origFile);
      return origFile;
    } catch {
      return null;
    }
  }
}

export async function statOrNull(p: string) {
  try {
    return await fs.stat(p);
  } catch {
    return null;
  }
}

/** Discord avatars are fetched by OUR server, cached as WebP, so the Activity iframe never needs the Discord CDN. */
export class AvatarCache {
  private inflight = new Map<string, Promise<string | null>>();
  constructor(private cfg: Config) {}

  get(userId: string, hash: string, opts: { acceptWebp?: boolean } = {}): Promise<string | null> {
    const preferWebp = opts.acceptWebp !== false && !libwebpUnavailable;
    const webpFile = path.join(this.cfg.cacheDir, 'avatars', `${userId}-${hash}.webp`);
    const pngFile = path.join(this.cfg.cacheDir, 'avatars', `${userId}-${hash}.png`);
    const key = preferWebp ? webpFile : pngFile;
    const cur = this.inflight.get(key);
    if (cur) return cur;
    const p = (async () => {
      if (preferWebp) {
        if (await exists(webpFile)) return webpFile;
        if (await exists(pngFile)) {
          try {
            const raw = await fs.readFile(pngFile);
            const webp = await convertBufferToWebp(this.cfg.ffmpeg, raw, { quality: 82 });
            if (webp) {
              await writeFileAtomic(webpFile, webp);
              return webpFile;
            }
          } catch { /* fallback */ }
          return pngFile;
        }
      } else if (await exists(pngFile)) {
        return pngFile;
      }

      try {
        const res = await fetch(`${this.cfg.discord.cdnBase}/avatars/${userId}/${hash}.png?size=64`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > 1024 * 1024) return null;
        if (preferWebp) {
          const webp = await convertBufferToWebp(this.cfg.ffmpeg, buf, { quality: 82 });
          if (webp) {
            await writeFileAtomic(webpFile, webp);
            return webpFile;
          }
        }
        await writeFileAtomic(pngFile, buf);
        return pngFile;
      } catch {
        return null;
      }
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}
