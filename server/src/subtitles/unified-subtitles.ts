/**
 * Unified Subtitles Orchestrator
 * Integrates Wyzie Subs, SubDL, and OpenSubtitles in parallel with automatic fallback,
 * ensuring high availability and prioritized Arabic/English community translations.
 */

import { wyzieAPI } from './wyzie-api';
import { subdlAPI } from './subdl-api';
import { openSubtitlesAPI } from './opensubtitles-api';
import { stremioOpenSubs } from './stremio-opensubs';
import { scoreSubtitleResult } from './subtitle-ranking';
import { subtitleCache } from './subtitle-cache';
import type { SubtitleSearchOptions, SubtitleResult, SubtitleDownloadResponse } from './types';

const LANGUAGE_NAMES: Record<string, string> = {
  ar: 'العربية (Arabic)',
  en: 'English',
  tr: 'Türkçe',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  it: 'Italiano',
  ru: 'Русский',
  ja: '日本語',
  ko: '한국어',
  zh: '中文',
};

export class UnifiedSubtitlesService {
  private rankResults(items: SubtitleResult[], releaseHint?: string): SubtitleResult[] {
    const scored = items.map((item) => {
      const metrics = scoreSubtitleResult(item, releaseHint);
      return {
        ...item,
        syncScore: metrics.syncScore,
        releaseType: metrics.releaseType,
        fps: metrics.fps,
      };
    });

    scored.sort((a, b) => {
      // Prioritize Arabic (ar)
      if (a.language === 'ar' && b.language !== 'ar') return -1;
      if (b.language === 'ar' && a.language !== 'ar') return 1;
      // Then English (en)
      if (a.language === 'en' && b.language !== 'en') return -1;
      if (b.language === 'en' && a.language !== 'en') return 1;
      // Within the same language, strictly rank by timing/sync confidence first
      const syncDiff = (b.syncScore ?? 0) - (a.syncScore ?? 0);
      if (syncDiff !== 0) return syncDiff;
      return (b.downloadCount || 0) - (a.downloadCount || 0) || (b.rating || 0) - (a.rating || 0);
    });

    return scored;
  }

