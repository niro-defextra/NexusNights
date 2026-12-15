import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config';
import { subdlAPI } from './subtitles/subdl-api';
import { readJson, writeJsonAtomic } from './util/fsx';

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
  mpvRtxVsr?: boolean;
  autoCalibrated?: boolean;
  calibratedProfile?: DesktopEnhancerCalibratedProfile;
}

export const DEFAULT_ENHANCER_SETTINGS: DesktopEnhancerSettings = {
  enabled: true,
  upscaler: 'artcnn',
  sharpness: 20,
  deband: true,
  motionMode: 'off',
};

const VALID_UPSCALERS = new Set<string>(['off', 'rtx-vsr', 'artcnn', 'fsrcnnx', 'anime4k']);

function normalizeUpscaler(raw: unknown): DesktopUpscalerMode {
  let upscaler = String(raw ?? 'artcnn');
  if (upscaler === 'cinema-cnn' || upscaler === 'realesrgan') upscaler = 'artcnn';
  else if (upscaler === 'fsr') upscaler = 'fsrcnnx';
  else if (!VALID_UPSCALERS.has(upscaler)) upscaler = 'artcnn';
  return upscaler as DesktopUpscalerMode;
}

function normalizeMotion(raw: unknown): DesktopEnhancerSettings['motionMode'] {
  let motion = String(raw ?? 'off');
  if (motion === 'flow60') motion = 'smooth';
  else if (motion !== 'off' && motion !== 'cadence' && motion !== 'smooth' && motion !== 'rife') motion = 'off';
  return motion as DesktopEnhancerSettings['motionMode'];
}

function normalizeSharpness(raw: unknown, fallback = DEFAULT_ENHANCER_SETTINGS.sharpness): number {
  return Number.isFinite(Number(raw))
    ? Math.max(0, Math.min(100, Math.round(Number(raw))))
    : fallback;
}

function normalizeCalibratedProfile(
  raw: unknown,
): DesktopEnhancerCalibratedProfile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    upscaler: normalizeUpscaler(obj.upscaler),
    sharpness: normalizeSharpness(obj.sharpness),
    deband: Boolean(obj.deband),
    motionMode: normalizeMotion(obj.motionMode),
    gpuName: typeof obj.gpuName === 'string' ? obj.gpuName.slice(0, 120) : undefined,
    fps: Number.isFinite(Number(obj.fps)) ? Math.max(1, Math.round(Number(obj.fps))) : undefined,
    drops: Number.isFinite(Number(obj.drops)) ? Math.max(0, Math.round(Number(obj.drops))) : undefined,
    testedAt: Number.isFinite(Number(obj.testedAt)) ? Math.round(Number(obj.testedAt)) : undefined,
  };
}

function normalizeEnhancer(raw?: Partial<DesktopEnhancerSettings> & Record<string, unknown>): DesktopEnhancerSettings {
  const merged = { ...DEFAULT_ENHANCER_SETTINGS, ...(raw ?? {}) };
  const calibratedProfile = normalizeCalibratedProfile((raw as any)?.calibratedProfile);

  return {
    enabled: Boolean(merged.enabled),
    upscaler: normalizeUpscaler(merged.upscaler),
    sharpness: normalizeSharpness(merged.sharpness),
    deband: Boolean(merged.deband),
    motionMode: normalizeMotion(merged.motionMode),
    ...(typeof (raw as any)?.autoCalibrated === 'boolean'
      ? { autoCalibrated: Boolean((raw as any).autoCalibrated) }
      : {}),
    ...(calibratedProfile ? { calibratedProfile } : {}),
  };
}

export interface DesktopSettings {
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
  enhancer: DesktopEnhancerSettings;
  lastBootstrapSyncAt: number | null;
  lastBootstrapStatus: 'synced' | 'cached' | 'default' | 'offline';
  lastBootstrapError: string | null;
}

