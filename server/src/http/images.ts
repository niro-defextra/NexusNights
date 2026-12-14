import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config';
import { exists, shortId, writeFileAtomic } from '../util/fsx';

const SIZE = { hero: 'original', poster: 'w500', backdrop: 'w1280', still: 'w780', logo: 'w500', thumb: 'w185', card: 'w342' } as const;
export type ArtKind = keyof typeof SIZE;
const TMDB_PATH = /^\/[\w-]+\.(jpg|jpeg|png|webp)$/i;
const MAX_BYTES = 10 * 1024 * 1024;
/**
 * Bump whenever the headers artwork is served with change (CORP/CORS/cache policy) so browsers and
 * CDNs stop reusing copies cached under the old policy.
 */
const ARTWORK_URL_VERSION = 2;

export function tmdbArtworkUrl(kind: ArtKind, tmdbPath: string | null | undefined): string | null {
  if (!tmdbPath || !TMDB_PATH.test(tmdbPath)) return null;
  return `/api/images/tmdb/${kind}/${encodeURIComponent(tmdbPath.slice(1))}?v=${ARTWORK_URL_VERSION}`;
}

/**
 * Downloads TMDB artwork once and serves it from disk afterwards. The browser therefore only
 * ever talks to OUR server (→ a single Discord URL mapping), never to image.tmdb.org.
 */
export class ImageCache {
  private inflight = new Map<string, Promise<string | null>>();
  private missing = new Map<string, number>();
  private readonly NEGATIVE_TTL_MS = 5 * 60 * 1000;
  constructor(private cfg: Config) {}

  get(kind: ArtKind, tmdbPath: string): Promise<string | null> {
    if (!TMDB_PATH.test(tmdbPath)) return Promise.resolve(null); // also blocks SSRF-ish paths like "/../x"
    const ext = path.extname(tmdbPath).toLowerCase();
    const file = path.join(this.cfg.cacheDir, 'images', `${kind}-${shortId(tmdbPath, 16)}${ext}`);
    const missedAt = this.missing.get(file);
    if (missedAt && Date.now() - missedAt < this.NEGATIVE_TTL_MS) return Promise.resolve(null);
    const existing = this.inflight.get(file);
    if (existing) return existing;
    const p = this.download(kind, tmdbPath, file).finally(() => this.inflight.delete(file));
    this.inflight.set(file, p);
    return p;
  }

  private async download(kind: ArtKind, tmdbPath: string, file: string): Promise<string | null> {
    if (await exists(file)) return file;
    try {
      const res = await fetch(`${this.cfg.tmdb.imageBase}/${SIZE[kind]}${tmdbPath}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) {
        if (this.missing.size >= 500) {
          const oldest = this.missing.keys().next().value;
          if (oldest) this.missing.delete(oldest);
        }
        this.missing.set(file, Date.now());
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0 || buf.length > MAX_BYTES) return null;
      await writeFileAtomic(file, buf);
      this.missing.delete(file);
      return file;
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

/** Discord avatars are fetched by OUR server so the Activity iframe never needs the Discord CDN. */
export class AvatarCache {
  private inflight = new Map<string, Promise<string | null>>();
  constructor(private cfg: Config) {}

  get(userId: string, hash: string): Promise<string | null> {
    const file = path.join(this.cfg.cacheDir, 'avatars', `${userId}-${hash}.png`);
    const cur = this.inflight.get(file);
    if (cur) return cur;
    const p = (async () => {
      if (await exists(file)) return file;
      try {
        const res = await fetch(`${this.cfg.discord.cdnBase}/avatars/${userId}/${hash}.png?size=64`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > 1024 * 1024) return null;
        await writeFileAtomic(file, buf);
        return file;
      } catch {
        return null;
      }
    })().finally(() => this.inflight.delete(file));
    this.inflight.set(file, p);
    return p;
  }
}
