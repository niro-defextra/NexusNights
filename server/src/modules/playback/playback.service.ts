import type { LibraryService } from '../../library/service';
import type { PlaybackConfigPublic, PlaybackSourcePublic } from '../../http/api-types';
import type { PlaybackConfig, PlaybackSource, ProviderMediaRequest, ProviderSource } from '../../streaming/types';
import { playbackOrchestrator } from '../../streaming/playback-orchestrator';
import { providerRegistry } from '../../streaming/provider-registry';
import { registerProviderStream } from '../../streaming/provider-stream-proxy';
import { streamResolver } from '../../streaming/stream-resolver';
import { hianimeResolver } from '../../streaming/hianime-resolver';
import { aniSkipService } from '../../streaming/aniskip-service';
import { skipSegmentsService, mergeSkipSegments } from '../../streaming/skip-segments-service';
import { analyticsTracker } from '../../analytics/tracker';
import { Presenter } from '../../http/present';
import { withDeadline } from '../../core/http/route-helpers';

function registerAndRewriteProviderSource(src: PlaybackSource, media?: ProviderMediaRequest): void {
  if ((src.type !== 'hls' && src.type !== 'mp4') || !src.headers || !src.id) return;

  const originalUrl = src.url;
  const providerSource: ProviderSource = {
    id: src.id,
    url: src.url,
    type: src.type,
    quality: src.quality,
    providerId: src.providerId || src.id.split('-')[0],
    providerName: src.provider,
    isEmbed: src.isEmbed,
    priority: 0,
    headers: src.headers,
    subtitles: src.subtitles,
  };

  registerProviderStream(
    providerSource,
    media
      ? {
          providerId: providerSource.providerId,
          request: media,
          quality: src.quality,
          format: src.headers['X-Stream-Format'] || src.headers['x-stream-format'],
        }
      : undefined,
  );
  src.url =
    src.type === 'hls'
      ? `/api/provider-stream-proxy/master/${src.id}.m3u8`
      : `/api/provider-stream-proxy/direct/${src.id}`;

  console.log(`[PrepareProviderSources] Registered ${src.provider} (${src.type}): ${originalUrl.substring(0, 80)}... -> ${src.url}`);
}

export function prepareProviderSources(config: PlaybackConfig, media?: ProviderMediaRequest): void {
  if (config.source) {
    registerAndRewriteProviderSource(config.source, media);
    if (config.source.subtitles) {
      config.subtitles = [...config.subtitles, ...config.source.subtitles];
    }
  }
  for (const alt of config.alternatives) {
    registerAndRewriteProviderSource(alt, media);
  }
}

export function proxiedSniffedSubtitles(stream: { id: string; subtitles?: Array<{ language: string; label: string }> }) {
  return (stream.subtitles || []).map((s, idx) => ({
    language: s.language,
    label: `${s.label} • Synced`,
    url: `/api/stream-proxy/subtitle/${stream.id}/${idx}.vtt`,
  }));
}

export function convertToNativeSources(sources: PlaybackSourcePublic[]): PlaybackSourcePublic[] {
  return sources.map((s) => {
    if (s.type === 'embed') {
      const origUrl = s.embedUrl || s.url;
      const slug = encodeURIComponent((s.provider || 'provider').toLowerCase().replace(/\s+/g, '-'));
      return {
        ...s,
        url: `/api/streaming/resolve-native?p=${slug}`,
        type: 'hls' as const,
        embedUrl: origUrl,
        provider: `${s.provider} (Native Sniffer)`,
      };
    }
    return s;
  });
}

export interface PlaybackResolutionInput {
  kind: 'movie' | 'series';
  tmdbId: number;
  season?: number;
  episode?: number;
  lang: string;
  clientIP: string;
  preferredProviders?: string[];
  streamingEnabled: boolean;
}

export type PlaybackResolutionResult =
  | { status: 200; body: Record<string, unknown> }
  | { status: 503; body: { error: 'streaming_unavailable' } };

/**
 * Unified playback resolution service for both Movies and TV Episodes.
 * Runs local O(1) lookup, provider orchestration, TMDB metadata, and skip segments in parallel from t=0.
 */
export class PlaybackService {
  private present: Presenter;

  constructor(private svc: LibraryService) {
    this.present = new Presenter(svc);
  }