  async searchSubtitles(options: SubtitleSearchOptions): Promise<SubtitleResult[]> {
    const { tmdbId, type, season, episode, languages, releaseHint } = options;
    const langList = (languages || 'ar,en,tr').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    const cacheLangKey = [...langList].sort().join(',');
    const cached = subtitleCache.get(tmdbId, type, season, episode, cacheLangKey);
    if (cached) {
      return releaseHint ? this.rankResults(cached, releaseHint) : cached;
    }
    const kind = type === 'tv' ? 'series' : 'movie';

    console.log(`[UnifiedSubtitles] Searching across providers for TMDB ${tmdbId} (${type}) [${langList.join(',')}]`);

    // Run Stremio (keyless, unlimited), Wyzie, SubDL, and OpenSubtitles in parallel
    const [stremioRes, wyzieRes, subdlRes, openSubsRes] = await Promise.allSettled([
      // 1. Stremio OpenSubtitles v3 (direct, unlimited, high reliability)
      stremioOpenSubs.search({ tmdbId, kind, season, episode, languages: langList }),

      // 2. Wyzie search (fast)
      Promise.all(
        langList.map((l) => wyzieAPI.search({ tmdbId, kind, season, episode, languages: l }))
      ).then((arr) => arr.flat()),

      // 3. SubDL search (Arabic & multi-language)
      subdlAPI.search({ tmdbId, kind, season, episode, languages: langList.join(',') }),

      // 4. OpenSubtitles search
      openSubtitlesAPI.searchSubtitles(options).catch(() => []),
    ]);

    const results: SubtitleResult[] = [];

    // Add Stremio direct results first (no quota limits!)
    if (stremioRes.status === 'fulfilled' && stremioRes.value.length > 0) {
      results.push(...stremioRes.value);
    }

    // Add Wyzie results
    if (wyzieRes.status === 'fulfilled' && wyzieRes.value.length > 0) {
      for (const item of wyzieRes.value) {
        const langCode = item.lang.toLowerCase();
        results.push({
          id: `wyzie:${encodeURIComponent(item.url)}`,
          language: langCode,
          languageName: `${LANGUAGE_NAMES[langCode] || langCode.toUpperCase()} • Wyzie`,
          fileName: item.release || item.name,
          downloadCount: 0,
          rating: item.isAiTranslated ? 4.0 : 7.5,
          hearingImpaired: item.isHearingImpaired,
          movieHashMatch: false,
          aiTranslated: item.isAiTranslated,
          provider: 'Wyzie',
        });
      }
    }

    // Add SubDL results
    if (subdlRes.status === 'fulfilled' && subdlRes.value.length > 0) {
      for (const item of subdlRes.value) {
        const langCode = item.lang.toLowerCase();
        results.push({
          id: `subdl:${encodeURIComponent(item.downloadUrl)}`,
          language: langCode,
          languageName: `${LANGUAGE_NAMES[langCode] || langCode.toUpperCase()} • SubDL`,
          fileName: item.release || item.name,
          downloadCount: 0,
          rating: 8.5,
          hearingImpaired: /\b(?:hi|sdh|cc)\b/i.test(`${item.name} ${item.release}`),
          movieHashMatch: false,
          trusted: true,
          provider: 'SubDL',
        });
      }
    }

    // Add OpenSubtitles results when no direct results exist OR for any requested language missing from direct sources
    const coveredLangs = new Set(results.map((r) => r.language.toLowerCase()));
    if (!openSubtitlesAPI.isQuotaExceeded() && openSubsRes.status === 'fulfilled' && openSubsRes.value.length > 0) {
      for (const item of openSubsRes.value) {
        const itemLang = (item.language || '').toLowerCase();
        if (results.length === 0 || !coveredLangs.has(itemLang)) {
          results.push({
            ...item,
            id: `opensubs:${item.id}`,
            languageName: `${item.languageName} • OpenSubtitles`,
          });
        }
      }
    }

    // Deduplicate, score release/FPS timing quality, and rank cleanly:
    // Arabic -> English -> others, then highest syncScore (WEB-DL/BluRay/23.976fps/hash match before CAM/TS/25fps/AI)
    const seen = new Set<string>();
    const deduped = results.filter((r) => {
      const normName = (r.fileName || '').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
      const key = `${r.language}-${normName || r.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const baseScored = this.rankResults(deduped);
    subtitleCache.set(tmdbId, type, season, episode, cacheLangKey, baseScored);
    const scored = releaseHint ? this.rankResults(deduped, releaseHint) : baseScored;
    console.log(`[UnifiedSubtitles] Found ${scored.length} scored subtitles across all providers`);
    return scored;
  }

  async getDownloadLink(fileId: string): Promise<SubtitleDownloadResponse> {
    if (fileId.startsWith('stremio:')) {
      const directUrl = decodeURIComponent(fileId.slice(8));
      return {
        link: directUrl,
        fileName: 'stremio-subtitles.srt',
        remaining: 99999,
        resetTime: 'N/A',
      };
    }

    if (fileId.startsWith('wyzie:')) {
      const directUrl = decodeURIComponent(fileId.slice(6));
      return {
        link: directUrl,
        fileName: 'wyzie-subtitles.srt',
        remaining: 9999,
        resetTime: 'N/A',
      };
    }

    if (fileId.startsWith('subdl:')) {
      const subdlUrl = decodeURIComponent(fileId.slice(6));
      return {
        link: `/api/subtitles/subdl-stream?url=${encodeURIComponent(subdlUrl)}`,
        fileName: 'subdl-subtitles.srt',
        remaining: 9999,
        resetTime: 'N/A',
      };
    }

    if (fileId.startsWith('opensubs:')) {
      const realId = fileId.slice(9);
      try {
        return await openSubtitlesAPI.getDownloadLink(realId);
      } catch (err: any) {
        console.warn(`[UnifiedSubtitles] OpenSubtitles download failed for ${realId}:`, err.message);
        throw err;
      }
    }

    // Fallback to OpenSubtitles
    return openSubtitlesAPI.getDownloadLink(fileId);
  }
}

export const unifiedSubtitles = new UnifiedSubtitlesService();