export interface RemoteBootstrapPayload {
  tmdbApiKey?: string;
  opensubtitlesApiKey?: string;
  subdlApiKey?: string;
  providers?: Record<string, { enabled?: boolean; baseUrl?: string }>;
  updatedAt?: number;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  remoteBootstrapEnabled: true,
  remoteBootstrapUrl: 'https://nexusunights.tech/api/desktop/bootstrap',
  borrowRemoteKeys: true,
  tmdbApiKey: '',
  opensubtitlesApiKey: '',
  subdlApiKey: '',
  discordRpcEnabled: true,
  discordPrivacyMode: false,
  wakeLockEnabled: true,
  minimizeToTray: true,
  externalPlayerPath: '',
  localMediaFolders: [],
  enhancer: { ...DEFAULT_ENHANCER_SETTINGS },
  lastBootstrapSyncAt: null,
  lastBootstrapStatus: 'default',
  lastBootstrapError: null,
};

export class DesktopSettingsManager {
  private settingsFile: string;
  private bootstrapCacheFile: string;
  private settings: DesktopSettings = { ...DEFAULT_DESKTOP_SETTINGS };
  private bootstrapCache: RemoteBootstrapPayload | null = null;
  private initialEnvKeys: {
    tmdb?: string;
    opensubtitles?: string;
    subdl?: string;
  };

  constructor(private cfg: Config) {
    this.settingsFile = path.join(cfg.dataDir, 'desktop-settings.json');
    this.bootstrapCacheFile = path.join(cfg.dataDir, 'desktop-bootstrap-cache.json');
    this.initialEnvKeys = {
      tmdb: cfg.tmdb.apiKey || process.env.TMDB_API_KEY,
      opensubtitles: process.env.OPENSUBTITLES_API_KEY,
      subdl: process.env.SUBDL_API_KEY,
    };
  }

  async init(): Promise<void> {
    await fs.mkdir(this.cfg.dataDir, { recursive: true });
    const saved = await readJson<Partial<DesktopSettings>>(this.settingsFile);
    if (saved) {
      this.settings = {
        ...DEFAULT_DESKTOP_SETTINGS,
        ...saved,
        enhancer: normalizeEnhancer(saved.enhancer as any),
      };
    }
    this.bootstrapCache = await readJson<RemoteBootstrapPayload>(this.bootstrapCacheFile);
    if (!this.bootstrapCache && process.env.NEXUS_DESKTOP_BOOTSTRAP_DEFAULTS) {
      this.bootstrapCache = await readJson<RemoteBootstrapPayload>(
        process.env.NEXUS_DESKTOP_BOOTSTRAP_DEFAULTS,
      );
    }
    await this.applyToRuntime();
  }

  getSettings(): DesktopSettings {
    return { ...this.settings };
  }

  async updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
    const cleanFolders = Array.isArray(patch.localMediaFolders)
      ? patch.localMediaFolders.map((f) => String(f).trim()).filter(Boolean)
      : this.settings.localMediaFolders;

    const rawEnhancer = patch.enhancer ? { ...this.settings.enhancer, ...patch.enhancer } : this.settings.enhancer;

    this.settings = {
      ...this.settings,
      ...patch,
      enhancer: normalizeEnhancer(rawEnhancer as any),
      remoteBootstrapUrl:
        typeof patch.remoteBootstrapUrl === 'string' && patch.remoteBootstrapUrl.trim()
          ? patch.remoteBootstrapUrl.trim()
          : this.settings.remoteBootstrapUrl,
      tmdbApiKey:
        typeof patch.tmdbApiKey === 'string' ? patch.tmdbApiKey.trim() : this.settings.tmdbApiKey,
      opensubtitlesApiKey:
        typeof patch.opensubtitlesApiKey === 'string'
          ? patch.opensubtitlesApiKey.trim()
          : this.settings.opensubtitlesApiKey,
      subdlApiKey:
        typeof patch.subdlApiKey === 'string' ? patch.subdlApiKey.trim() : this.settings.subdlApiKey,
      externalPlayerPath:
        typeof patch.externalPlayerPath === 'string'
          ? patch.externalPlayerPath.trim()
          : this.settings.externalPlayerPath,
      localMediaFolders: cleanFolders,
    };

