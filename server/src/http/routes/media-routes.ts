import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { ID_RE, exists, safeJoin, writeFileAtomic } from '../../util/fsx';
import { mapLimit } from '../../util/limiter';
import { legacySpritePath, legacyThumbPath, spritePath, thumbPath } from '../../library/thumbs';
import { selectBestLogo } from '../../metadata/tmdb';
import { convertBufferToWebp, tmdbArtworkUrl, wantsWebp } from '../images';
import { resolveLang } from '../present';
import { notFound, withDeadline, wrap } from '../../core/http/route-helpers';
import { FILE_OPTS, type RouteContext } from './context';

export function registerMediaRoutes(router: express.Router, ctx: RouteContext): void {
  const { svc, present, images, limiters } = ctx;
  const { store, cfg } = svc;
  const { assetLimiter, apiLimiter } = limiters;

  // ── Static-ish assets (cached hard, generous limit) ─────────────────────────
  router.get('/images/:kind(poster|backdrop|still)/:id', assetLimiter, wrap(async (req, res) => {
    const { kind, id } = req.params as { kind: 'poster' | 'backdrop' | 'still'; id: string };
    if (!ID_RE.test(id)) return notFound(res);
    const acceptWebp = wantsWebp(req.headers.accept);
    res.vary('Accept');

    let tmdbPath: string | undefined;
    let localFile: string | undefined;
    if (kind === 'still') {
      const m = store.media.get(id);
      if (!m) return notFound(res);
      localFile = m.meta?.stillFile;
      tmdbPath = m.meta?.stillPath;
      if (!localFile && !tmdbPath) {
        const t = thumbPath(cfg, id);
        if (m.assets.thumb && (await exists(t))) return res.sendFile(t, FILE_OPTS);
        const leg = legacyThumbPath(cfg, id);
        return m.assets.thumb && (await exists(leg)) ? res.sendFile(leg, FILE_OPTS) : notFound(res);
      }
    } else {
      const meta = store.titles.get(id)?.meta;
      if (!meta) return notFound(res);
      localFile = kind === 'poster' ? meta.posterFile : meta.backdropFile;
      tmdbPath = kind === 'poster' ? meta.posterPath : meta.backdropPath;
    }

    if (localFile) {
      const abs = safeJoin(cfg.overridesDir, localFile);
      if (!(await exists(abs))) return notFound(res);
      if (acceptWebp && !localFile.toLowerCase().endsWith('.webp')) {
        const cachedLocal = path.join(cfg.cacheDir, 'images', `override-${kind}-${id}.webp`);
        if (await exists(cachedLocal)) return res.sendFile(cachedLocal, FILE_OPTS);
        try {
          const raw = await fs.readFile(abs);
          const webp = await convertBufferToWebp(cfg.ffmpeg, raw, {
            quality: 82,
            maxWidth: kind === 'backdrop' ? 1280 : kind === 'still' ? 780 : 500,
          });
          if (webp) {
            await writeFileAtomic(cachedLocal, webp);
            return res.sendFile(cachedLocal, FILE_OPTS);
          }
        } catch { /* fallback to sending original override */ }
      }
      return res.sendFile(abs, FILE_OPTS);
    }
    const file = tmdbPath ? await images.get(kind, tmdbPath, { acceptWebp }) : null;
    return file ? res.sendFile(file, FILE_OPTS) : notFound(res);
  }));

  router.get('/images/tmdb/:kind(hero|poster|backdrop|still|logo|thumb|card)/:file', assetLimiter, wrap(async (req, res) => {
    const { kind, file } = req.params as {
      kind: 'hero' | 'poster' | 'backdrop' | 'still' | 'logo' | 'thumb' | 'card';
      file: string;
    };
    res.vary('Accept');
    const cached = await images.get(kind, `/${file}`, { acceptWebp: wantsWebp(req.headers.accept) });
    if (cached) return res.sendFile(cached, FILE_OPTS);
    res.setHeader('Cache-Control', 'public, max-age=300');
    return notFound(res);
  }));

  router.get('/thumbs/:file', assetLimiter, wrap(async (req, res) => {
    const m = /^([a-f0-9]{12})\.(webp|jpg)$/.exec(req.params.file);
    if (!m || !store.media.get(m[1])?.assets.thumb) return notFound(res);
    const webp = thumbPath(cfg, m[1]);
    if (await exists(webp)) return res.sendFile(webp, FILE_OPTS);
    const legacy = legacyThumbPath(cfg, m[1]);
    return (await exists(legacy)) ? res.sendFile(legacy, FILE_OPTS) : notFound(res);
  }));

  router.get('/sprites/:file', assetLimiter, wrap(async (req, res) => {
    const m = /^([a-f0-9]{12})\.(webp|jpg)$/.exec(req.params.file);
    if (!m || !store.media.get(m[1])?.assets.sprite) return notFound(res);
    const webp = spritePath(cfg, m[1]);
    if (await exists(webp)) return res.sendFile(webp, FILE_OPTS);
    const legacy = legacySpritePath(cfg, m[1]);
    return (await exists(legacy)) ? res.sendFile(legacy, FILE_OPTS) : notFound(res);
  }));

  // ── Local Playback & Media ──────────────────────────────────────────────────
  router.get('/stream/:id', assetLimiter, (req, res) => {
    const item = ID_RE.test(req.params.id) ? store.media.get(req.params.id) : undefined;
    if (!item) return notFound(res);
    if (item.playback?.mode !== 'direct') return res.status(409).json({ error: 'use_hls' });
    res.sendFile(safeJoin(cfg.mediaDir, item.relPath), { acceptRanges: true, dotfiles: 'allow', maxAge: '1h' }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'not_found' });
    });
  });

  router.get('/hls/:id/status', apiLimiter, wrap(async (req, res) => {
    const item = ID_RE.test(req.params.id) ? store.media.get(req.params.id) : undefined;
    if (!item) return notFound(res);
    if (item.playback?.mode !== 'hls') return res.status(409).json({ error: 'use_direct' });
    res.set('Cache-Control', 'no-store').json(await svc.hls.status(item));
  }));

  router.get('/hls/:id/:file', assetLimiter, wrap(async (req, res) => {
    const item = ID_RE.test(req.params.id) ? store.media.get(req.params.id) : undefined;
    const fm = /^([A-Za-z0-9_-]{1,40})\.(m3u8|ts)$/.exec(req.params.file);
    if (!item || !fm) return notFound(res);
    const found = await svc.hls.lookup(item);
    if (!found) return notFound(res);
    const abs = path.join(found.dir, req.params.file);
    if (!(await exists(abs))) return notFound(res);
    const isPlaylist = fm[2] === 'm3u8';
    res.sendFile(abs, {
      dotfiles: 'deny',
      headers: {
        'Content-Type': isPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Cache-Control': isPlaylist && !found.finished ? 'no-store' : 'public, max-age=86400, immutable',
      },
    });
  }));

  // Batch lookup (Continue Watching)
  router.get('/media', apiLimiter, wrap(async (req, res) => {
    const rawIds = String(req.query.ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
    const lang = resolveLang(req.query.lang);
    const resolved: Array<Awaited<ReturnType<typeof present.streamingEpisodeSummary>>> = new Array(rawIds.length).fill(null);
    await mapLimit(rawIds, 6, async (id, idx) => {
      if (ID_RE.test(id)) {
        const m = store.media.get(id);
        resolved[idx] = m ? present.episode(m, lang) : null;
        return;
      }
      if (
        id.startsWith('streaming-movie-') ||
        id.startsWith('streaming-tv-') ||
        id.startsWith('movie-') ||
        id.startsWith('tv-')
      ) {
        resolved[idx] = await present.streamingEpisodeSummary(id, lang);
      }
    });
    const items = resolved.filter((x): x is NonNullable<typeof x> => x !== null);
    res.json({ items });
  }));

  router.get('/library', apiLimiter, (req, res) => {
    const lang = resolveLang(req.query.lang);
    const list = [...store.titles.values()]
      .sort((a, b) => b.addedAt - a.addedAt)
      .map((t) => present.summary(t, lang));
    res.json({ titles: list });
  });

  router.get('/titles/:id', apiLimiter, (req, res) => {
    const t = ID_RE.test(req.params.id) ? store.titles.get(req.params.id) : undefined;
    if (!t) return notFound(res);
    res.json(present.titleDetail(t, resolveLang(req.query.lang)));
  });

  async function resolveMediaLogoUrl(
    kind: 'movie' | 'tv',
    tmdbId: number | undefined,
    lang: string,
  ): Promise<string | null> {
    if (!svc.tmdb.enabled || !tmdbId || isNaN(tmdbId)) return null;
    try {
      const imagesData = await withDeadline(svc.tmdb.getImages(kind, tmdbId), null, 1200);
      const logo = selectBestLogo(imagesData?.logos, lang);
      return logo ? tmdbArtworkUrl('logo', logo.filePath) : null;
    } catch {
      return null;
    }
  }

  router.get('/media/:id', apiLimiter, wrap(async (req, res) => {
    const id = req.params.id;
    const lang = resolveLang(req.query.lang);

    if (
      id.startsWith('streaming-movie-') ||
      id.startsWith('streaming-tv-') ||
      id.startsWith('movie-') ||
      id.startsWith('tv-')
    ) {
      const summary = await present.streamingEpisodeSummary(id, lang);
      if (!summary) return notFound(res);

      let prevId: string | null = null;
      let nextId: string | null = null;

      if (summary.season !== null && summary.episode !== null) {
        const tvId = summary.titleId.replace(/^tv-/, '');
        if (summary.episode > 1) {
          prevId = `streaming-tv-${tvId}-${summary.season}-${summary.episode - 1}`;
        }
        nextId = `streaming-tv-${tvId}-${summary.season}-${summary.episode + 1}`;
      }

      const tmdbId = parseInt(summary.titleId.replace(/^(?:movie|tv)-/, ''), 10) || undefined;
      const tmdbType = summary.kind === 'movie' ? ('movie' as const) : ('tv' as const);
      const logoUrl = await resolveMediaLogoUrl(tmdbType, tmdbId, lang);

      return res.json({
        ...summary,
        width: null,
        height: null,
        playback: null,
        audioTracks: [],
        subtitles: [],
        sprite: null,
        prevId,
        nextId,
        tmdbId,
        tmdbType,
        logoUrl,
      });
    }

    const m = ID_RE.test(id) ? store.media.get(id) : undefined;
    if (!m) return notFound(res);
    const detail = present.detail(m, lang);
    const logoUrl = detail.tmdbId
      ? await resolveMediaLogoUrl(detail.tmdbType === 'tv' ? 'tv' : 'movie', detail.tmdbId, lang)
      : null;
    res.json({ ...detail, logoUrl });
  }));
}
