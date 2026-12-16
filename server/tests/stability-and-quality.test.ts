import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { ProviderHealthTracker } from '../src/streaming/provider-health';
import { detectHlsQuality } from '../src/streaming/adapters/dizibal/helpers';
import { decodeSubtitle, assToVtt } from '../src/library/subtitles';
import { extractSubtitleFromZip } from '../src/subtitles/subdl-api';
import { analyzeSubtitleRelease } from '../src/subtitles/subtitle-ranking';
import { isCamRelease } from '../src/streaming/extractors/cloud-hosters';
import { PlaybackOrchestrator } from '../src/streaming/playback-orchestrator';
import { ProviderRegistry } from '../src/streaming/provider-registry';
import { ProviderHealthTracker } from '../src/streaming/provider-health';

function buildMinimalZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean; dataDescriptor?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = entry.deflate ? zlib.deflateRawSync(entry.data) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const flags = entry.dataDescriptor ? 0x0008 : 0x0000;

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    // If bit-3 dataDescriptor is set, local header sizes are 0!
    lfh.writeUInt32LE(entry.dataDescriptor ? 0 : compressed.length, 18);
    lfh.writeUInt32LE(entry.dataDescriptor ? 0 : entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const dd = entry.dataDescriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (entry.dataDescriptor) {
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(0, 4);
      dd.writeUInt32LE(compressed.length, 8);
      dd.writeUInt32LE(entry.data.length, 12);
    }

    const localChunk = Buffer.concat([lfh, nameBuf, compressed, dd]);
    localParts.push(localChunk);

    // Central directory header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(Buffer.concat([cd, nameBuf]));
    offset += localChunk.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('ProviderHealthTracker triggers cooldown on exact FAILURE_THRESHOLD (3) and clears on success', () => {
  const tracker = new ProviderHealthTracker();
  const provider = 'vidsrc';
  const now = Date.now();

  tracker.recordFailure({ provider, sourceUrl: 'https://a.test/1', failureType: 'http_timeout', timestamp: now });
  assert.equal(tracker.isProviderInCooldown(provider), false);

  tracker.recordFailure({ provider, sourceUrl: 'https://a.test/2', failureType: 'http_timeout', timestamp: now + 1 });
  assert.equal(tracker.isProviderInCooldown(provider), false);

  // 3rd failure must trigger cooldown immediately (no off-by-one 4th failure bug)
  tracker.recordFailure({ provider, sourceUrl: 'https://a.test/3', failureType: 'http_timeout', timestamp: now + 2 });
  assert.equal(tracker.isProviderInCooldown(provider), true);

  tracker.recordSuccess(provider, 'https://a.test/ok');
  assert.equal(tracker.isProviderInCooldown(provider), false);
});

test('detectHlsQuality picks maximum height across all variants including 4K', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480',
    '480p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160',
    '4k.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080',
    '1080p.m3u8',
  ].join('\n');

  assert.equal(detectHlsQuality(master), '4K');
  assert.equal(detectHlsQuality('#EXT-X-STREAM-INF:RESOLUTION=2560x1440\n1440p.m3u8'), '1440p');
  assert.equal(detectHlsQuality('#EXTM3U\n#EXTINF:6.0,\nseg0.ts'), null);
});

test('decodeSubtitle handles Windows-1256 Arabic across ara/ar-EG/arabic variants and converts ASS safely', () => {
  // Windows-1256 bytes for "مرحبا" (م=0xE3, ر=0xD1, ح=0xCD, ب=0xC8, ا=0xC7)
  const cp1256 = Buffer.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]);
  assert.equal(decodeSubtitle(cp1256, 'ara'), 'مرحبا');
  assert.equal(decodeSubtitle(cp1256, 'ar-EG'), 'مرحبا');
  assert.equal(decodeSubtitle(cp1256, 'arabic'), 'مرحبا');

  const assSample = [
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.50,0:00:04.25,Default,,0,0,0,,{\\pos(100,200)}مرحبا\\Nبكم',
  ].join('\n');
  const vtt = assToVtt(assSample);
  assert.match(vtt, /00:00:01\.500 --> 00:00:04\.250/);
  assert.match(vtt, /مرحبا\nبكم/);
  assert.ok(!vtt.includes('\\pos'));
});

