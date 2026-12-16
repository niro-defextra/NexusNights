import { loadConfig } from '../../config';
import { TmdbClient } from '../../metadata/tmdb';

let sharedTmdb: TmdbClient | null = null;

/**
 * Registers the server's primary TmdbClient so streaming adapters, orchestrators,
 * and scrapers share the same L1/L2 cache, inflight deduplication, and rate limiter.
 */
export function registerSharedTmdb(client: TmdbClient): void {
  sharedTmdb = client;
}

export function getSharedTmdb(): TmdbClient {
  if (!sharedTmdb) {
    sharedTmdb = new TmdbClient(loadConfig());
  }
  return sharedTmdb;
}
