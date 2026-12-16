/**
 * Playback Orchestrator
 * Custom multi-provider playback engine with source validation, health ranking, and automatic failover.
 */

import { providerRegistry, ProviderRegistry } from './provider-registry';
import { providerHealth, ProviderHealthTracker } from './provider-health';
import { isCamRelease } from './extractors/cloud-hosters';
import { getSharedTmdb } from '../core/net/tmdb-hub';
import { withDeadline } from '../core/http/route-helpers';
import type {
  ProviderMediaRequest,
  ProviderSource,
  PlaybackConfig,
  PlaybackSource,
  PlaybackDiagnostic,
} from './types';

export class PlaybackOrchestrator {
  private static readonly CACHE_TTL_MS = parseInt(process.env.PROVIDER_CACHE_TTL_MS || '180000', 10);
  private static readonly SOFT_DEADLINE_MS = parseInt(process.env.PROVIDER_SOFT_DEADLINE_MS || '4200', 10);
  private static readonly DIRECT_GRACE_MS = parseInt(process.env.PROVIDER_DIRECT_GRACE_MS || '700', 10);
  private static readonly MAX_CACHE_ENTRIES = 250;
  private static readonly MAX_PREWARM_CONCURRENCY = 2;

  private orchestrateCache = new Map<string, { config: PlaybackConfig; exp: number }>();
  private inflightOrchestrations = new Map<string, Promise<PlaybackConfig>>();
  private prewarmInflightCount = 0;

  constructor(
    private registry: ProviderRegistry = providerRegistry,
    private health: ProviderHealthTracker = providerHealth
  ) {}

  clearCache(): void {
    this.orchestrateCache.clear();
  }

  /**
   * Low-priority background pre-resolution when a user opens a title/season page.
   * Safe against stampedes via cache, inflight coalescing, and bounded concurrency.
   */
  prewarm(req: ProviderMediaRequest): void {
    if (!req.tmdbId || req.tmdbId <= 0) return;
    if (this.prewarmInflightCount >= PlaybackOrchestrator.MAX_PREWARM_CONCURRENCY) return;
    const key = this.cacheKeyFor(req);
    const cached = this.orchestrateCache.get(key);
    if (cached && Date.now() < cached.exp) return;
    if (this.inflightOrchestrations.has(key)) return;

    this.prewarmInflightCount++;
    void this.orchestrate(req)
      .catch(() => {})
      .finally(() => {
        this.prewarmInflightCount = Math.max(0, this.prewarmInflightCount - 1);
      });
  }

