/**
 * HiAnime Provider Adapter
 * Dedicated anime provider offering direct HLS streams, native subtitles,
 * and high quality 1080p playback for Japanese animation.
 */

import type { ProviderAdapter, ProviderMediaRequest, ProviderResult, ProviderSource } from '../types';
import { hianimeResolver } from '../hianime-resolver';
import { getSharedTmdb } from '../../core/net/tmdb-hub';
import type { TmdbMovie, TmdbTvDetail } from '../../metadata/tmdb';

export class HiAnimeAdapter implements ProviderAdapter {
  readonly id = 'hianime';
  readonly name = 'HiAnime (Direct HLS)';
  readonly isSupported = true;
  readonly supportedTypes = ['movie', 'series'] as const;
  readonly basePriority = 250; // Top priority for anime

  private async fetchAnimeMetaFromTmdb(tmdbId: number, kind: 'movie' | 'series'): Promise<{
    title: string;
    altTitles: string[];
    isAnime: boolean;
  } | null> {
    const tmdb = getSharedTmdb();
    if (!tmdb.enabled) return null;

    try {
      const data = kind === 'movie'
        ? await tmdb.getMovieDetail(tmdbId, 'en-US')
        : await tmdb.getTvDetail(tmdbId, 'en-US');
      if (!data) return null;

      const lang = (data.original_language || '').toLowerCase();
      const genres = Array.isArray(data.genres) ? data.genres.map((g) => g.id) : [];
      const countries = Array.isArray(data.origin_country) ? data.origin_country.map((c) => c.toUpperCase()) : [];
      const isAnime = lang === 'ja' || (genres.includes(16) && (countries.includes('JP') || lang === 'ja' || lang === 'zh' || lang === 'ko'));

      const enTitle = ((kind === 'movie' ? (data as TmdbMovie).title : (data as TmdbTvDetail).name) || '').trim();
      const origTitle = ((kind === 'movie' ? (data as TmdbMovie).original_title : (data as TmdbTvDetail).original_name) || '').trim();
      const primary = enTitle || origTitle;
      const altTitles = Array.from(new Set([enTitle, origTitle].filter(Boolean)));

      return primary ? { title: primary, altTitles, isAnime } : null;
    } catch {
      return null;
    }
  }

  async resolve(req: ProviderMediaRequest): Promise<ProviderResult> {
    const diagnostics: string[] = [];

    try {
      const meta = await this.fetchAnimeMetaFromTmdb(req.tmdbId, req.kind);
      if (!meta || !meta.title) {
        diagnostics.push('Could not determine title from TMDB for HiAnime search');
        return {
          providerId: this.id,
          providerName: this.name,
          isSupported: this.isSupported,
          sources: [],
          diagnostics,
        };
      }

      if (!meta.isAnime) {
        diagnostics.push(`Skipped non-anime title "${meta.title}"`);
        return {
          providerId: this.id,
          providerName: this.name,
          isSupported: this.isSupported,
          sources: [],
          diagnostics,
        };
      }

      console.log(`[HiAnimeAdapter] Resolving anime stream for "${meta.title}" (TMDB: ${req.tmdbId}, S${req.season || 1}E${req.episode || 1})`);

      const hiStream = await hianimeResolver.resolve({
        title: meta.title,
        altTitles: meta.altTitles,
        tmdbId: req.tmdbId,
        kind: req.kind,
        season: req.season,
        episode: req.episode,
      });

      if (!hiStream || !hiStream.masterUrl) {
        diagnostics.push('HiAnime did not return a valid master HLS URL');
        return {
          providerId: this.id,
          providerName: this.name,
          isSupported: this.isSupported,
          sources: [],
          diagnostics,
        };
      }

      const source: ProviderSource = {
        id: hiStream.streamId,
        url: hiStream.masterUrl,
        type: 'hls',
        quality: hiStream.resolution || '1080p',
        providerId: this.id,
        providerName: this.name,
        isEmbed: false,
        priority: this.basePriority,
        subtitles: hiStream.subtitles,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Referer': hiStream.referer,
          'Origin': hiStream.referer.replace(/\/+$/, ''),
        },
      };

      diagnostics.push(`Resolved direct anime HLS stream: ${hiStream.streamId}`);

      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [source],
        diagnostics,
      };
    } catch (err: any) {
      const msg = err?.message || 'Unknown error';
      diagnostics.push(`HiAnime resolve failed: ${msg}`);
      console.log(`[HiAnimeAdapter] Resolve fallback: ${msg}`);
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics,
      };
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const res = await fetch('https://hianime.at', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
