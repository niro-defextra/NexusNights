/**
 * Playback Orchestrator
 * Custom multi-provider playback engine with source validation, health ranking, and automatic failover.
 */

import { providerRegistry, ProviderRegistry } from './provider-registry';
import { providerHealth, ProviderHealthTracker } from './provider-health';
import type {
  ProviderMediaRequest,
  ProviderSource,
  PlaybackConfig,
  PlaybackSource,
  PlaybackDiagnostic,
} from './types';

export class PlaybackOrchestrator {
  constructor(
    private registry: ProviderRegistry = providerRegistry,
    private health: ProviderHealthTracker = providerHealth
  ) {}

  /**
   * Resolve playback configuration for a movie across all supported providers
   */
  async resolveMovie(
    tmdbId: number,
    imdbId?: string,
    _localTitleId?: string,
    preferredProviders?: string[]
  ): Promise<PlaybackConfig> {
    if ((!tmdbId || tmdbId <= 0) && !imdbId) {
      return this.emptyConfig('Invalid media identifier');
    }

    const req: ProviderMediaRequest = {
      tmdbId,
      imdbId,
      kind: 'movie',
    };

    return this.orchestrate(req, preferredProviders);
  }

  /**
   * Resolve playback configuration for a TV episode across all supported providers
   */
  async resolveTV(
    tmdbId: number,
    season: number,
    episode: number,
    imdbId?: string,
    _localTitleId?: string,
    preferredProviders?: string[]
  ): Promise<PlaybackConfig> {
    if ((!tmdbId || tmdbId <= 0) && !imdbId) {
      return this.emptyConfig('Invalid media identifier');
    }

    const req: ProviderMediaRequest = {
      tmdbId,
      imdbId,
      kind: 'series',
      season,
      episode,
    };

    return this.orchestrate(req, preferredProviders);
  }

  private classificationCache = new Map<string, { data: { isTurkish: boolean; isAnime: boolean; isArabic: boolean }; exp: number }>();

  /**
   * Classify content language and genre via TMDB (cached)
   */
  private async classifyContent(tmdbId: number, kind: 'movie' | 'series'): Promise<{ isTurkish: boolean; isAnime: boolean; isArabic: boolean }> {
    const cacheKey = `${kind}-${tmdbId}`;
    const cached = this.classificationCache.get(cacheKey);
    if (cached && Date.now() < cached.exp) {
      return cached.data;
    }

    const fallback = { isTurkish: false, isAnime: false, isArabic: false };
    const TMDB_API_KEY = process.env.TMDB_API_KEY;
    if (!TMDB_API_KEY) {
      return fallback;
    }

    try {
      const endpoint = kind === 'movie' ? 'movie' : 'tv';
      const isBearer = TMDB_API_KEY.startsWith('eyJ');
      const headers: Record<string, string> = isBearer ? { Authorization: `Bearer ${TMDB_API_KEY}` } : {};
      const apiParam = isBearer ? '' : `?api_key=${TMDB_API_KEY}`;
      
      const url = `https://api.themoviedb.org/3/${endpoint}/${tmdbId}${apiParam}`;
      const response = await fetch(url, {
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        signal: AbortSignal.timeout(5000),
      });
      
      if (!response.ok) return fallback;
      
      const data = await response.json() as {
        original_language?: string;
        origin_country?: string[];
        production_countries?: Array<{ iso_3166_1?: string }>;
        genres?: Array<{ id: number; name: string }>;
      };

      const lang = (data.original_language || '').toLowerCase();
      const originCountries = [
        ...(Array.isArray(data.origin_country) ? data.origin_country : []),
        ...(Array.isArray(data.production_countries) ? data.production_countries.map((c) => c.iso_3166_1 || '') : []),
      ].map((c) => c.toUpperCase());

      const genres = Array.isArray(data.genres) ? data.genres.map((g) => g.id) : [];

      const ARABIC_COUNTRIES = ['EG', 'SA', 'AE', 'SY', 'LB', 'MA', 'DZ', 'TN', 'KW', 'QA', 'JO', 'IQ', 'OM', 'BH', 'YE', 'PS', 'SD', 'LY'];
      const isArabic = lang === 'ar' || originCountries.some((c) => ARABIC_COUNTRIES.includes(c));
      const isTurkish = lang === 'tr' || originCountries.includes('TR');
      const isAnime = lang === 'ja' || (genres.includes(16) && (originCountries.includes('JP') || lang === 'ja'));

      const result = { isTurkish, isAnime, isArabic };
      if (this.classificationCache.size >= 500) {
        const oldest = this.classificationCache.keys().next().value;
        if (oldest) this.classificationCache.delete(oldest);
      }
      this.classificationCache.set(cacheKey, { data: result, exp: Date.now() + 2 * 3600 * 1000 });
      return result;
    } catch {
      return fallback;
    }
  }

