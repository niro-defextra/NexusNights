import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import type { LibraryService } from '../../library/service';
import type { GlobalHomeResponse, GlobalHomeSection } from '../../http/api-types';
import { tmdbArtworkUrl } from '../../http/images';
import { Presenter, langToTmdb } from '../../http/present';
import { selectBestLogo } from '../../metadata/tmdb';
import { DiscoveryPresenter } from '../../tmdb/discovery-presenter';

const gzipAsync = promisify(zlib.gzip);
const brotliAsync = promisify(zlib.brotliCompress);

interface CachedHomePayload {
  response: GlobalHomeResponse;
  jsonBytes: Buffer;
  gzipBytes: Buffer;
  brBytes: Buffer;
  etag: string;
  expiresAt: number;
}

const HOME_CACHE_TTL_MS = 120_000;

export class DiscoveryService {
  private cache = new Map<string, CachedHomePayload>();
  private inflight = new Map<string, Promise<CachedHomePayload>>();
  private present: Presenter;
  private discovery: DiscoveryPresenter;

  constructor(private svc: LibraryService) {
    this.present = new Presenter(svc);
    this.discovery = new DiscoveryPresenter(svc.store);
  }

  clearCache(): void {
    this.cache.clear();
  }

  async getHome(lang: string): Promise<CachedHomePayload> {
    const key = `${lang}:${this.svc.store.scannedAt || '0'}:${this.svc.store.titles.size}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() < hit.expiresAt) {
      return hit;
    }

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const task = this.buildHome(lang)
      .then(async (response) => {
        const jsonBytes = Buffer.from(JSON.stringify(response), 'utf8');
        const [gzipBytes, brBytes] = await Promise.all([
          gzipAsync(jsonBytes, { level: 6 }),
          brotliAsync(jsonBytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }),
        ]);
        const etag = `W/"${createHash('sha1').update(jsonBytes).digest('hex').slice(0, 16)}"`;
        const entry: CachedHomePayload = {
          response,
          jsonBytes,
          gzipBytes,
          brBytes,
          etag,
          expiresAt: Date.now() + HOME_CACHE_TTL_MS,
        };
        // Keep bounded per-language cache
        if (this.cache.size >= 8) this.cache.clear();
        this.cache.set(key, entry);
        return entry;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, task);
    return task;
  }

  private async buildHome(lang: string): Promise<GlobalHomeResponse> {
    const tmdbLang = langToTmdb(lang);
    const { svc, present, discovery } = this;
    const { store } = svc;

    if (!svc.tmdb.enabled) {
      const localHome = present.home(lang);
      const hero = localHome.hero
        ? {
            id: localHome.hero.id,
            tmdbId: 0,
            kind: localHome.hero.kind,
            title: localHome.hero.title,
            originalTitle: localHome.hero.title,
            overview: localHome.hero.overview,
            posterUrl: localHome.hero.posterUrl,
            backdropUrl: localHome.hero.backdropUrl,
            releaseDate: null,
            rating: localHome.hero.rating,
            year: localHome.hero.year,
            availability: 'local' as const,
            localId: localHome.hero.id,
          }
        : null;
      const rowTitle = (key: string): string => {
        if (key === 'episodes') return lang === 'ar' ? 'حلقات جديدة' : 'New Episodes';
        if (key === 'recently-added') return lang === 'ar' ? 'أُضيف حديثًا' : 'Recently Added';
        if (key === 'continue-watching') return lang === 'ar' ? 'متابعة المشاهدة' : 'Continue Watching';
        return key;
      };
      const sections: GlobalHomeSection[] = localHome.rows.map((r) => ({
        key: r.key,
        title: rowTitle(r.key),
        items: r.items.map((item) => ({
          id: item.id,
          tmdbId: 'tmdbId' in item ? (item.tmdbId ?? 0) : 0,
          kind: item.kind,
          title: 'titleName' in item ? item.titleName : item.title,
          originalTitle: 'titleName' in item ? item.titleName : item.title,
          overview: item.overview,
          posterUrl: 'posterUrl' in item ? item.posterUrl : item.stillUrl,
          backdropUrl: 'backdropUrl' in item ? item.backdropUrl : item.stillUrl,
          releaseDate: 'airDate' in item ? item.airDate : null,
          rating: 'rating' in item ? item.rating : null,
          year: 'year' in item ? item.year : null,
          availability: 'local' as const,
          localId: item.id,
        })),
      }));
      return { hero, sections };
    }

    const [
      trendingMoviesDay,
      trendingTvDay,
      trendingMoviesWeek,
      popularMovies,
      popularTv,
      topRatedMovies,
      topRatedTv,
      nowPlaying,
      upcoming,
      onTheAir,
      airingToday,
    ] = await Promise.all([
      svc.tmdb.getTrendingMovies('day', 1, tmdbLang).catch(() => null),
      svc.tmdb.getTrendingTv('day', 1, tmdbLang).catch(() => null),
      svc.tmdb.getTrendingMovies('week', 1, tmdbLang).catch(() => null),
      svc.tmdb.getPopularMovies(1, tmdbLang).catch(() => null),
      svc.tmdb.getPopularTv(1, tmdbLang).catch(() => null),
      svc.tmdb.getTopRatedMovies(1, tmdbLang).catch(() => null),
      svc.tmdb.getTopRatedTv(1, tmdbLang).catch(() => null),
      svc.tmdb.getNowPlayingMovies(1, tmdbLang).catch(() => null),
      svc.tmdb.getUpcomingMovies(1, tmdbLang).catch(() => null),
      svc.tmdb.getOnTheAirTv(1, tmdbLang).catch(() => null),
      svc.tmdb.getAiringTodayTv(1, tmdbLang).catch(() => null),
    ]);

    let hero = null;
    if (trendingMoviesDay?.results?.length) {
      const topHit = (trendingMoviesDay.results.find((r) => Boolean((r as any).backdrop_path)) ??
        trendingMoviesDay.results[0]) as any;
      let logoInfo: { filePath: string; aspectRatio: number } | null = null;
      try {
        const imagesData = await svc.tmdb.getImages('movie', topHit.id);
        logoInfo = selectBestLogo(imagesData?.logos, lang, topHit.original_language);
      } catch {
        /* fallback without logo */
      }
      hero = {
        ...discovery.searchHitToCard(topHit, 'movie', logoInfo),
        backdropUrl: tmdbArtworkUrl('hero', topHit.backdrop_path) ?? tmdbArtworkUrl('poster', topHit.poster_path),
      };
    } else {
      const localHome = present.home(lang);
      if (localHome.hero) {
        hero = {
          id: localHome.hero.id,
          tmdbId: 0,
          kind: localHome.hero.kind,
          title: localHome.hero.title,
          originalTitle: localHome.hero.title,
          overview: localHome.hero.overview,
          posterUrl: localHome.hero.posterUrl,
          backdropUrl: localHome.hero.backdropUrl,
          releaseDate: null,
          rating: localHome.hero.rating,
          year: localHome.hero.year,
          availability: 'local' as const,
          localId: localHome.hero.id,
        };
      }
    }

    const sections: GlobalHomeSection[] = [];
    const pushSection = (
      data: { results?: any[] } | null,
      key: string,
      title: string,
      kind: 'movie' | 'series',
    ) => {
      if (data?.results?.length) {
        sections.push({
          key,
          title,
          items: data.results.slice(0, 20).map((hit) => discovery.searchHitToCard(hit, kind)),
        });
      }
    };

    pushSection(trendingMoviesDay, 'trending-movies-today', lang === 'ar' ? 'الأفلام الرائجة اليوم' : 'Trending Movies Today', 'movie');
    pushSection(trendingTvDay, 'trending-tv-today', lang === 'ar' ? 'المسلسلات الرائجة اليوم' : 'Trending TV Shows Today', 'series');
    pushSection(trendingMoviesWeek, 'trending-week', lang === 'ar' ? 'الأكثر رواجًا هذا الأسبوع' : 'Trending This Week', 'movie');
    pushSection(nowPlaying, 'now-playing', lang === 'ar' ? 'يُعرض الآن' : 'Now Playing', 'movie');
    pushSection(airingToday, 'airing-today', lang === 'ar' ? 'يُبث اليوم' : 'Airing Today', 'series');
    pushSection(popularMovies, 'popular-movies', lang === 'ar' ? 'الأفلام الشائعة' : 'Popular Movies', 'movie');
    pushSection(popularTv, 'popular-tv', lang === 'ar' ? 'المسلسلات الشائعة' : 'Popular TV Shows', 'series');
    pushSection(topRatedMovies, 'top-rated-movies', lang === 'ar' ? 'الأفلام الأعلى تقييمًا' : 'Top Rated Movies', 'movie');
    pushSection(topRatedTv, 'top-rated-tv', lang === 'ar' ? 'المسلسلات الأعلى تقييمًا' : 'Top Rated TV Shows', 'series');
    pushSection(upcoming, 'upcoming', lang === 'ar' ? 'قريبًا' : 'Upcoming Releases', 'movie');
    pushSection(onTheAir, 'on-the-air', lang === 'ar' ? 'على الهواء' : 'On The Air', 'series');

    const localTitles = [...store.titles.values()]
      .sort((a, b) => b.addedAt - a.addedAt)
      .slice(0, 20)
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

    if (localTitles.length > 0) {
      sections.push({
        key: 'local-library',
        title: lang === 'ar' ? 'مكتبتك المحلية' : 'Your Local Library',
        items: localTitles,
      });
    }

    return { hero, sections };
  }
}
