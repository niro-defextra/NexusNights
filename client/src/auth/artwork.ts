import { api } from '../api';
import type { GlobalTitleCard, TitleSummary } from '../api-types';

export interface LandingArtwork {
  /** Wide stills for the landing backdrop, best first. */
  backdrops: string[];
  /** Real posters from the library, used as a quiet footer strip. */
  posters: Array<{ url: string; title: string; id: string | null; kind: 'movie' | 'series'; tmdbId: number | null }>;
}

const cache = new Map<string, Promise<LandingArtwork>>();

function normaliseLocal(t: TitleSummary) {
  return {
    url: t.backdropUrl || t.posterUrl,
    poster: t.posterUrl,
    title: t.title,
    id: t.id,
  };
}

function normaliseGlobal(t: GlobalTitleCard) {
  return {
    url: t.backdropUrl || t.posterUrl,
    poster: t.posterUrl,
    title: t.title,
    id: t.localId ?? null,
    kind: t.kind,
    tmdbId: t.tmdbId,
  };
}

function dedupe<T>(items: T[], key: (item: T) => string | null): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

/**
 * Load real title art once per language and share it between the landing and
 * profile screens. Discovery is optional: the local library alone is enough.
 */
export function loadLandingArtwork(lang: string): Promise<LandingArtwork> {
  const key = lang === 'ar' ? 'ar' : 'en';
  const existing = cache.get(key);
  if (existing) return existing;

  const promise = (async (): Promise<LandingArtwork> => {
    const [local, global] = await Promise.allSettled([
      api.home(lang),
      api.discoveryHome(lang),
    ]);

    const localTitles: TitleSummary[] = [];
    if (local.status === 'fulfilled') {
      if (local.value.hero) localTitles.push(local.value.hero);
      for (const row of local.value.rows) {
        for (const item of row.items) {
          if ('seasonCount' in item) localTitles.push(item as TitleSummary);
        }
      }
    }

    const globalTitles: GlobalTitleCard[] = [];
    if (global.status === 'fulfilled') {
      if (global.value.hero) globalTitles.push(global.value.hero);
      for (const section of global.value.sections) {
        for (const item of section.items) globalTitles.push(item);
      }
    }

    const localWide = localTitles
      .map(normaliseLocal)
      .filter((x) => !!x.url)
      .map((x) => ({ url: x.url as string, poster: x.poster, title: x.title, id: x.id, kind: 'movie' as const, tmdbId: null }));
    const globalWide = globalTitles.map(normaliseGlobal).filter((x) => !!x.url);
    const globalPosters = globalTitles
      .map(normaliseGlobal)
      .filter((x) => !!x.poster)
      .map((x) => ({ ...x, url: x.poster as string }));

    const itemKey = (x: { kind?: string; tmdbId?: number | null; id?: string | null; url: string | null }) =>
      x.tmdbId ? `${x.kind ?? 'm'}-${x.tmdbId}` : x.id || x.url;

    const wide = dedupe([...localWide, ...globalWide, ...globalPosters], itemKey).slice(0, 8);
    const posters = dedupe(
      [...localTitles.map((t) => ({ url: t.posterUrl, title: t.title, id: t.id, kind: t.kind, tmdbId: t.tmdbId ?? null })), ...globalPosters],
      itemKey,
    )
      .filter((x) => !!x.url)
      .slice(0, 7)
      .map((x) => ({ ...x, url: x.url as string }));

    return {
      backdrops: wide.map((x) => x.url as string),
      posters,
    };
  })().catch(() => ({ backdrops: [], posters: [] }));

  cache.set(key, promise);
  return promise;
}
