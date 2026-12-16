import type {
  EpisodeDetail,
  EpisodeSummary,
  AniSkipTimingsPublic,
  HlsStatus,
  HomeResponse,
  PlaybackResponse,
  ScanStatusPublic,
  TitleDetail,
  GlobalHomeResponse,
  GlobalTitleDetail,
  GlobalSeason,
  GlobalSearchResponse,
  ProvidersResponse,
  ProviderToggleResponse,
  ProviderTestResultPublic,
  ResetCooldownsResponse,
} from './api-types';
import { getApiBaseUrl } from './native/platform';
import { apiFetch } from './auth/token';

// Dynamic API base: '' for browser (relative), server URL for native mobile
export const BASE = getApiBaseUrl();

export function u(path: string): string;
export function u(path: string | null | undefined): string | undefined;
export function u(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBaseUrl();
  return base ? `${base}${path.startsWith('/') ? '' : '/'}${path}` : path;
}

export class ApiError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const url = u(path) || path;
  const r = await apiFetch(url, { signal, headers: { accept: 'application/json' } });
  if (!r.ok) throw new ApiError(r.status);
  return (await r.json()) as T;
}

export const api = {
  home: (lang: string, signal?: AbortSignal) => get<HomeResponse>(`/api/home?lang=${lang}`, signal),
  title: (id: string, lang: string, signal?: AbortSignal) => get<TitleDetail>(`/api/titles/${id}?lang=${lang}`, signal),
  media: (id: string, lang: string, signal?: AbortSignal) => get<EpisodeDetail>(`/api/media/${id}?lang=${lang}`, signal),
  batch: (ids: string[], lang: string, signal?: AbortSignal) =>
    ids.length ? get<{ items: EpisodeSummary[] }>(`/api/media?ids=${ids.join(',')}&lang=${lang}`, signal) : Promise.resolve({ items: [] }),
  hlsStatus: (id: string, signal?: AbortSignal) => get<HlsStatus>(`/api/hls/${id}/status`, signal),
  libraryStatus: (signal?: AbortSignal) => get<ScanStatusPublic>('/api/library/status', signal),
  config: () => get<{ guestAllowed: boolean }>('/api/config'),
  
  // ── Streaming Playback (Stage 4) ──
  playbackMovie: (tmdbId: number, lang: string, signal?: AbortSignal) => 
    get<PlaybackResponse>(`/api/playback/movie/${tmdbId}?lang=${lang}`, signal),
  playbackTV: (tmdbId: number, season: number, episode: number, lang: string, signal?: AbortSignal) =>
    get<PlaybackResponse>(`/api/playback/tv/${tmdbId}/seasons/${season}/episodes/${episode}?lang=${lang}`, signal),
  skipSegments: (kind: 'movie' | 'tv', tmdbId: number, season?: number, episode?: number, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (kind === 'tv' && season != null) params.set('season', String(season));
    if (kind === 'tv' && episode != null) params.set('episode', String(episode));
    const query = params.toString();
    return get<AniSkipTimingsPublic>(`/api/streaming/skip-segments/${kind}/${tmdbId}${query ? `?${query}` : ''}`, signal);
  },
  resolveNativeStream: async (req: {
    tmdbId: number;
    kind: 'movie' | 'series';
    season?: number;
    episode?: number;
  }): Promise<{ ok: boolean; streamUrl: string; streamId: string; provider: string; type: 'hls' }> => {
    const r = await apiFetch(u('/api/streaming/resolve-native'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.message || 'فشل استخراج البث المباشر');
    }
    return r.json();
  },

  // ── Global Discovery (Stage 5) ──
  discoveryHome: (lang: string, signal?: AbortSignal) => 
    get<GlobalHomeResponse>(`/api/discovery/home?lang=${lang}`, signal),
  discoveryMovie: (tmdbId: number, lang: string, signal?: AbortSignal) =>
    get<GlobalTitleDetail>(`/api/discovery/movie/${tmdbId}?lang=${lang}`, signal),
  discoveryTV: (tmdbId: number, lang: string, signal?: AbortSignal) =>
    get<GlobalTitleDetail>(`/api/discovery/tv/${tmdbId}?lang=${lang}`, signal),
  discoverySeason: (tmdbId: number, season: number, lang: string, signal?: AbortSignal) =>
    get<GlobalSeason>(`/api/discovery/tv/${tmdbId}/season/${season}?lang=${lang}`, signal),
  tmdbLogo: (kind: 'movie' | 'tv', id: number, lang: string = 'en', signal?: AbortSignal) =>
    get<{ logoUrl: string | null; logoRatio: number | null }>(`/api/tmdb/logo/${kind}/${id}?lang=${lang}`, signal),
  search: (query: string, lang: string, page: number, signal?: AbortSignal) =>
    get<GlobalSearchResponse>(`/api/search?q=${encodeURIComponent(query)}&lang=${lang}&page=${page}`, signal),

  // ── Provider Health (Stage 6) ──
  reportPlaybackFailure: (report: {
    provider: string;
    sourceUrl: string;
    failureType: string;
    responseStatus?: number;
    errorDetails?: string;
  }) => {
    return apiFetch(u('/api/playback/report-failure'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    }).then(r => r.ok ? r.json() : Promise.reject(new Error('Failed to report')));
  },

  reportPlaybackSuccess: (report: { provider: string; sourceUrl: string }) => {
    return apiFetch(u('/api/playback/report-success'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    }).then(r => r.ok ? r.json() : Promise.reject(new Error('Failed to report')));
  },

  // ── External Subtitles (OpenSubtitles.com) ──
  searchExternalSubtitles: (req: {
    tmdbId: number;
    type: 'movie' | 'tv';
    season?: number;
    episode?: number;
    languages?: string;
    releaseHint?: string;
  }, signal?: AbortSignal) => {
    const params = new URLSearchParams({
      tmdbId: req.tmdbId.toString(),
      type: req.type,
    });
    if (req.season !== undefined) params.append('season', req.season.toString());
    if (req.episode !== undefined) params.append('episode', req.episode.toString());
    if (req.languages) params.append('languages', req.languages);
    if (req.releaseHint) params.append('releaseHint', req.releaseHint);
    
    return get<{
      subtitles: Array<{
        id: string;
        language: string;
        languageName: string;
        fileName: string;
        downloadCount: number;
        rating: number;
        hearingImpaired: boolean;
        movieHashMatch: boolean;
        fps?: number;
        syncScore?: number;
        releaseType?: string;
        aiTranslated?: boolean;
        machineTranslated?: boolean;
        trusted?: boolean;
        provider?: string;
      }>;
    }>(`/api/subtitles/search?${params.toString()}`, signal);
  },

  getSubtitleDownloadLink: (fileId: string, signal?: AbortSignal) =>
    get<{
      link: string;
      fileName: string;
      remaining: number;
      resetTime: string;
    }>(`/api/subtitles/download/${fileId}`, signal),

  autoSyncSubtitles: async (
    payload: {
      mediaId?: string;
      streamUrl?: string;
      subtitleUrl?: string;
      vttText?: string;
      lang?: string;
      currentTime: number;
      currentDrift?: number;
      detectDrift?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    offsetSec?: number;
    driftRate?: number;
    confidence?: number;
    speechRatio?: number;
    presetHint?: string | null;
    analyzedStartSec?: number;
    analyzedDurSec?: number;
    elapsedMs?: number;
    error?: string;
    message?: string;
  }> => {
    const r = await apiFetch(u('/api/subtitles/auto-sync'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    const data = await r.json().catch(() => ({ ok: false, error: `http_${r.status}` }));
    return data;
  },

  // ── Provider Management ──
  getProviders: (signal?: AbortSignal) =>
    get<ProvidersResponse>('/api/streaming/providers', signal),

  toggleProvider: async (id: string, enabled?: boolean): Promise<ProviderToggleResponse> => {
    const r = await apiFetch(u(`/api/streaming/providers/${encodeURIComponent(id)}/toggle`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(typeof enabled === 'boolean' ? { enabled } : {}),
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  testProvider: async (
    id: string,
    options?: { tmdbId?: number; kind?: 'movie' | 'series'; season?: number; episode?: number }
  ): Promise<ProviderTestResultPublic> => {
    const r = await apiFetch(u(`/api/streaming/providers/${encodeURIComponent(id)}/test`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(options || {}),
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  resetProviderCooldowns: async (): Promise<ResetCooldownsResponse> => {
    const r = await apiFetch(u('/api/streaming/providers/reset-cooldowns'), {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  // ── Standalone Windows Desktop Local Engine API ──
  desktopHealth: (signal?: AbortSignal) =>
    get<{
      ok: boolean;
      mode: 'desktop-local';
      port: number;
      tmdbConfigured: boolean;
      subtitlesConfigured: { opensubtitles: boolean; subdl: boolean; wyzie: boolean };
      remoteBootstrap: {
        url: string;
        status: 'synced' | 'cached' | 'default' | 'offline';
        lastSyncAt: number | null;
        lastError: string | null;
      };
      libraryCount: { titles: number; media: number };
    }>('/api/desktop/health', signal),

  desktopSettings: (signal?: AbortSignal) =>
    get<DesktopSettingsPayload>('/api/desktop/settings', signal),

  saveDesktopSettings: async (settings: Partial<DesktopSettingsPayload>): Promise<{ ok: boolean; settings: DesktopSettingsPayload }> => {
    const r = await apiFetch(u('/api/desktop/settings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  desktopSyncBootstrap: async (): Promise<{
    ok: boolean;
    status: 'synced' | 'cached' | 'default' | 'offline';
    lastSyncAt: number | null;
    error?: string;
  }> => {
    const r = await apiFetch(u('/api/desktop/bootstrap'), {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  desktopScanLibrary: async (): Promise<{ ok: boolean; status: ScanStatusPublic }> => {
    const r = await apiFetch(u('/api/desktop/scan'), {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  // ── Desktop-local provider controls ──
  desktopProviders: (signal?: AbortSignal) =>
    get<ProvidersResponse>('/api/desktop/providers', signal),

  desktopToggleProvider: async (id: string, enabled?: boolean): Promise<ProviderToggleResponse> => {
    const r = await apiFetch(u(`/api/desktop/providers/${encodeURIComponent(id)}/toggle`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(typeof enabled === 'boolean' ? { enabled } : {}),
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  desktopTestProvider: async (
    id: string,
    options?: { tmdbId?: number; kind?: 'movie' | 'series'; season?: number; episode?: number },
  ): Promise<ProviderTestResultPublic> => {
    const r = await apiFetch(u(`/api/desktop/providers/${encodeURIComponent(id)}/test`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(options || {}),
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  desktopResetProviderCooldowns: async (): Promise<ResetCooldownsResponse> => {
    const r = await apiFetch(u('/api/desktop/providers/reset-cooldowns'), {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    if (!r.ok) throw new ApiError(r.status);
    return r.json();
  },

  // ── Desktop diagnostics ──
  desktopLogs: (file: 'engine' | 'mpv' = 'engine', lines = 400, signal?: AbortSignal) =>
    get<DesktopLogsPayload>(
      `/api/desktop/logs?file=${encodeURIComponent(file)}&lines=${encodeURIComponent(String(lines))}`,
      signal,
    ),

  desktopDiagnostics: async (signal?: AbortSignal): Promise<string> => {
    const r = await apiFetch(u('/api/desktop/diagnostics'), { signal });
    if (!r.ok) throw new ApiError(r.status);
    return r.text();
  },
};

export type DesktopUpscalerMode = 'off' | 'rtx-vsr' | 'artcnn' | 'fsrcnnx' | 'anime4k';

export interface DesktopEnhancerCalibratedProfile {
  upscaler: DesktopUpscalerMode;
  sharpness: number;
  deband: boolean;
  motionMode: 'off' | 'cadence' | 'smooth' | 'rife';
  gpuName?: string;
  fps?: number;
  drops?: number;
  testedAt?: number;
}

export interface DesktopEnhancerSettings {
  enabled: boolean;
  upscaler: DesktopUpscalerMode;
  sharpness: number;
  deband: boolean;
  motionMode: 'off' | 'cadence' | 'smooth' | 'rife';
  autoCalibrated?: boolean;
  calibratedProfile?: DesktopEnhancerCalibratedProfile;
}

export interface DesktopSettingsPayload {
  remoteBootstrapEnabled: boolean;
  remoteBootstrapUrl: string;
  borrowRemoteKeys: boolean;
  tmdbApiKey: string;
  opensubtitlesApiKey: string;
  subdlApiKey: string;
  discordRpcEnabled: boolean;
  discordPrivacyMode: boolean;
  wakeLockEnabled: boolean;
  minimizeToTray: boolean;
  externalPlayerPath: string;
  localMediaFolders: string[];
  enhancer?: DesktopEnhancerSettings;
  lastBootstrapSyncAt?: number | null;
  lastBootstrapStatus?: 'synced' | 'cached' | 'default' | 'offline';
  lastBootstrapError?: string | null;
}

export interface DesktopLogFileInfo {
  name: string;
  file: string;
  path: string;
  exists: boolean;
  size: number;
  updatedAt: number | null;
}

export interface DesktopLogsPayload {
  file: string;
  path: string;
  exists: boolean;
  size: number;
  updatedAt: number | null;
  text: string;
  truncated: boolean;
  lines: number;
  logDir: string;
  available: DesktopLogFileInfo[];
}

export async function exchangeToken(code: string): Promise<string> {
  const r = await apiFetch(BASE + '/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!r.ok) throw new ApiError(r.status);
  return ((await r.json()) as { access_token: string }).access_token;
}