  /**
   * Query supported providers, validate and rank sources
   */
  private async orchestrate(req: ProviderMediaRequest, preferredProviders?: string[]): Promise<PlaybackConfig> {
    let activeProviders = this.registry.getActive().filter((p) =>
      p.supportedTypes.includes(req.kind)
    );

    const diagnostics: PlaybackDiagnostic[] = [];

    // Intelligent content classification: route Arabic to ArabMedia, Turkish to Dizibal, Anime to HiAnime
    const { isTurkish, isAnime, isArabic } = await this.classifyContent(req.tmdbId, req.kind);

    if (isArabic) {
      diagnostics.push({
        code: 'ARABIC_CONTENT_DETECTED',
        message: 'Arabic content detected - prioritizing ArabMedia provider for direct authentic streaming',
        severity: 'info',
      });
      // Move ArabMedia to index 0, filter out non-Arabic specialized scrapers
      activeProviders = activeProviders.filter((p) => p.id !== 'dizibal' && p.id !== 'hianime');
      const arab = activeProviders.find((p) => p.id === 'arab-media');
      if (arab) {
        activeProviders = [arab, ...activeProviders.filter((p) => p.id !== 'arab-media')];
      }
    } else if (isTurkish) {
      diagnostics.push({
        code: 'TURKISH_CONTENT_DETECTED',
        message: 'Turkish content detected - prioritizing Dizibal provider',
        severity: 'info',
      });
      // Move Dizibal to index 0, filter out other specialty providers
      activeProviders = activeProviders.filter((p) => p.id !== 'hianime' && p.id !== 'arab-media');
      const dizibal = activeProviders.find((p) => p.id === 'dizibal');
      if (dizibal) {
        activeProviders = [dizibal, ...activeProviders.filter((p) => p.id !== 'dizibal')];
      }
    } else if (isAnime) {
      diagnostics.push({
        code: 'ANIME_CONTENT_DETECTED',
        message: 'Anime detected - prioritizing HiAnime provider for direct native HLS & soft subtitles',
        severity: 'info',
      });
      // Move HiAnime to index 0, filter out other specialty providers
      activeProviders = activeProviders.filter((p) => p.id !== 'dizibal' && p.id !== 'arab-media');
      const hianime = activeProviders.find((p) => p.id === 'hianime');
      if (hianime) {
        activeProviders = [hianime, ...activeProviders.filter((p) => p.id !== 'hianime')];
      }
    } else {
      // General Hollywood / International content:
      // Filter out language-specific scrapers (hianime, arab-media),
      // and sort by priority: Vidrift (#1) -> Aether (#2) -> Dizibal -> 4KHDHub -> VixSrc (fallback)
      activeProviders = activeProviders.filter((p) => p.id !== 'hianime' && p.id !== 'arab-media');
      const generalOrder = ['vidrift', 'aether', 'dizibal', '4khdhub', 'vixsrc'];
      activeProviders.sort((a, b) => {
        const ia = generalOrder.indexOf(a.id);
        const ib = generalOrder.indexOf(b.id);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
    }

    // Note disabled providers in diagnostics
    const disabled = this.registry.getSupported().filter((p) => !this.registry.isEnabled(p.id));
    for (const d of disabled) {
      diagnostics.push({
        code: 'PROVIDER_DISABLED',
        message: `[${d.name}] Provider is currently disabled by user`,
        severity: 'info',
      });
    }

    if (activeProviders.length === 0) {
      return {
        source: null,
        alternatives: [],
        subtitles: [],
        canAutoSwitch: false,
        diagnostics: [
          ...diagnostics,
          {
            code: 'NO_ACTIVE_PROVIDERS',
            message: 'All supported streaming providers are currently disabled or unavailable',
            severity: 'warning',
          },
        ],
      };
    }

    // Skip providers currently in cooldown unless every active provider is in cooldown
    const nonCooldownProviders = activeProviders.filter((p) => !this.health.isProviderInCooldown(p.id));
    if (nonCooldownProviders.length > 0) {
      const skipped = activeProviders.filter((p) => this.health.isProviderInCooldown(p.id));
      for (const s of skipped) {
        diagnostics.push({
          code: 'PROVIDER_COOLDOWN_SKIPPED',
          message: `[${s.name}] Skipped temporarily due to recent failures (cooldown)`,
          severity: 'info',
        });
      }
      activeProviders = nonCooldownProviders;
    }

    const allSources: ProviderSource[] = [];

    // Query active provider adapters in parallel with bounded timeout safety
    const adapterTimeout = parseInt(process.env.PROVIDER_RESOLVE_TIMEOUT || '10000', 10);
    const results = await Promise.allSettled(
      activeProviders.map((p) =>
        Promise.race([
          p.resolve(req),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Provider resolution timeout')), adapterTimeout)
          ),
        ])
      )
    );

    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      const provider = activeProviders[i];

      if (res.status === 'fulfilled') {
        const val = res.value;
        if (val.sources && val.sources.length > 0) {
          allSources.push(...val.sources);
          this.health.recordSuccess(provider.id, val.sources[0].url);
        } else if (val.diagnostics && val.diagnostics.length > 0 && provider.id !== 'dizibal') {
          console.warn(`[PlaybackOrchestrator] [${provider.name}] returned 0 sources: ${val.diagnostics.join(' | ')}`);
        }
        if (val.diagnostics && val.diagnostics.length > 0) {
          val.diagnostics.forEach((d) =>
            diagnostics.push({
              code: 'PROVIDER_DIAGNOSTIC',
              message: `[${provider.name}] ${d}`,
              severity: 'info',
            })
          );
        }
      } else {
        const msg = (res.reason as Error)?.message || 'unknown error';
        console.warn(`[PlaybackOrchestrator] [${provider.name}] failed: ${msg}`);
        this.health.recordFailure({
          provider: provider.id,
          sourceUrl: `${provider.id}:${req.kind}:${req.tmdbId}`,
          failureType: msg.includes('timeout') ? 'http_timeout' : 'provider_unavailable',
          timestamp: Date.now(),
          errorDetails: msg,
        });
        diagnostics.push({
          code: 'PROVIDER_RESOLUTION_FAILED',
          message: `[${provider.name}] Failed to resolve: ${msg}`,
          severity: 'warning',
        });
      }
    }

    // Also include unsupported providers in diagnostics if any were queried
    const unsupported = this.registry.getAll().filter((p) => !p.isSupported);
    for (const u of unsupported) {
      diagnostics.push({
        code: 'PROVIDER_UNSUPPORTED',
        message: `[${u.name}] Unsupported provider: no authorized open playback API or embed`,
        severity: 'info',
      });
    }

    if (allSources.length === 0) {
      return {
        source: null,
        alternatives: [],
        subtitles: [],
        canAutoSwitch: false,
        diagnostics,
      };
    }

    // Rank sources using health tracking, English audio preference & provider diversity
    const preferEnglishAudio = !isArabic && !isTurkish && !isAnime;
    const ranked = this.rankSources(allSources, { preferEnglishAudio, preferredProviders });
    const best = ranked[0] || null;
    const alternatives = ranked.slice(1, 6);

    const normalizedBest = best ? this.normalizeSource(best) : null;
    const normalizedAlts = alternatives.map((s) => this.normalizeSource(s));

    return {
      source: normalizedBest,
      alternatives: normalizedAlts,
      subtitles: normalizedBest?.subtitles || [],
      canAutoSwitch: alternatives.length > 0,
      diagnostics,
    };
  }

