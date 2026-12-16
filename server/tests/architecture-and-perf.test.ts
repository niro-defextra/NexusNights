import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LibraryStore } from '../src/library/store';
import { DiscoveryService } from '../src/modules/catalog/discovery.service';
import { initHttpPool, getHttpPoolStats, closeHttpPool } from '../src/core/net/http-client';
import { getRuntimePerformanceStats } from '../src/core/telemetry/perf-metrics';
import { unwrapPngWrappedTs } from '../src/streaming/ts-sanitizer';
import { PlaybackOrchestrator } from '../src/streaming/playback-orchestrator';
import { ProviderRegistry } from '../src/streaming/provider-registry';
import { ProviderHealthTracker } from '../src/streaming/provider-health';
import type { MediaItem, Title } from '../src/types';

test('LibraryStore O(1) findByTmdb and findEpisode indexes work accurately', () => {
  const store = new LibraryStore({ indexFile: '/tmp/nonexistent-library.json' } as any);
  const titles: Title[] = [
    {
      id: 'movie-abc',
      kind: 'movie',
      dirName: 'Movie ABC',
      addedAt: 1000,
      meta: { tmdbId: 969681, titles: { en: 'Spider-Man' }, overview: {} },
    } as any,
    {
      id: 'series-xyz',
      kind: 'series',
      dirName: 'Series XYZ',
      addedAt: 2000,
      meta: { tmdbId: 1396, titles: { en: 'Breaking Bad' }, overview: {} },
    } as any,
  ];
  const media: MediaItem[] = [
    {
      id: 'm1',
      titleId: 'movie-abc',
      relPath: 'movie.mp4',
      season: null,
      episode: null,
      addedAt: 1000,
      subtitleFiles: [],
      assets: { thumb: false, sprite: false },
    } as any,
    {
      id: 'e1',
      titleId: 'series-xyz',
      relPath: 's01e01.mp4',
      season: 1,
      episode: 1,
      addedAt: 2000,
      subtitleFiles: [],
      assets: { thumb: false, sprite: false },
    } as any,
    {
      id: 'e2',
      titleId: 'series-xyz',
      relPath: 's02e05.mp4',
      season: 2,
      episode: 5,
      addedAt: 2100,
      subtitleFiles: [],
      assets: { thumb: false, sprite: false },
    } as any,
  ];

  store.replace(titles, media, '2026-12-15T00:00:00Z');

  assert.equal(store.findByTmdb('movie', 969681)?.id, 'movie-abc');
  assert.equal(store.findByTmdb('series', 1396)?.id, 'series-xyz');
  assert.equal(store.findByTmdb('movie', 999999), undefined);
  assert.equal(store.findEpisode('series-xyz', 2, 5)?.id, 'e2');
  assert.equal(store.findEpisode('series-xyz', 3, 1), undefined);
});

test('DiscoveryService coalesces concurrent requests and caches serialized Buffer + ETag', async () => {
  const store = new LibraryStore({ indexFile: '/tmp/nonexistent-library.json' } as any);
  store.replace([], [], '2026-12-15T00:00:00Z');
  const fakeSvc = {
    cfg: { streaming: { enabled: false }, defaultLang: 'en' },
    store,
    tmdb: { enabled: false },
    status: { state: 'idle', phase: null, done: 0, total: 0, warnings: [] },
  } as any;

  const discovery = new DiscoveryService(fakeSvc);
  const [a, b] = await Promise.all([discovery.getHome('en'), discovery.getHome('en')]);
  assert.equal(a, b, 'inflight coalescing returns same cached payload');
  assert.ok(Buffer.isBuffer(a.jsonBytes));
  assert.ok(Buffer.isBuffer(a.gzipBytes));
  assert.ok(Buffer.isBuffer(a.brBytes));
  assert.ok(a.etag.startsWith('W/"'));

  const c = await discovery.getHome('en');
  assert.equal(c.etag, a.etag);

  discovery.clearCache();
  const d = await discovery.getHome('en');
  assert.notEqual(d, a, 'clearCache invalidates cached object instance');
});