  private cacheKeyFor(req: ProviderMediaRequest, preferredProviders?: string[]): string {
    const prefs = (preferredProviders ?? [])
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 3)
      .join(',');
    return `${req.kind}:${req.tmdbId}:${req.season ?? 0}:${req.episode ?? 0}:${prefs}`;
  }

  private cloneConfig(config: PlaybackConfig): PlaybackConfig {
    const cloneSource = (s: PlaybackSource): PlaybackSource => ({
      ...s,
      headers: s.headers ? { ...s.headers } : undefined,
      audioTracks: s.audioTracks ? s.audioTracks.map((a) => ({ ...a })) : undefined,
      subtitles: s.subtitles ? s.subtitles.map((sub) => ({ ...sub })) : undefined,
    });
    return {
      source: config.source ? cloneSource(config.source) : null,
      alternatives: config.alternatives.map(cloneSource),
      subtitles: config.subtitles.map((sub) => ({ ...sub })),
      canAutoSwitch: config.canAutoSwitch,
      diagnostics: config.diagnostics.map((d) => ({ ...d })),
    };
  }

  private setCachedConfig(key: string, config: PlaybackConfig): void {
    if (!config.source) return;
    if (this.orchestrateCache.size >= PlaybackOrchestrator.MAX_CACHE_ENTRIES) {
      const oldest = this.orchestrateCache.keys().next().value;
      if (oldest) this.orchestrateCache.delete(oldest);
    }
    this.orchestrateCache.set(key, {
      config: this.cloneConfig(config),
      exp: Date.now() + PlaybackOrchestrator.CACHE_TTL_MS,
    });
  }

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
    const tmdb = getSharedTmdb();
    if (!tmdb.enabled) {
      return fallback;
    }

    try {
      const data = kind === 'movie'
        ? await tmdb.getMovieDetail(tmdbId, 'en-US')
        : await tmdb.getTvDetail(tmdbId, 'en-US');
      if (!data) return fallback;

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
   * Query supported providers, validate and rank sources (with cache, inflight coalescing,
   * and soft-deadline early return so slow scrapers never stall fast sources).
   */
  private async orchestrate(req: ProviderMediaRequest, preferredProviders?: string[]): Promise<PlaybackConfig> {
    const cacheKey = this.cacheKeyFor(req, preferredProviders);
    const cached = this.orchestrateCache.get(cacheKey);
    if (cached && Date.now() < cached.exp) {
      return this.cloneConfig(cached.config);
    }

    const inflight = this.inflightOrchestrations.get(cacheKey);
    if (inflight) {
      return this.cloneConfig(await inflight);
    }

    const promise = this.orchestrateUncached(req, cacheKey, preferredProviders)
      .finally(() => {
        this.inflightOrchestrations.delete(cacheKey);
      });
    this.inflightOrchestrations.set(cacheKey, promise);
    return this.cloneConfig(await promise);
  }

  private buildPlaybackConfig(
    allSources: ProviderSource[],
    diagnostics: PlaybackDiagnostic[],
    preferEnglishAudio: boolean,
    preferredProviders?: string[],
  ): PlaybackConfig {
    if (allSources.length === 0) {
      return {
        source: null,
        alternatives: [],
        subtitles: [],
        canAutoSwitch: false,
        diagnostics: [...diagnostics],
      };
    }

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
      diagnostics: [...diagnostics],
    };
  }

  private async orchestrateUncached(
    req: ProviderMediaRequest,
    cacheKey: string,
    preferredProviders?: string[],
  ): Promise<PlaybackConfig> {
    const startedAt = Date.now();
    const allSupportedActive = this.registry.getActive().filter((p) =>
      p.supportedTypes.includes(req.kind)
    );

    const diagnostics: PlaybackDiagnostic[] = [];

    // Note disabled providers in diagnostics
    const disabled = this.registry.getSupported().filter((p) => !this.registry.isEnabled(p.id));
    for (const d of disabled) {
      diagnostics.push({
        code: 'PROVIDER_DISABLED',
        message: `[${d.name}] Provider is currently disabled by user`,
        severity: 'info',
      });
    }

    const unsupported = this.registry.getAll().filter((p) => !p.isSupported);
    for (const u of unsupported) {
      diagnostics.push({
        code: 'PROVIDER_UNSUPPORTED',
        message: `[${u.name}] Unsupported provider: no authorized open playback API or embed`,
        severity: 'info',
      });
    }

    if (allSupportedActive.length === 0) {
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

    // Launch general providers at t=0 concurrently with TMDB classification (capped at 900ms)
    // so cold TMDB lookups never add a 2-3s waterfall stall before scraping begins.
    const fallbackClass = { isTurkish: false, isAnime: false, isArabic: false };
    const classifyPromise = withDeadline(
      this.classifyContent(req.tmdbId, req.kind),
      fallbackClass,
      900,
    );

    const generalOrder = ['moviesdrive', 'hdhub4u', '4khdhub', 'vidrift', 'aether', 'vixsrc', 'dizibal'];
    const initialCandidates = allSupportedActive
      .filter((p) => p.id !== 'hianime' && p.id !== 'arab-media')
      .sort((a, b) => {
        const ia = generalOrder.indexOf(a.id);
        const ib = generalOrder.indexOf(b.id);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

    const filterCooldown = (list: typeof allSupportedActive) => {
      const nonCd = list.filter((p) => !this.health.isProviderInCooldown(p.id));
      if (nonCd.length > 0) {
        for (const s of list.filter((p) => this.health.isProviderInCooldown(p.id))) {
          diagnostics.push({
            code: 'PROVIDER_COOLDOWN_SKIPPED',
            message: `[${s.name}] Skipped temporarily due to recent failures (cooldown)`,
            severity: 'info',
          });
        }
        return nonCd;
      }
      return list;
    };

    const initialProviders = filterCooldown(initialCandidates);
    const topPreferred = preferredProviders?.[0]?.toLowerCase().trim();
    const adapterTimeout = parseInt(process.env.PROVIDER_RESOLVE_TIMEOUT || '10000', 10);
    const softDeadlineMs = Math.min(PlaybackOrchestrator.SOFT_DEADLINE_MS, adapterTimeout);

    const allSources: ProviderSource[] = [];
    const launchedTasks: Array<Promise<void>> = [];
    let totalExpected = initialProviders.length;
    let settledCount = 0;
    let classificationSettled = false;
    let preferEnglishAudio = true;
    let softDeadlineReached = false;
    let resolvedEarly = false;
    let firstCleanDirectAt = 0;

    return await new Promise<PlaybackConfig>((resolve) => {
      let softTimer: ReturnType<typeof setTimeout> | null = null;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const clearRaceTimers = () => {
        if (softTimer) { clearTimeout(softTimer); softTimer = null; }
        if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
      };

      const finishNow = (early: boolean) => {
        if (resolvedEarly) return;
        resolvedEarly = true;
        clearRaceTimers();
        const config = this.buildPlaybackConfig(allSources, diagnostics, preferEnglishAudio, preferredProviders);
        if (early && settledCount < totalExpected) {
          console.log(
            `[PlaybackOrchestrator] Early return in ${Date.now() - startedAt}ms with ${allSources.length} source(s) (${settledCount}/${totalExpected} providers settled)`
          );
        }
        this.setCachedConfig(cacheKey, config);
        resolve(config);
      };

      softTimer = setTimeout(() => {
        softDeadlineReached = true;
        if (classificationSettled && allSources.length > 0) {
          finishNow(true);
        }
      }, softDeadlineMs);
      softTimer.unref?.();

      const hasCleanDirect = (sources: ProviderSource[]) =>
        sources.some(
          (s) =>
            !s.isEmbed &&
            (s.type === 'mp4' || s.type === 'hls') &&
            !isCamRelease(`${s.quality} ${s.url} ${s.id}`),
        );

      const hasPreferredMatch = (sources: ProviderSource[]) =>
        Boolean(topPreferred && sources.some((s) => s.providerId.toLowerCase() === topPreferred));

      const evaluateEarlyReturn = () => {
        if (!classificationSettled) return;

        if (settledCount >= totalExpected) {
          finishNow(false);
          return;
        }
        if (resolvedEarly || allSources.length === 0) return;

        if (softDeadlineReached) {
          finishNow(true);
          return;
        }

        const readyForGrace = topPreferred
          ? hasPreferredMatch(allSources)
          : hasCleanDirect(allSources);

        if (readyForGrace) {
          if (!firstCleanDirectAt) firstCleanDirectAt = Date.now();
          if (!graceTimer) {
            const elapsedSinceDirect = Date.now() - firstCleanDirectAt;
            const remainingGrace = Math.max(25, PlaybackOrchestrator.DIRECT_GRACE_MS - elapsedSinceDirect);
            graceTimer = setTimeout(() => finishNow(true), remainingGrace);
            graceTimer.unref?.();
          }
        }
      };

      const runAdapter = (provider: (typeof allSupportedActive)[number]) => {
        const task = (async () => {
          let timer: ReturnType<typeof setTimeout> | null = null;
          try {
            const val = await Promise.race([
              provider.resolve(req),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Provider resolution timeout')), adapterTimeout);
                timer.unref?.();
              }),
            ]);
            if (val.sources && val.sources.length > 0) {
              allSources.push(...val.sources);
              if (!firstCleanDirectAt && hasCleanDirect(val.sources)) {
                firstCleanDirectAt = Date.now();
              }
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
          } catch (err: any) {
            const msg = err?.message || 'unknown error';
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
          } finally {
            if (timer) clearTimeout(timer);
            settledCount++;
            evaluateEarlyReturn();
          }
        })();
        launchedTasks.push(task);
      };

      for (const provider of initialProviders) {
        runAdapter(provider);
      }

      void classifyPromise.then(({ isTurkish, isAnime, isArabic }) => {
        preferEnglishAudio = !isArabic && !isTurkish && !isAnime;
        const extraIds: string[] = [];

        if (isArabic) {
          diagnostics.push({
            code: 'ARABIC_CONTENT_DETECTED',
            message: 'Arabic content detected - prioritizing ArabMedia provider for direct authentic streaming',
            severity: 'info',
          });
          extraIds.push('arab-media');
        } else if (isTurkish) {
          diagnostics.push({
            code: 'TURKISH_CONTENT_DETECTED',
            message: 'Turkish content detected - prioritizing Dizibal provider',
            severity: 'info',
          });
        } else if (isAnime) {
          diagnostics.push({
            code: 'ANIME_CONTENT_DETECTED',
            message: 'Anime detected - prioritizing HiAnime provider for direct native HLS & soft subtitles',
            severity: 'info',
          });
          extraIds.push('hianime');
        }

        for (const extraId of extraIds) {
          const extraProvider = allSupportedActive.find((p) => p.id === extraId);
          if (extraProvider && !this.health.isProviderInCooldown(extraProvider.id)) {
            totalExpected++;
            runAdapter(extraProvider);
          }
        }

        classificationSettled = true;
        evaluateEarlyReturn();

        void Promise.allSettled(launchedTasks).then(() => {
          if (!resolvedEarly) {
            finishNow(false);
            return;
          }
          // Background stragglers completed after early-return: upgrade cache silently
          const fullConfig = this.buildPlaybackConfig(allSources, diagnostics, preferEnglishAudio, preferredProviders);
          this.setCachedConfig(cacheKey, fullConfig);
        });
      });
    });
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

      // Reject/demote low-grade CAM/HDTS/HDTC sources whenever clean WEB-DL/HD sources exist
      if (isCamRelease(`${source.quality} ${source.url} ${source.id}`)) {
        score -= 500;
      }

      // Mild container penalty for MKV/HEVC only so browser-native MP4/H.264 wins ties,
      // while verified 1080p/4K WEB-DL still outranks blind embeds that often serve CAM
      if ((pId === '4khdhub' || pId === 'moviesdrive' || pId === 'hdhub4u') && source.headers?.['X-Stream-Format'] === 'mkv') {
        score -= 15;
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