    await writeJsonAtomic(this.settingsFile, this.settings);
    await this.applyToRuntime();
    return this.getSettings();
  }

  async syncBootstrap(): Promise<{
    ok: boolean;
    status: DesktopSettings['lastBootstrapStatus'];
    lastSyncAt: number | null;
    error?: string;
  }> {
    if (!this.settings.remoteBootstrapEnabled) {
      this.settings.lastBootstrapStatus = this.bootstrapCache ? 'cached' : 'default';
      this.settings.lastBootstrapError = null;
      await writeJsonAtomic(this.settingsFile, this.settings);
      return {
        ok: true,
        status: this.settings.lastBootstrapStatus,
        lastSyncAt: this.settings.lastBootstrapSyncAt,
      };
    }

    try {
      const res = await fetch(this.settings.remoteBootstrapUrl, {
        headers: { accept: 'application/json', 'user-agent': 'NexusNights-Desktop/1.0' },
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const payload = (await res.json()) as RemoteBootstrapPayload;
      this.bootstrapCache = { ...payload, updatedAt: Date.now() };
      await writeJsonAtomic(this.bootstrapCacheFile, this.bootstrapCache);

      this.settings.lastBootstrapStatus = 'synced';
      this.settings.lastBootstrapSyncAt = Date.now();
      this.settings.lastBootstrapError = null;
      await writeJsonAtomic(this.settingsFile, this.settings);
      await this.applyToRuntime();

      return {
        ok: true,
        status: 'synced',
        lastSyncAt: this.settings.lastBootstrapSyncAt,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Remote host unreachable';
      this.settings.lastBootstrapStatus = this.bootstrapCache ? 'cached' : 'offline';
      this.settings.lastBootstrapError = message;
      await writeJsonAtomic(this.settingsFile, this.settings);
      await this.applyToRuntime();

      return {
        ok: false,
        status: this.settings.lastBootstrapStatus,
        lastSyncAt: this.settings.lastBootstrapSyncAt,
        error: message,
      };
    }
  }

  async applyToRuntime(): Promise<void> {
    const borrowed = this.settings.borrowRemoteKeys ? this.bootstrapCache : null;

    const effectiveTmdb =
      this.settings.tmdbApiKey || this.initialEnvKeys.tmdb || borrowed?.tmdbApiKey || undefined;
    const effectiveOpenSubs =
      this.settings.opensubtitlesApiKey ||
      this.initialEnvKeys.opensubtitles ||
      borrowed?.opensubtitlesApiKey ||
      undefined;
    const effectiveSubdl =
      this.settings.subdlApiKey || this.initialEnvKeys.subdl || borrowed?.subdlApiKey || undefined;

    this.cfg.tmdb.apiKey = effectiveTmdb;
    if (effectiveTmdb) {
      process.env.TMDB_API_KEY = effectiveTmdb;
    } else {
      delete process.env.TMDB_API_KEY;
    }

    if (effectiveOpenSubs) {
      process.env.OPENSUBTITLES_API_KEY = effectiveOpenSubs;
    } else {
      delete process.env.OPENSUBTITLES_API_KEY;
    }

    subdlAPI.setApiKey(effectiveSubdl || '');

    if (this.settings.localMediaFolders.length > 0) {
      const candidate = path.resolve(this.settings.localMediaFolders[0]);
      try {
        const stat = await fs.stat(candidate);
        if (stat.isDirectory()) {
          this.cfg.mediaDir = candidate;
        }
      } catch {
        /* keep fallback mediaDir if folder missing */
      }
    }
  }
}
