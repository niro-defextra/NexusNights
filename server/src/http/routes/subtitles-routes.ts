import express from 'express';
import { decodeSubtitle, embeddedToVtt, externalToVtt, subtitleBufferToVtt } from '../../library/subtitles';
import { ID_RE, safeJoin } from '../../util/fsx';
import { isSafePublicUrl } from '../../util/ssrf';
import { unifiedSubtitles } from '../../subtitles/unified-subtitles';
import { subdlAPI } from '../../subtitles/subdl-api';
import {
  correlateSpeechAndSubtitles,
  extractAudioSlicePcm,
  extractSpeechEnvelopeFromPcm,
  parseSubtitleIntervals,
} from '../../subtitles/audio-sync';
import { getProviderStream } from '../../streaming/provider-stream-proxy';
import { aniSkipService } from '../../streaming/aniskip-service';
import { skipSegmentsService } from '../../streaming/skip-segments-service';
import { CHROME_UA } from '../../core/net/constants';
import { notFound, wrap } from '../../core/http/route-helpers';
import type { RouteContext } from './context';

export function registerSubtitlesRoutes(router: express.Router, ctx: RouteContext): void {
  const { svc, limiters } = ctx;
  const { store, cfg } = svc;
  const { apiLimiter, assetLimiter } = limiters;

  /**
   * GET /api/subtitles/search
   * Search for external subtitles via Unified Subtitles (Wyzie, SubDL, OpenSubtitles)
   */
  router.get('/subtitles/search', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parseInt(req.query.tmdbId as string, 10);
    const type = req.query.type as string;
    const season = req.query.season ? parseInt(req.query.season as string, 10) : undefined;
    const episode = req.query.episode ? parseInt(req.query.episode as string, 10) : undefined;
    const languages = req.query.languages as string | undefined;
    const releaseHint = typeof req.query.releaseHint === 'string' ? req.query.releaseHint.slice(0, 160) : undefined;

    if (!tmdbId || isNaN(tmdbId) || !type || !['movie', 'tv'].includes(type)) {
      return res.status(400).json({ error: 'Invalid parameters' });
    }

    try {
      const subtitles = await unifiedSubtitles.searchSubtitles({
        tmdbId,
        type: type as 'movie' | 'tv',
        season,
        episode,
        languages,
        releaseHint,
      });

      res.json({ subtitles });
    } catch (error: any) {
      console.error('[Subtitles] Search error:', error);
      res.status(502).json({ error: error.message || 'Failed to search subtitles' });
    }
  }));

  /**
   * GET /api/subtitles/download/:fileId
   */
  router.get('/subtitles/download/:fileId', apiLimiter, wrap(async (req, res) => {
    const fileId = req.params.fileId;
    if (!fileId) {
      return res.status(400).json({ error: 'Missing file ID' });
    }

    try {
      const downloadInfo = await unifiedSubtitles.getDownloadLink(fileId);
      res.json(downloadInfo);
    } catch (error: any) {
      console.error('[Subtitles] Download error:', error.message || error);
      const isQuota = /حد التحميل|allowed 5 subtitles|VIP/i.test(error.message || '');
      res.status(isQuota ? 429 : 502).json({ error: error.message || 'Failed to get download link' });
    }
  }));

  /**
   * GET /api/subtitles/subdl-stream
   */
  router.get('/subtitles/subdl-stream', assetLimiter, wrap(async (req, res) => {
    const url = req.query.url as string;
    if (!url || !isSafePublicUrl(url)) return res.status(400).send('Invalid or forbidden url parameter');

    const data = await subdlAPI.downloadAndExtract(url);
    if (!data) return res.status(404).send('Failed to extract subtitle from SubDL archive');

    const langHint = typeof req.query.lang === 'string' ? req.query.lang : undefined;
    const vtt = subtitleBufferToVtt(data, langHint);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(vtt);
  }));

  /**
   * GET /api/subtitles/proxy
   */
  router.get('/subtitles/proxy', assetLimiter, wrap(async (req, res) => {
    const targetUrl = req.query.url as string;
    if (!targetUrl || !isSafePublicUrl(targetUrl)) {
      return res.status(400).send('Invalid or forbidden url parameter');
    }

    try {
      let referer = '';
      try {
        referer = new URL(targetUrl).origin;
      } catch {
        // invalid URL
      }

      const response = await fetch(targetUrl, {
        headers: {
          'User-Agent': CHROME_UA,
          ...(referer ? { Referer: referer } : {}),
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        return res.status(response.status).send(`Failed to fetch upstream subtitle: ${response.statusText}`);
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      const langHint = typeof req.query.lang === 'string' ? req.query.lang : undefined;
      const vtt = subtitleBufferToVtt(buffer, langHint);

      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(vtt);
    } catch (err: any) {
      console.error('[SubtitlesProxy] Fetch error:', err.message);
      res.status(502).send(`Proxy error: ${err.message}`);
    }
  }));

  /**
   * GET /api/streaming/skip-segments/:kind/:tmdbId
   */
  router.get('/streaming/skip-segments/:kind/:tmdbId', apiLimiter, wrap(async (req, res) => {
    const kindParam = req.params.kind;
    const tmdbId = parseInt(req.params.tmdbId, 10);
    if ((kindParam !== 'movie' && kindParam !== 'tv') || isNaN(tmdbId) || tmdbId <= 0) {
      return res.status(400).json({ error: 'invalid_parameters' });
    }

    const kind = kindParam === 'movie' ? 'movie' : 'series';
    const season = req.query.season != null ? parseInt(String(req.query.season), 10) : undefined;
    const episode = req.query.episode != null ? parseInt(String(req.query.episode), 10) : undefined;

    if (kind === 'series' && (
      season == null || episode == null ||
      isNaN(season) || isNaN(episode) || season < 0 || episode < 1
    )) {
      return res.status(400).json({ error: 'invalid_parameters' });
    }

    const segments = await skipSegmentsService.getSegments({ tmdbId, kind, season, episode });
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(segments);
  }));

  /**
   * GET /api/streaming/aniskip/:malId/:episode
   */
  router.get('/streaming/aniskip/:malId/:episode', apiLimiter, wrap(async (req, res) => {
    const malId = parseInt(req.params.malId, 10);
    const episode = parseInt(req.params.episode, 10);
    if (isNaN(malId) || isNaN(episode)) {
      return res.status(400).json({ error: 'Invalid malId or episode' });
    }
    const timings = await aniSkipService.getSkipTimes(malId, episode);
    res.json(timings);
  }));

  router.get('/subtitles/:id/:track', assetLimiter, wrap(async (req, res, next) => {
    const { id, track } = req.params;
    const tm = /^(ext|emb)-(\d{1,3})\.vtt$/.exec(track);
    const item = ID_RE.test(id) ? store.media.get(id) : undefined;
    if (!tm || !item) return next ? next() : notFound(res);
    const n = Number(tm[2]);
    let vtt: string;
    try {
      if (tm[1] === 'ext') {
        const f = item.subtitleFiles[n];
        if (!f) return notFound(res);
        vtt = await externalToVtt(cfg, svc.ffmpegLimiter, f);
      } else {
        const s = item.probe?.subs.find((x) => x.ord === n && x.textBased);
        if (!s) return notFound(res);
        vtt = await embeddedToVtt(cfg, svc.ffmpegLimiter, item, n);
      }
    } catch {
      return res.status(502).json({ error: 'subtitle_unavailable' });
    }
    res.set('Cache-Control', 'public, max-age=3600').type('text/vtt; charset=utf-8').send(vtt);
  }));

  /**
   * POST /api/subtitles/auto-sync
   * Smart adaptive speech-to-subtitle alignment: extracts a vocal-band audio window
   * from the active local/proxied stream via FFmpeg VAD and cross-correlates it with
   * subtitle cue intervals to recover exact offset + FPS drift.
   */
  router.post('/subtitles/auto-sync', apiLimiter, wrap(async (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : {};
    const mediaId = typeof body.mediaId === 'string' ? body.mediaId.trim() : '';
    const streamUrlRaw = typeof body.streamUrl === 'string' ? body.streamUrl.trim() : '';
    const subtitleUrlRaw = typeof body.subtitleUrl === 'string' ? body.subtitleUrl.trim() : '';
    const vttTextRaw = typeof body.vttText === 'string' ? body.vttText : '';
    const langHint = typeof body.lang === 'string' ? body.lang : undefined;
    const currentTime = typeof body.currentTime === 'number' && Number.isFinite(body.currentTime)
      ? Math.max(0, body.currentTime)
      : 0;
    const currentDrift = typeof body.currentDrift === 'number' && Number.isFinite(body.currentDrift) && body.currentDrift > 0.5
      ? body.currentDrift
      : 1;
    const detectDrift = body.detectDrift !== false;

    const startedAt = Date.now();

    // 1. Obtain subtitle text (prefer client-provided text, fallback to safe URL fetch)
    let subtitleText = vttTextRaw;
    if (!subtitleText && subtitleUrlRaw) {
      let targetUrl = subtitleUrlRaw;
      if (targetUrl.startsWith('/api/subtitles/proxy?')) {
        const parsed = new URL(`http://local${targetUrl}`);
        const uParam = parsed.searchParams.get('url');
        if (uParam) targetUrl = uParam;
      }
      if (!isSafePublicUrl(targetUrl)) {
        return res.status(400).json({ ok: false, error: 'invalid_subtitle_url' });
      }
      try {
        const r = await fetch(targetUrl, {
          headers: { 'User-Agent': CHROME_UA },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) return res.status(502).json({ ok: false, error: `subtitle_fetch_${r.status}` });
        const buf = Buffer.from(await r.arrayBuffer());
        subtitleText = decodeSubtitle(buf, langHint);
      } catch (err: any) {
        return res.status(502).json({ ok: false, error: err?.message || 'subtitle_fetch_failed' });
      }
    }

    if (!subtitleText || subtitleText.length < 16) {
      return res.status(400).json({ ok: false, error: 'missing_subtitle_text' });
    }

    const cues = parseSubtitleIntervals(subtitleText);
    if (cues.length < 3) {
      return res.status(400).json({ ok: false, error: 'too_few_cues' });
    }

    // 2. Resolve audio input target securely (local disk, registered provider stream, or safe public URL)
    let inputUrl = '';
    let isHttp = false;
    let headers: Record<string, string> | undefined;

    const resolvePathOnly = (raw: string): string => {
      if (raw.startsWith('http://') || raw.startsWith('https://')) {
        try {
          return new URL(raw).pathname + new URL(raw).search;
        } catch {
          return raw;
        }
      }
      return raw;
    };

    const relStream = resolvePathOnly(streamUrlRaw);
    const providerMatch = relStream.match(/\/api\/provider-stream-proxy\/(?:master|direct|hls)\/([^/?#.]+)/);
    const localMediaMatch = relStream.match(/\/api\/(?:media|hls)\/([^/?#]+)/);

    if (providerMatch?.[1]) {
      const prov = getProviderStream(providerMatch[1]);
      if (!prov || !isSafePublicUrl(prov.url)) {
        return res.status(404).json({ ok: false, error: 'provider_stream_not_found' });
      }
      inputUrl = prov.url;
      isHttp = true;
      headers = prov.headers;
    } else if ((localMediaMatch?.[1] && ID_RE.test(localMediaMatch[1])) || (mediaId && ID_RE.test(mediaId))) {
      const id = localMediaMatch?.[1] && ID_RE.test(localMediaMatch[1]) ? localMediaMatch[1] : mediaId;
      const item = store.media.get(id);
      if (!item) return res.status(404).json({ ok: false, error: 'media_not_found' });
      inputUrl = safeJoin(cfg.mediaDir, item.relPath);
      isHttp = false;
    } else if (relStream.startsWith('/api/stream-proxy')) {
      try {
        const parsed = new URL(`http://local${relStream}`);
        const uParam = parsed.searchParams.get('url');
        if (!uParam || !isSafePublicUrl(uParam)) {
          return res.status(400).json({ ok: false, error: 'invalid_stream_url' });
        }
        inputUrl = uParam;
        isHttp = true;
      } catch {
        return res.status(400).json({ ok: false, error: 'invalid_stream_url' });
      }
    } else if (streamUrlRaw && isSafePublicUrl(streamUrlRaw)) {
      inputUrl = streamUrlRaw;
      isHttp = true;
    } else {
      return res.status(400).json({ ok: false, error: 'unsupported_stream_source' });
    }

    // Center an 75s analysis window around the viewer's current dialogue position (avoiding silent 0..10s logos when early)
    const firstCueStart = cues[0]?.start ?? 0;
    const anchorCenter = currentTime > 20 ? currentTime : Math.max(currentTime, Math.min(90, firstCueStart + 25));
    const windowStartSec = Math.max(0, Math.floor(anchorCenter - 15));
    const windowDurSec = 70;

    try {
      const pcm = await extractAudioSlicePcm(cfg.ffmpeg, svc.ffmpegLimiter, {
        sourceUrl: inputUrl,
        isHttp,
        headers,
        startSec: windowStartSec,
        durationSec: windowDurSec,
      });

      const { envelope, speechRatio } = extractSpeechEnvelopeFromPcm(pcm);
      if (envelope.length < 50 || speechRatio < 0.025) {
        return res.json({
          ok: false,
          error: 'low_speech_in_window',
          speechRatio,
          analyzedStartSec: windowStartSec,
          elapsedMs: Date.now() - startedAt,
        });
      }

      const result = correlateSpeechAndSubtitles(envelope, windowStartSec, cues, {
        maxLagSec: 45,
        testDriftRates: detectDrift ? undefined : [currentDrift],
        preferredDrift: currentDrift,
      });

      return res.json({
        ok: result.confidence >= 18,
        ...result,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err: any) {
      console.warn('[SubtitlesAutoSync] Audio analysis failed:', err?.message || err);
      return res.status(502).json({
        ok: false,
        error: 'audio_analysis_failed',
        message: err?.message || 'Failed to inspect stream audio',
        elapsedMs: Date.now() - startedAt,
      });
    }
  }));
}