test('extractSubtitleFromZip handles deflated bit-3 data-descriptor ZIP archives via Central Directory', () => {
  const srt = Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHello World\n', 'utf8');
  const zip = buildMinimalZip([
    { name: 'readme.txt', data: Buffer.from('ignored') },
    { name: 'movie.ar.srt', data: srt, deflate: true, dataDescriptor: true },
  ]);

  const extracted = extractSubtitleFromZip(zip);
  assert.ok(extracted);
  assert.equal(extracted.name, 'movie.ar.srt');
  assert.equal(extracted.data.toString('utf8'), srt.toString('utf8'));
});

test('analyzeSubtitleRelease rewards clean WEB-DL/BluRay and avoids false positive TS on digital titles', () => {
  const cleanWeb = analyzeSubtitleRelease('Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H.264-NTb.ar.srt');
  assert.equal(cleanWeb.isCamOrTs, false);
  assert.equal(cleanWeb.releaseType, 'WEB-DL');
  assert.equal(cleanWeb.isSyncedDigital, true);
  assert.ok(cleanWeb.score >= 85);

  const webWithTsToken = analyzeSubtitleRelease('Show.S01E01.WEB.ts.Sync.srt');
  assert.equal(webWithTsToken.isCamOrTs, false);

  const cam = analyzeSubtitleRelease('Movie.2024.HDCAM.TS.srt');
  assert.equal(cam.isCamOrTs, true);
  assert.equal(cam.isSyncedDigital, false);
  assert.ok(cam.score < 0);
});

test('isCamRelease catches HDCAM/HDTC/LiNE while allowing clean WEB-DL and BluRay titles', () => {
  assert.equal(isCamRelease('Clayface (2026) HDTC [Hindi (LiNE) & English] 1080p'), true);
  assert.equal(isCamRelease('Movie.2026.1080p.HDCAM.Rip.mkv'), true);
  assert.equal(isCamRelease('Movie.2026.HDTS.PreDVD.mp4'), true);

  assert.equal(isCamRelease('Clayface (2026) WEB-DL 2160p 4K SDR HDR x264 ESubs'), false);
  assert.equal(isCamRelease('Dexter.S01E01.1080p.BluRay.x264.mkv'), false);
});

test('PlaybackOrchestrator ranks verified direct HTTP WEB-DL above blind embeds and demotes CAM', async () => {
  const reg = new ProviderRegistry();
  const health = new ProviderHealthTracker();
  // Replace adapters with deterministic stubs inside local registry
  for (const existing of reg.getAll()) {
    reg.setEnabled(existing.id, false);
  }
  reg.register({
    id: 'vidrift',
    name: 'Vidrift',
    isSupported: true,
    supportedTypes: ['movie'],
    basePriority: 130,
    healthCheck: async () => true,
    resolve: async () => ({
      providerId: 'vidrift',
      providerName: 'Vidrift',
      isSupported: true,
      sources: [{
        id: 'vidrift-1',
        url: 'https://embed.vidrift.net/embed/movie/1400940',
        type: 'embed',
        embedUrl: 'https://embed.vidrift.net/embed/movie/1400940',
        quality: '1080p',
        providerId: 'vidrift',
        providerName: 'Vidrift',
        isEmbed: true,
        priority: 130,
      }],
    }),
  });
  reg.register({
    id: 'moviesdrive',
    name: 'MoviesDrive',
    isSupported: true,
    supportedTypes: ['movie'],
    basePriority: 75,
    healthCheck: async () => true,
    resolve: async () => ({
      providerId: 'moviesdrive',
      providerName: 'MoviesDrive',
      isSupported: true,
      sources: [
        {
          id: 'md-cam',
          url: 'https://cdn.test/Movie.2026.HDCAM.mp4',
          type: 'mp4',
          quality: '1080P',
          providerId: 'moviesdrive',
          providerName: 'MoviesDrive',
          isEmbed: false,
          priority: 75,
        },
        {
          id: 'md-webdl',
          url: 'https://cdn.test/Movie.2026.1080p.WEB-DL.mp4',
          type: 'mp4',
          quality: '1080P',
          providerId: 'moviesdrive',
          providerName: 'MoviesDrive',
          isEmbed: false,
          priority: 75,
          headers: { 'X-Stream-Format': 'mp4' },
        },
      ],
    }),
  });

  reg.setEnabled('vidrift', true);
  reg.setEnabled('moviesdrive', true);

  const orch = new PlaybackOrchestrator(reg, health);
  const cfg = await orch.resolveMovie(1400940);
  assert.ok(cfg.source);
  assert.equal(cfg.source.id, 'md-webdl');
  assert.equal(cfg.alternatives[cfg.alternatives.length - 1]?.id, 'md-cam');
});
