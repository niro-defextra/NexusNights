import express from 'express';
import { mapLimit } from '../../util/limiter';
import { selectBestLogo } from '../../metadata/tmdb';
import { tmdbArtworkUrl } from '../images';
import { langToTmdb, resolveLang } from '../present';
import { trailerSniffer } from '../../streaming/trailer-sniffer';
import { playbackOrchestrator } from '../../streaming/playback-orchestrator';
import { notFound, wrap } from '../../core/http/route-helpers';
import type { RouteContext } from './context';

export function registerDiscoveryRoutes(router: express.Router, ctx: RouteContext): void {
  const { svc, deps, present, discovery, discoveryService, profileForRequest, withUser, limiters } = ctx;
  const { store } = svc;
  const { apiLimiter } = limiters;

  router.get('/home', apiLimiter, (req, res) => res.json(present.home(resolveLang(req.query.lang))));

  // Cached global discovery homepage with pre-compressed Buffer & ETag / 304 support
  router.get('/discovery/home', apiLimiter, wrap(async (req, res) => {
    const lang = resolveLang(req.query.lang);
    const payload = await discoveryService.getHome(lang);
    res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=600');
    res.setHeader('ETag', payload.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === payload.etag) {
      return res.status(304).end();
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const ae = String(req.headers['accept-encoding'] || '');
    if (/\bbr\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'br');
      res.setHeader('Content-Length', String(payload.brBytes.length));
      return res.end(payload.brBytes);
    }
    if (/\bgzip\b/i.test(ae)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(payload.gzipBytes.length));
      return res.end(payload.gzipBytes);
    }
    res.setHeader('Content-Length', String(payload.jsonBytes.length));
    res.end(payload.jsonBytes);
  }));

  router.get('/discovery/movie/:tmdbId', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parseInt(req.params.tmdbId, 10);
    if (isNaN(tmdbId)) return res.status(400).json({ error: 'invalid_tmdb_id' });

    const lang = resolveLang(req.query.lang);
    const tmdbLang = langToTmdb(lang);
    const [movie, imagesData] = await Promise.all([
      svc.tmdb.getMovieDetail(tmdbId, tmdbLang),
      svc.tmdb.getImages('movie', tmdbId).catch(() => null),
    ]);
    if (!movie) return notFound(res);

    if (!movie.overview && tmdbLang !== 'en-US') {
      const enMovie = await svc.tmdb.getMovieDetail(tmdbId, 'en-US').catch(() => null);
      if (enMovie?.overview) movie.overview = enMovie.overview;
    }

    const logoInfo = selectBestLogo(imagesData?.logos, lang, movie.original_language);
    const detail = discovery.movieDetailToGlobal(movie, logoInfo);
    if (ctx.streamingEnabled) {
      playbackOrchestrator.prewarm({ tmdbId, kind: 'movie' });
    }
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
    res.json(detail);
  }));

  router.get('/discovery/tv/:tmdbId', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parseInt(req.params.tmdbId, 10);
    if (isNaN(tmdbId)) return res.status(400).json({ error: 'invalid_tmdb_id' });

    const lang = resolveLang(req.query.lang);
    const tmdbLang = langToTmdb(lang);
    const [tv, imagesData] = await Promise.all([
      svc.tmdb.getTvDetail(tmdbId, tmdbLang),
      svc.tmdb.getImages('tv', tmdbId).catch(() => null),
    ]);
    if (!tv) return notFound(res);

    if (!tv.overview && tmdbLang !== 'en-US') {
      const enTv = await svc.tmdb.getTvDetail(tmdbId, 'en-US').catch(() => null);
      if (enTv?.overview) tv.overview = enTv.overview;
    }

    const logoInfo = selectBestLogo(imagesData?.logos, lang, tv.original_language);
    const detail = discovery.tvDetailToGlobal(tv, logoInfo);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
    res.json(detail);
  }));

  router.get('/discovery/tv/:tmdbId/season/:seasonNumber', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parseInt(req.params.tmdbId, 10);
    const seasonNumber = parseInt(req.params.seasonNumber, 10);
    if (isNaN(tmdbId) || isNaN(seasonNumber)) {
      return res.status(400).json({ error: 'invalid_parameters' });
    }

    const lang = resolveLang(req.query.lang);
    const tmdbLang = langToTmdb(lang);
    const season = await svc.tmdb.getSeasonDetail(tmdbId, seasonNumber, tmdbLang);
    if (!season) return notFound(res);

    if (!season.overview && tmdbLang !== 'en-US') {
      const enSeason = await svc.tmdb.getSeasonDetail(tmdbId, seasonNumber, 'en-US').catch(() => null);
      if (enSeason?.overview) season.overview = enSeason.overview;
    }

    const seasonDetail = discovery.seasonToGlobal(season, tmdbId);
    if (ctx.streamingEnabled && season.episodes?.length) {
      const firstEp = season.episodes[0]?.episode_number ?? 1;
      playbackOrchestrator.prewarm({ tmdbId, kind: 'series', season: seasonNumber, episode: firstEp });
    }
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
    res.json(seasonDetail);
  }));

  // ── TMDB Browse Endpoints ───────────────────────────────────────────────────
  router.get('/discovery/movies/popular', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getPopularMovies(page, tmdbLang));
  }));

  router.get('/discovery/movies/top-rated', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getTopRatedMovies(page, tmdbLang));
  }));

  router.get('/discovery/movies/now-playing', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getNowPlayingMovies(page, tmdbLang));
  }));

  router.get('/discovery/series/popular', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getPopularTv(page, tmdbLang));
  }));

  router.get('/discovery/series/top-rated', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getTopRatedTv(page, tmdbLang));
  }));

  router.get('/discovery/trending/:kind/:timeWindow', apiLimiter, wrap(async (req, res) => {
    if (!svc.tmdb.enabled) return res.status(503).json({ error: 'tmdb_disabled' });
    const kind = req.params.kind as 'movie' | 'tv' | 'all';
    const timeWindow = req.params.timeWindow as 'day' | 'week';
    const tmdbLang = langToTmdb(resolveLang(req.query.lang));
    const page = Math.max(1, Number(req.query.page) || 1);

    const data = kind === 'tv'
      ? await svc.tmdb.getTrendingTv(timeWindow, page, tmdbLang)
      : await svc.tmdb.getTrendingMovies(timeWindow, page, tmdbLang);
    res.json(data);
  }));

  // Universal Search
  router.get('/search', apiLimiter, wrap(async (req, res) => {
    const query = (req.query.q as string)?.trim();
    const lang = resolveLang(req.query.lang);
    const tmdbLang = langToTmdb(lang);
    const page = Math.max(1, Number(req.query.page) || 1);

    if (!query || query.length < 2) {
      return res.json({ query: query || '', local: [], global: [], totalResults: 0 });
    }

    const q = query.toLowerCase();
    const localResults = [...store.titles.values()]
      .filter((t) => present.titleName(t, lang).toLowerCase().includes(q))
      .slice(0, 10)
      .map((t) => {
        const summary = present.summary(t, lang);
        return {
          id: summary.id,
          tmdbId: t.meta?.tmdbId || 0,
          kind: summary.kind,
          title: summary.title,
          originalTitle: summary.title,
          overview: summary.overview,
          posterUrl: summary.posterUrl,
          backdropUrl: summary.backdropUrl,
          releaseDate: null,
          rating: summary.rating,
          year: summary.year,
          availability: 'local' as const,
          localId: summary.id,
        };
      });

    let globalResults: any[] = [];
    if (svc.tmdb.enabled) {
      const tmdbResults = await svc.tmdb.searchMulti(query, page, tmdbLang);
      if (tmdbResults?.results) {
        globalResults = tmdbResults.results
          .filter((hit: any) => hit.media_type === 'movie' || hit.media_type === 'tv')
          .slice(0, 20)
          .map((hit: any) => discovery.searchHitToCard(hit));
      }
    }

    const localTmdbIds = new Set(localResults.map((r) => r.tmdbId).filter((id) => id > 0));
    const dedupedGlobal = globalResults.filter((r: any) => !localTmdbIds.has(r.tmdbId));

    res.json({
      query,
      local: localResults,
      global: dedupedGlobal,
      totalResults: localResults.length + dedupedGlobal.length,
    });
  }));

  // ── TMDB Global Discovery Passthroughs ──────────────────────────────────────
  router.get('/tmdb/trending/movies/:timeWindow', apiLimiter, wrap(async (req, res) => {
    const { timeWindow } = req.params as { timeWindow: 'day' | 'week' };
    const page = Math.max(1, Number(req.query.page) || 1);
    if (timeWindow !== 'day' && timeWindow !== 'week') return res.status(400).json({ error: 'invalid_time_window' });
    res.json(await svc.tmdb.getTrendingMovies(timeWindow, page));
  }));

  router.get('/tmdb/trending/tv/:timeWindow', apiLimiter, wrap(async (req, res) => {
    const { timeWindow } = req.params as { timeWindow: 'day' | 'week' };
    const page = Math.max(1, Number(req.query.page) || 1);
    if (timeWindow !== 'day' && timeWindow !== 'week') return res.status(400).json({ error: 'invalid_time_window' });
    res.json(await svc.tmdb.getTrendingTv(timeWindow, page));
  }));

  router.get('/tmdb/popular/movies', apiLimiter, wrap(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getPopularMovies(page));
  }));

  router.get('/tmdb/popular/tv', apiLimiter, wrap(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    res.json(await svc.tmdb.getPopularTv(page));
  }));

  router.get('/tmdb/movie/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    res.json(await svc.tmdb.getMovie(id));
  }));

  router.get('/tmdb/tv/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    res.json(await svc.tmdb.getTv(id));
  }));

  router.get('/tmdb/logo/:kind(movie|tv)/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const kind = req.params.kind as 'movie' | 'tv';
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    const lang = resolveLang(req.query.lang);
    try {
      const imagesData = await svc.tmdb.getImages(kind, id);
      const logo = selectBestLogo(imagesData?.logos, lang);
      if (logo) {
        return res.json({
          logoUrl: tmdbArtworkUrl('logo', logo.filePath),
          logoRatio: logo.aspectRatio,
        });
      }
      return res.json({ logoUrl: null, logoRatio: null });
    } catch {
      return res.json({ logoUrl: null, logoRatio: null });
    }
  }));

  router.get('/tmdb/search/movie', apiLimiter, wrap(async (req, res) => {
    const query = req.query.query as string;
    if (!query || query.trim().length < 2) {
      return res.json({ results: [], total_results: 0, page: 1, total_pages: 0 });
    }
    const results = await svc.tmdb.search('movie', query);
    res.json({ results, total_results: results.length, page: 1, total_pages: 1 });
  }));

  router.get('/tmdb/search/tv', apiLimiter, wrap(async (req, res) => {
    const query = req.query.query as string;
    if (!query || query.trim().length < 2) {
      return res.json({ results: [], total_results: 0, page: 1, total_pages: 0 });
    }
    const results = await svc.tmdb.search('tv', query);
    res.json({ results, total_results: results.length, page: 1, total_pages: 1 });
  }));

  router.get('/tmdb/videos/:kind(movie|tv)/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const kind = req.params.kind as 'movie' | 'tv';
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    const data = await svc.tmdb.getVideos(kind, id);
    const videos = (data?.results || [])
      .filter((v: any) => v.site === 'YouTube')
      .sort((a: any, b: any) => {
        const typeScore = (t: string) => (t === 'Trailer' ? 3 : t === 'Teaser' ? 2 : 1);
        const diff = typeScore(b.type) - typeScore(a.type);
        if (diff !== 0) return diff;
        return (b.official ? 1 : 0) - (a.official ? 1 : 0);
      });
    res.json({ results: videos });
  }));

  router.get('/trailer/stream/:key', apiLimiter, wrap(async (req, res) => {
    const key = req.params.key;
    if (!key || !/^[\w-]{6,15}$/.test(key)) {
      return res.status(400).json({ error: 'invalid_key' });
    }
    const streamUrl = await trailerSniffer.sniffTrailer(key);
    if (!streamUrl) {
      console.warn(`[Trailer] Unavailable for key: ${key}`);
      return res.json({ ok: false, streamUrl: null, error: 'trailer_stream_unavailable' });
    }
    res.json({ ok: true, streamUrl });
  }));

  // New Episode Alerts for followed/saved series (TMDB cached, 6h summary TTL)
  const episodeAlertsCache = new Map<string, {
    at: number;
    items: Array<{
      id: string;
      tmdbId: number;
      title: string;
      season: number;
      episode: number;
      episodeName: string | null;
      airDate: string;
      posterUrl: string | null;
      watchId: string;
    }>;
  }>();

  router.get('/notifications/episodes', apiLimiter, withUser(async (req, res, uid) => {
    if (!svc.tmdb.enabled) return res.json({ notifications: [] });
    const lang = resolveLang(req.query.lang);
    const tmdbLang = langToTmdb(lang);
    const cacheKey = `${uid}:${tmdbLang}`;
    const cached = episodeAlertsCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 6 * 3600_000) {
      return res.json({ notifications: cached.items });
    }

    const profile = profileForRequest(req);
    const watchedByTmdb = new Map<number, { season: number; episode: number; at: number }>();
    const allProgress = deps.progress.get(uid);
    for (const p of Object.values(allProgress)) {
      if (!p?.tmdbId || p.kind !== 'tv' || !p.season || !p.episode) continue;
      const cur = watchedByTmdb.get(p.tmdbId);
      if (!cur || p.season > cur.season || (p.season === cur.season && p.episode > cur.episode)) {
        watchedByTmdb.set(p.tmdbId, { season: p.season, episode: p.episode, at: p.at || 0 });
      }
    }

    const savedShowIds = new Set<number>();
    const savedAtByTmdb = new Map<number, number>();
    const collectSaved = (items?: Array<{ kind?: string; tmdbId?: number | null; addedAt?: number }>) => {
      for (const it of items ?? []) {
        if (it?.kind === 'series' && it.tmdbId && it.tmdbId > 0) {
          savedShowIds.add(it.tmdbId);
          savedAtByTmdb.set(it.tmdbId, Math.max(savedAtByTmdb.get(it.tmdbId) ?? 0, it.addedAt ?? 0));
        }
      }
    };
    if (profile) {
      collectSaved(profile.watchLater);
      for (const l of profile.customLists ?? []) collectSaved(l.items);
    }

    const candidateIds = Array.from(new Set<number>([...watchedByTmdb.keys(), ...savedShowIds])).slice(0, 15);
    const fourteenDaysAgo = Date.now() - 14 * 86_400_000;
    const items: Array<{
      id: string;
      tmdbId: number;
      title: string;
      season: number;
      episode: number;
      episodeName: string | null;
      airDate: string;
      posterUrl: string | null;
      watchId: string;
    }> = [];

    await mapLimit(candidateIds, 4, async (tmdbId) => {
      try {
        const tv = await svc.tmdb.tv(tmdbId, tmdbLang);
        const lastEp = tv?.last_episode_to_air;
        if (!tv || !lastEp || !lastEp.season_number || !lastEp.episode_number || !lastEp.air_date) return;
        const airMs = Date.parse(lastEp.air_date);
        if (!Number.isFinite(airMs) || airMs > Date.now() + 86_400_000) return;

        const watched = watchedByTmdb.get(tmdbId);
        const isNewerThanWatched = !!watched && (
          lastEp.season_number > watched.season ||
          (lastEp.season_number === watched.season && lastEp.episode_number > watched.episode)
        );
        const isRecentSaved = savedShowIds.has(tmdbId) && airMs >= fourteenDaysAgo;
        if (!isNewerThanWatched && !isRecentSaved) return;

        items.push({
          id: `tv-${tmdbId}-s${lastEp.season_number}e${lastEp.episode_number}`,
          tmdbId,
          title: tv.name,
          season: lastEp.season_number,
          episode: lastEp.episode_number,
          episodeName: lastEp.name || null,
          airDate: lastEp.air_date,
          posterUrl: tv.poster_path ? tmdbArtworkUrl('card', tv.poster_path) : null,
          watchId: `streaming-tv-${tmdbId}-${lastEp.season_number}-${lastEp.episode_number}`,
        });
      } catch {
        /* ignore single-show lookup failures */
      }
    });

    items.sort((a, b) => b.airDate.localeCompare(a.airDate));
    if (episodeAlertsCache.size > 500) episodeAlertsCache.clear();
    episodeAlertsCache.set(cacheKey, { at: Date.now(), items });
    res.json({ notifications: items });
  }));

  router.get('/tmdb/recommendations/:kind(movie|tv)/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const kind = req.params.kind as 'movie' | 'tv';
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    const data = await svc.tmdb.getRecommendations(kind, id);
    res.json(data || { results: [], page: 1, total_pages: 0, total_results: 0 });
  }));

  router.get('/tmdb/similar/:kind(movie|tv)/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const kind = req.params.kind as 'movie' | 'tv';
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    const data = await svc.tmdb.getSimilar(kind, id);
    res.json(data || { results: [], page: 1, total_pages: 0, total_results: 0 });
  }));

  router.get('/tmdb/credits/:kind(movie|tv)/:id', apiLimiter, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const kind = req.params.kind as 'movie' | 'tv';
    if (isNaN(id)) return res.status(400).json({ error: 'invalid_id' });
    const data = await svc.tmdb.getCredits(kind, id);
    res.json(data || { id, cast: [], crew: [] });
  }));
}