  /**
   * Rank sources by English audio preference, base priority, live provider health score, cooldown status, and provider diversity
   */
  private rankSources(
    sources: ProviderSource[],
    options?: { preferEnglishAudio?: boolean; preferredProviders?: string[] }
  ): ProviderSource[] {
    const preferEnglish = options?.preferEnglishAudio ?? true;
    const preferred = (options?.preferredProviders ?? [])
      .map((id) => id.toLowerCase().trim())
      .filter(Boolean)
      .slice(0, 3);
    const scored = sources.map((source) => {
      const pId = source.providerId.toLowerCase();
      let score = source.priority;

      // A profile's preferred providers lead, then normal health/quality rules
      // decide the rest. This is a nudge, not a hard filter, so playback still
      // works when a preferred provider has no source.
      const preferenceRank = preferred.indexOf(pId);
      if (preferenceRank !== -1) score += 260 - preferenceRank * 45;

      // Direct stream boost: local player (HLS / MP4) provides synchronized playback in Discord
      if (!source.isEmbed || source.type === 'hls' || source.type === 'mp4') {
        score += 80;
      }

      // English audio priority: English-audio sources must outrank higher-quality non-English sources
      if (preferEnglish && Array.isArray(source.audioTracks) && source.audioTracks.length > 0) {
        const hasEnglish = source.audioTracks.some((a) => {
          const l = String(a.language || '').toLowerCase();
          const label = String(a.label || '').toLowerCase();
          return (
            l === 'en' ||
            l === 'eng' ||
            l.startsWith('en-') ||
            l.startsWith('en_') ||
            /\b(english|orijinal|original|ingiliz|ingil)\b/i.test(`${l} ${label}`)
          );
        });
        const hasExplicitNonEnglish = source.audioTracks.some((a) => {
          const l = String(a.language || '').toLowerCase();
          const label = String(a.label || '').toLowerCase();
          return l !== '' && l !== 'und' && !/^audio[_\s-]?\d+$/i.test(label);
        });

        if (hasEnglish) score += 120;
        else if (hasExplicitNonEnglish) score -= 120;
      }

      // Quality scoring (prioritize 4K/2160p -> 1440p -> 1080p -> 720p)
      const q = source.quality.toUpperCase();
      if (q.includes('4K') || q.includes('2160')) score += 25;
      else if (q.includes('1440')) score += 18;
      else if (q.includes('1080')) score += 12;
      else if (q.includes('720')) score += 5;

      // Keep Dizibal as fallback option behind primary general providers (Aether, VixSrc, Vidrift) for non-Turkish media
      if (pId === 'dizibal' && source.priority <= 60) {
        score -= 60;
      }

      // Keep 4KHDHub MKV/HEVC sources right behind primary universal HLS providers for cross-browser safety
      if (pId === '4khdhub' && source.priority <= 50) {
        score -= 125;
      }

      // Health score multiplier
      const healthScore = this.health.getProviderScore(pId);
      const inCooldown = this.health.isProviderInCooldown(pId);
      const sourceFailed = this.health.isSourceFailed(source.url);

      if (inCooldown) score *= 0.1;
      if (sourceFailed) score *= 0.2;
      score *= 0.5 + healthScore * 0.5;

      return { source, score };
    });

    // Initial sort
    scored.sort((a, b) => b.score - a.score);

    // Apply provider diversity penalty so alternatives prioritize different providers for resilience
    const providerCounts = new Map<string, number>();
    const diverseScored = scored.map((item) => {
      const pId = item.source.providerId.toLowerCase();
      const count = providerCounts.get(pId) || 0;
      providerCounts.set(pId, count + 1);
      return {
        source: item.source,
        score: item.score - count * 25,
      };
    });

    diverseScored.sort((a, b) => b.score - a.score);

    console.log('[PlaybackOrchestrator] Source ranking:');
    diverseScored.slice(0, 5).forEach((item, idx) => {
      console.log(
        `  ${idx + 1}. ${item.source.providerName} (${item.source.type}) - Score: ${item.score.toFixed(1)}`
      );
    });

    return diverseScored.map((s) => s.source);
  }

  private normalizeSource(source: ProviderSource): PlaybackSource {
    return {
      url: source.url,
      type: source.type,
      embedUrl: source.embedUrl, // Preserve embed URL for server-side streaming
      quality: source.quality,
      provider: source.providerName,
      isEmbed: source.isEmbed,
      audioTracks: source.audioTracks,
      id: source.id, // Keep for proxy registration
      providerId: source.providerId,
      headers: source.headers, // Keep for proxy
      subtitles: source.subtitles, // Keep provider subtitles
    };
  }

  private emptyConfig(errorMessage: string): PlaybackConfig {
    return {
      source: null,
      alternatives: [],
      subtitles: [],
      canAutoSwitch: false,
      diagnostics: [
        {
          code: 'NO_SOURCES',
          message: errorMessage,
          severity: 'error',
        },
      ],
    };
  }
}

// Global orchestrator singleton instance
export const playbackOrchestrator = new PlaybackOrchestrator();