test('HTTP pool and runtime perf telemetry report valid stats cleanly', async () => {
  initHttpPool();
  const poolStats = getHttpPoolStats();
  assert.equal(poolStats.initialized, true);
  assert.equal(typeof poolStats.dnsCacheEntries, 'number');

  const perf = getRuntimePerformanceStats();
  assert.ok(perf.memory.rssMb > 0);
  assert.equal(typeof perf.eventLoop.p95Ms, 'number');
  assert.equal(perf.httpPool.initialized, true);

  await closeHttpPool();
  assert.equal(getHttpPoolStats().initialized, false);
});

test('unwrapPngWrappedTs extracts raw 0x47 MPEG-TS payload from fake PNG tsDa chunk', () => {
  const tsPayload = Buffer.alloc(188, 0xaa);
  tsPayload[0] = 0x47;
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(tsPayload.length, 0);
  const tag = Buffer.from('tsDa', 'ascii');
  const fakePng = Buffer.concat([header, lenBuf, tag, tsPayload, Buffer.alloc(12, 0)]);

  const unwrapped = unwrapPngWrappedTs(fakePng);
  assert.ok(unwrapped);
  assert.equal(unwrapped.length, 188);
  assert.equal(unwrapped[0], 0x47);
});

test('PlaybackOrchestrator returns fast direct sources early without waiting on slow stragglers and isolates cached clones', async () => {
  const reg = new ProviderRegistry();
  const health = new ProviderHealthTracker();
  for (const existing of reg.getAll()) {
    reg.setEnabled(existing.id, false);
  }

  let slowResolveCalls = 0;
  reg.register({
    id: 'moviesdrive',
    name: 'FastDirect',
    isSupported: true,
    supportedTypes: ['movie'],
    basePriority: 100,
    healthCheck: async () => true,
    resolve: async () => ({
      providerId: 'moviesdrive',
      providerName: 'FastDirect',
      isSupported: true,
      sources: [{
        id: 'fast-1080',
        url: 'https://cdn.test/fast-1080p.mp4',
        type: 'mp4',
        quality: '1080p',
        providerId: 'moviesdrive',
        providerName: 'FastDirect',
        isEmbed: false,
        priority: 100,
        headers: { Referer: 'https://cdn.test' },
      }],
    }),
  });
  reg.register({
    id: 'dizibal',
    name: 'SlowScraper',
    isSupported: true,
    supportedTypes: ['movie'],
    basePriority: 50,
    healthCheck: async () => true,
    resolve: () => {
      slowResolveCalls++;
      return new Promise((resolve) => {
        const t = setTimeout(() => {
          resolve({
            providerId: 'dizibal',
            providerName: 'SlowScraper',
            isSupported: true,
            sources: [{
              id: 'slow-720',
              url: 'https://slow.test/720p.m3u8',
              type: 'hls',
              quality: '720p',
              providerId: 'dizibal',
              providerName: 'SlowScraper',
              isEmbed: false,
              priority: 50,
            }],
          });
        }, 5000);
        t.unref();
      });
    },
  });

  reg.setEnabled('moviesdrive', true);
  reg.setEnabled('dizibal', true);

  const orch = new PlaybackOrchestrator(reg, health);
  const t0 = performance.now();
  const [cfg1, cfg2] = await Promise.all([orch.resolveMovie(777001), orch.resolveMovie(777001)]);
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 2200, `Expected early return under 2200ms, got ${elapsed.toFixed(1)}ms`);
  assert.equal(slowResolveCalls, 1, 'inflight coalescing must share one scrape across concurrent callers');
  assert.equal(cfg1.source?.id, 'fast-1080');
  assert.notEqual(cfg1.source, cfg2.source, 'coalesced callers receive distinct clones');

  // Simulate prepareProviderSources mutating cfg1.source.url
  cfg1.source!.url = '/api/provider-stream-proxy/direct/fast-1080';
  const cfg3 = await orch.resolveMovie(777001);
  assert.equal(cfg3.source?.url, 'https://cdn.test/fast-1080p.mp4', 'cached entry must remain unmutated');
});
