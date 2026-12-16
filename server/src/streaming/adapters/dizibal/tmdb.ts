/**
 * TMDB API Integration for Dizibal Provider (backed by shared TmdbClient cache)
 */

import { getSharedTmdb } from '../../../core/net/tmdb-hub';
import type { TmdbMovie, TmdbTvDetail } from '../../../metadata/tmdb';

export interface TmdbInfo {
  title: string;
  originalTitle: string;
  turkishTitle: string;
  originalLanguage: string;
  year: string;
  posterPath: string | null;
}

/**
 * Get TMDB info including Turkish title (parallel via shared L1/L2 TmdbClient cache)
 */
export async function getTmdbInfo(
  tmdbId: number,
  mediaType: 'movie' | 'tv'
): Promise<TmdbInfo> {
  const fallback: TmdbInfo = {
    title: '',
    originalTitle: '',
    turkishTitle: '',
    originalLanguage: '',
    year: '',
    posterPath: null,
  };

  const tmdb = getSharedTmdb();
  if (!tmdb.enabled) {
    return fallback;
  }

  try {
    const [data, dataTr] = await Promise.all([
      mediaType === 'movie'
        ? tmdb.getMovieDetail(tmdbId, 'en-US')
        : tmdb.getTvDetail(tmdbId, 'en-US'),
      (mediaType === 'movie'
        ? tmdb.getMovieDetail(tmdbId, 'tr-TR')
        : tmdb.getTvDetail(tmdbId, 'tr-TR')
      ).catch(() => null),
    ]);

    if (!data) return fallback;

    const movieData = mediaType === 'movie' ? (data as TmdbMovie) : null;
    const tvData = mediaType === 'tv' ? (data as TmdbTvDetail) : null;
    const title = (movieData ? movieData.title : tvData?.name) || '';
    const originalTitle = (movieData ? movieData.original_title : tvData?.original_name) || '';
    const turkishTitle = dataTr
      ? ((mediaType === 'movie' ? (dataTr as TmdbMovie).title : (dataTr as TmdbTvDetail).name) || '')
      : '';
    const originalLanguage = data.original_language || 'en';
    const releaseDate = (movieData ? movieData.release_date : tvData?.first_air_date) || '';
    const year = releaseDate ? releaseDate.split('-')[0] : '';
    const posterPath = data.poster_path || null;

    return {
      title,
      originalTitle,
      turkishTitle,
      originalLanguage,
      year,
      posterPath,
    };
  } catch (error: any) {
    console.warn('[Dizibal] TMDB fetch error:', error?.message || error);
    return fallback;
  }
}
