import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config';
import {
  convertBufferToWebp,
  ImageCache,
  isWebpBuffer,
  tmdbArtworkUrl,
  wantsWebp,
} from '../src/http/images';

test('wantsWebp detects browser Accept header support and handles missing header cleanly', () => {
  assert.equal(wantsWebp('image/avif,image/webp,image/apng,image/*,*/*;q=0.8'), true);
  assert.equal(wantsWebp('*/*'), true);
  assert.equal(wantsWebp(undefined), true);
  assert.equal(wantsWebp('image/png, image/jpeg'), false);
});

test('tmdbArtworkUrl emits cache-busted v=3 artwork URLs', () => {
  assert.equal(
    tmdbArtworkUrl('poster', '/abc123.jpg'),
    '/api/images/tmdb/poster/abc123.jpg?v=3',
  );
  assert.equal(tmdbArtworkUrl('poster', '/../bad.jpg'), null);
});

test('convertBufferToWebp converts real PNG to valid RIFF/WEBP smaller buffer', async () => {
  const pngPath = path.resolve(__dirname, '../../client/public/favicon.png');
  const pngBuf = await fs.readFile(pngPath);
  const webpBuf = await convertBufferToWebp('ffmpeg', pngBuf, { quality: 82, maxWidth: 256 });
  assert.ok(webpBuf, 'expected ffmpeg libwebp conversion to succeed');
  assert.equal(isWebpBuffer(webpBuf), true);
  assert.ok(webpBuf.length < pngBuf.length, `expected WebP (${webpBuf.length}) < PNG (${pngBuf.length})`);
});

test('ImageCache downloads TMDB image once and stores compressed .webp on disk', async (t: TestContext) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-webp-'));
  const pngBuf = await fs.readFile(path.resolve(__dirname, '../../client/public/favicon.png'));
  let hits = 0;

  const srv = http.createServer((_req, res) => {
    hits++;
    res.setHeader('Content-Type', 'image/png');
    res.end(pngBuf);
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = (srv.address() as { port: number }).port;

  t.after(async () => {
    srv.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const base = loadConfig(
    {
      NODE_ENV: 'development',
      MEDIA_PATH: root,
      DATA_PATH: root,
      CLIENT_DIST: root,
    },
    { loadDotenv: false },
  );
  const cfg = {
    ...base,
    cacheDir: path.join(root, 'cache'),
    tmdb: { ...base.tmdb, imageBase: `http://127.0.0.1:${port}` },
  };

  const cache = new ImageCache(cfg);
  const out1 = await cache.get('poster', '/sample_poster.png', { acceptWebp: true });
  assert.ok(out1 && out1.endsWith('.webp'), `expected .webp cached path, got ${out1}`);
  const saved = await fs.readFile(out1);
  assert.equal(isWebpBuffer(saved), true);

  // Second request hits disk cache without calling upstream HTTP server again
  const out2 = await cache.get('poster', '/sample_poster.png', { acceptWebp: true });
  assert.equal(out2, out1);
  assert.equal(hits, 1);
});