  async resolvePlayback(input: PlaybackResolutionInput): Promise<PlaybackResolutionResult> {
    const { kind, tmdbId, lang, clientIP, preferredProviders, streamingEnabled } = input;
    const season = kind === 'series' ? (input.season ?? 1) : undefined;
    const episode = kind === 'series' ? (input.episode ?? 1) : undefined;
    const { store } = this.svc;

    const localTitle = store.findByTmdb(kind, tmdbId);
    const localMedia =
      kind === 'movie'
        ? (localTitle ? store.itemsOf(localTitle.id)[0] : undefined)
        : (localTitle && season !== undefined && episode !== undefined
            ? store.findEpisode(localTitle.id, season, episode)
            : undefined);
    const localMediaId = localMedia?.id || null;

    if (!streamingEnabled) {
      if (localMediaId && localTitle && localMedia) {
        const titleSummary = this.present.summary(localTitle, lang);
        const epSummary = kind === 'series' ? this.present.episode(localMedia, lang) : null;
        return {
          status: 200,
          body: {
            playback: {
              source: null,
              alternatives: [],
              subtitles: [],
              canAutoSwitch: false,
              hasLocal: true,
              localMediaId,
              diagnosticsCount: 0,
            },
            title: epSummary ? epSummary.title : titleSummary.title,
            overview: epSummary ? epSummary.overview : titleSummary.overview,
            posterUrl: titleSummary.posterUrl,
            backdropUrl: epSummary ? epSummary.stillUrl : titleSummary.backdropUrl,
            releaseYear: titleSummary.year,
          },
        };
      }
      return { status: 503, body: { error: 'streaming_unavailable' } };
    }

    // Launch orchestration, TMDB metadata, and community skip markers concurrently from t=0
    const orchestratePromise =
      kind === 'movie'
        ? playbackOrchestrator.resolveMovie(tmdbId, undefined, localTitle?.id, preferredProviders)
        : playbackOrchestrator.resolveTV(tmdbId, season!, episode!, undefined, localTitle?.id, preferredProviders);

    const tmdbMetaPromise =
      !localMedia && this.svc.tmdb.enabled
        ? (kind === 'movie' ? this.svc.tmdb.getMovie(tmdbId) : this.svc.tmdb.getTv(tmdbId)).catch(() => null)
        : Promise.resolve(null);

    const introDbSegmentsPromise = skipSegmentsService.getIntroDbSegments({
      tmdbId,
      kind,
      season,
      episode,
    });

    const [config, tmdbData] = await Promise.all([orchestratePromise, tmdbMetaPromise]);

    analyticsTracker.trackRequest(clientIP, true);

    prepareProviderSources(config, { tmdbId, kind, season, episode });

    const playbackConfig: PlaybackConfigPublic = {
      source: config.source,
      alternatives: config.alternatives,
      subtitles: config.subtitles,
      canAutoSwitch: config.canAutoSwitch,
      hasLocal: !!localMediaId,
      localMediaId,
      diagnosticsCount: config.diagnostics.length,
    };

    let title = '';
    let overview = '';
    let posterUrl: string | null = null;
    let backdropUrl: string | null = null;
    let releaseYear: number | null = null;

    if (localMedia && localTitle) {
      const titleSummary = this.present.summary(localTitle, lang);
      if (kind === 'series') {
        const epSummary = this.present.episode(localMedia, lang);
        title = epSummary.title;
        overview = epSummary.overview;
        posterUrl = titleSummary.posterUrl;
        backdropUrl = epSummary.stillUrl;
        releaseYear = titleSummary.year;
      } else {
        title = titleSummary.title;
        overview = titleSummary.overview;
        posterUrl = titleSummary.posterUrl;
        backdropUrl = titleSummary.backdropUrl;
        releaseYear = titleSummary.year;
      }
    } else if (tmdbData) {
      if (kind === 'movie') {
        const m = tmdbData as any;
        title = m.title || '';
        overview = m.overview || '';
        releaseYear = m.release_date ? new Date(m.release_date).getFullYear() : null;
      } else {
        const tv = tmdbData as any;
        title = `${tv.name || ''} S${season}E${episode}`.trim();
        releaseYear = tv.first_air_date ? new Date(tv.first_air_date).getFullYear() : null;
      }
    } else if (kind === 'series') {
      title = `S${season}E${episode}`;
    }

    const originCountries = [
      ...(Array.isArray((tmdbData as any)?.origin_country) ? (tmdbData as any).origin_country : []),
      ...(Array.isArray((tmdbData as any)?.production_countries)
        ? (tmdbData as any).production_countries.map((c: any) => c.iso_3166_1 || '')
        : []),
    ].map((c: string) => c.toUpperCase());
    const isAnime =
      Boolean(tmdbData) &&
      ((tmdbData as any).original_language === 'ja' ||
        (Array.isArray((tmdbData as any).genres) &&
          (tmdbData as any).genres.some((g: any) => g.id === 16) &&
          originCountries.includes('JP')));

    let skipTimings: any = null;
    const hasDirectSource = config.source && !config.source.isEmbed;
    const snifferEnabled = process.env.ENABLE_STREAM_SNIFFER !== 'false' && process.env.DISABLE_SNIFFER !== 'true';

    let nativeStream = snifferEnabled
      ? streamResolver.getCached({
          tmdbId,
          kind,
          season,
          episode,
          provider: preferredProviders?.length ? preferredProviders[0] : undefined,
        })
      : undefined;

    if (isAnime && !nativeStream && !localMediaId && snifferEnabled && !hasDirectSource && providerRegistry.isEnabled('hianime')) {
      try {
        const td = tmdbData as any;
        const enTitle = (td.title || td.name || '').trim();
        const origTitle = (td.original_title || td.original_name || '').trim();
        const primary = enTitle || origTitle || title;
        const altTitles = Array.from(new Set([enTitle, origTitle].filter(Boolean)));
        console.log(`[Playback] Anime ${kind} detected: "${primary}". Resolving via HiAnime...`);
        const hiStream = await hianimeResolver.resolve({
          title: primary,
          altTitles,
          tmdbId,
          kind,
          season,
          episode,
        });
        if (hiStream) {
          nativeStream = {
            id: hiStream.streamId,
            tmdbId,
            kind,
            season,
            episode,
            playlistUrl: hiStream.masterUrl,
            headers: { referer: hiStream.referer },
            createdAt: Date.now(),
            expiresAt: Date.now() + 4 * 3600 * 1000,
            provider: 'HiAnime (Direct HLS)',
          };
          if (hiStream.subtitles?.length) {
            playbackConfig.subtitles = [...playbackConfig.subtitles, ...hiStream.subtitles];
          }
          if (hiStream.malId) {
            skipTimings = await aniSkipService.getSkipTimes(hiStream.malId, episode ?? 1);
          }
        }
      } catch (animeErr: any) {
        console.log('[Playback] HiAnime direct resolve fallback:', animeErr.message);
      }
    }

    if (!nativeStream && !localMediaId && snifferEnabled && !hasDirectSource) {
      try {
        const topEmbedUrl =
          playbackConfig.source?.type === 'embed'
            ? playbackConfig.source.embedUrl || playbackConfig.source.url
            : undefined;
        const topProvider = playbackConfig.source?.provider;
        const isGeneralProvider = !topProvider || /^(vidrift|aether|vixsrc)$/i.test(topProvider.trim());

        console.log(`[Playback] Auto-resolving native direct stream for ${kind} ${tmdbId}...`);
        nativeStream = await streamResolver.resolve({
          tmdbId,
          kind,
          season,
          episode,
          provider: topProvider,
          targetUrl: isGeneralProvider ? undefined : topEmbedUrl,
        });
      } catch (sniffErr: any) {
        console.warn(`[Playback] Native auto-resolve fallback for ${kind} ${tmdbId}:`, sniffErr.message);
      }
    }

    if (hasDirectSource) {
      console.log(`[Playback] Using direct ${config.source!.type.toUpperCase()} source from ${config.source!.provider}, skipping sniffer`);
    }

    if (nativeStream) {
      const cleanWinnerName = nativeStream.provider.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
      const nativeSource: PlaybackSourcePublic = {
        url: `/api/stream-proxy/master/${nativeStream.id}.m3u8`,
        type: 'hls',
        quality: '1080p',
        provider: `${nativeStream.provider} (Direct HLS)`,
      };
      if (playbackConfig.source) {
        playbackConfig.alternatives = [playbackConfig.source, ...playbackConfig.alternatives].filter(
          (alt) => alt.provider.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase() !== cleanWinnerName,
        );
      }
      playbackConfig.source = nativeSource;
      const sniffSubs = proxiedSniffedSubtitles(nativeStream);
      if (sniffSubs.length > 0) {
        const seenUrls = new Set(playbackConfig.subtitles.map((s) => s.url));
        playbackConfig.subtitles = [
          ...sniffSubs.filter((s) => !seenUrls.has(s.url)),
          ...playbackConfig.subtitles,
        ];
      }
    }

    if (playbackConfig.source && playbackConfig.source.type === 'embed') {
      const origUrl = playbackConfig.source.embedUrl || playbackConfig.source.url;
      const slug = encodeURIComponent((playbackConfig.source.provider || 'provider').toLowerCase().replace(/\s+/g, '-'));
      playbackConfig.source = {
        ...playbackConfig.source,
        url: `/api/streaming/resolve-native?p=${slug}`,
        type: 'hls',
        embedUrl: origUrl,
        provider: `${playbackConfig.source.provider} (Native Sniffer)`,
      };
    }
    playbackConfig.alternatives = convertToNativeSources(playbackConfig.alternatives);

    const introDbSegments = await withDeadline(introDbSegmentsPromise, { found: false }, 1500);
    skipTimings = mergeSkipSegments(skipTimings, introDbSegments);
    if (!skipTimings.found) skipTimings = null;

    return {
      status: 200,
      body: {
        playback: playbackConfig,
        skipTimings,
        title,
        overview,
        posterUrl,
        backdropUrl,
        releaseYear,
      },
    };
  }
}
