import type { DesktopEnhancerSettings } from '../api';
import { getApiBaseUrl, isDesktop, isWindowsDesktop, setDesktopEngineUrl } from './platform';

type TauriInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function getInvoke(): TauriInvoke | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as any).__TAURI_INTERNALS__;
  if (internals && typeof internals.invoke === 'function') {
    return internals.invoke.bind(internals);
  }
  const legacy = (window as any).__TAURI__?.core?.invoke;
  if (typeof legacy === 'function') return legacy;
  return null;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isDesktop()) return null;
  const inv = getInvoke();
  if (!inv) return null;
  try {
    return await inv<T>(cmd, args);
  } catch (err) {
    console.warn(`[desktopBridge] ${cmd} failed:`, err);
    return null;
  }
}

export interface DiscordPresencePayload {
  details: string;
  state?: string;
  largeImageUrl?: string;
  largeImageText?: string;
  startTimestamp?: number;
  endTimestamp?: number;
  privacyMode?: boolean;
}

let miniPlayerActive = false;
const miniListeners = new Set<(active: boolean) => void>();
let cachedExternalPlayerPath = '';

function applyMiniPlayerState(next: boolean): void {
  miniPlayerActive = next;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('is-mini-player', next);
  }
  miniListeners.forEach((cb) => cb(next));
}

export interface MpvTrackInfo {
  id: number;
  kind: 'audio' | 'video' | string;
  title: string;
  lang: string;
  width: number;
  height: number;
  bitrate: number;
  channels: number;
  selected: boolean;
}

export interface MpvStatePayload {
  active: boolean;
  paused: boolean;
  buffering: boolean;
  time: number;
  duration: number;
  bufferedAhead: number;
  videoWidth: number;
  videoHeight: number;
  sourceFps: number;
  displayFps: number;
  hwdec: string;
  gpuName: string;
  frameDrops: number;
  tracks: MpvTrackInfo[];
}

export const DEFAULT_DESKTOP_ENHANCER: DesktopEnhancerSettings = {
  enabled: true,
  upscaler: 'artcnn',
  sharpness: 20,
  deband: true,
  motionMode: 'off',
};

const VALID_UPSCALERS = new Set<string>(['off', 'rtx-vsr', 'artcnn', 'fsrcnnx', 'anime4k']);

function normalizeUpscaler(raw: unknown): DesktopEnhancerSettings['upscaler'] {
  let upscaler = String(raw ?? 'artcnn');
  if (upscaler === 'cinema-cnn' || upscaler === 'realesrgan') upscaler = 'artcnn';
  else if (upscaler === 'fsr') upscaler = 'fsrcnnx';
  else if (!VALID_UPSCALERS.has(upscaler)) upscaler = 'artcnn';
  return upscaler as DesktopEnhancerSettings['upscaler'];
}

function normalizeMotion(raw: unknown): DesktopEnhancerSettings['motionMode'] {
  let motion = String(raw ?? 'off');
  if (motion === 'flow60') motion = 'smooth';
  else if (motion !== 'off' && motion !== 'cadence' && motion !== 'smooth' && motion !== 'rife') motion = 'off';
  return motion as DesktopEnhancerSettings['motionMode'];
}

function normalizeSharpness(raw: unknown, fallback = DEFAULT_DESKTOP_ENHANCER.sharpness): number {
  return Number.isFinite(Number(raw))
    ? Math.max(0, Math.min(100, Math.round(Number(raw))))
    : fallback;
}

function normalizeEnhancer(raw?: Partial<DesktopEnhancerSettings>): DesktopEnhancerSettings {
  const merged = { ...DEFAULT_DESKTOP_ENHANCER, ...(raw ?? {}) };
  const rawProf = raw?.calibratedProfile;
  const calibratedProfile =
    rawProf && typeof rawProf === 'object'
      ? {
          upscaler: normalizeUpscaler(rawProf.upscaler),
          sharpness: normalizeSharpness(rawProf.sharpness),
          deband: Boolean(rawProf.deband),
          motionMode: normalizeMotion(rawProf.motionMode),
          ...(typeof rawProf.gpuName === 'string' ? { gpuName: rawProf.gpuName.slice(0, 120) } : {}),
          ...(Number.isFinite(Number(rawProf.fps)) ? { fps: Math.max(1, Math.round(Number(rawProf.fps))) } : {}),
          ...(Number.isFinite(Number(rawProf.drops)) ? { drops: Math.max(0, Math.round(Number(rawProf.drops))) } : {}),
          ...(Number.isFinite(Number(rawProf.testedAt)) ? { testedAt: Math.round(Number(rawProf.testedAt)) } : {}),
        }
      : undefined;

  return {
    enabled: Boolean(merged.enabled),
    upscaler: normalizeUpscaler(merged.upscaler),
    sharpness: normalizeSharpness(merged.sharpness),
    deband: Boolean(merged.deband),
    motionMode: normalizeMotion(merged.motionMode),
    ...(typeof raw?.autoCalibrated === 'boolean' ? { autoCalibrated: raw.autoCalibrated } : {}),
    ...(calibratedProfile ? { calibratedProfile } : {}),
  };
}

const ENHANCER_STORAGE_KEY = 'nexus:desktopEnhancer';

/**
 * One-time migration away from legacy heavy uncalibrated configs. Calibrated
 * profiles were proven by a real benchmark on this GPU so they are preserved.
 */
function migrateLegacyEnhancer(next: DesktopEnhancerSettings): {
  config: DesktopEnhancerSettings;
  changed: boolean;
} {
  if (next.autoCalibrated) return { config: next, changed: false };
  const legacyHeavy =
    next.enabled &&
    next.motionMode !== 'off' &&
    (next.sharpness >= 50 || next.upscaler === 'fsrcnnx');
  if (!legacyHeavy) return { config: next, changed: false };

  const upscaler =
    next.upscaler === 'rtx-vsr' || next.upscaler === 'anime4k' || next.upscaler === 'off'
      ? next.upscaler
      : 'artcnn';

  return {
    config: {
      enabled: true,
      upscaler,
      sharpness: Math.min(next.sharpness, 20),
      deband: true,
      motionMode: 'off',
    },
    changed: true,
  };
}

function persistEnhancerRemote(config: DesktopEnhancerSettings): void {
  if (!isWindowsDesktop()) return;
  void fetch(`${getApiBaseUrl()}/api/desktop/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ enhancer: config }),
  }).catch(() => {});
}


function readStoredEnhancer(): DesktopEnhancerSettings {
  if (!isWindowsDesktop()) {
    return { ...DEFAULT_DESKTOP_ENHANCER, enabled: false };
  }
  try {
    const raw = localStorage.getItem(ENHANCER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DESKTOP_ENHANCER };
    return normalizeEnhancer(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DESKTOP_ENHANCER };
  }
}

let cachedEnhancer: DesktopEnhancerSettings = readStoredEnhancer();
const enhancerListeners = new Set<(next: DesktopEnhancerSettings) => void>();

export interface DesktopPreferencesSync {
  discordRpcEnabled: boolean;
  discordPrivacyMode: boolean;
  wakeLockEnabled: boolean;
  minimizeToTray: boolean;
  externalPlayerPath?: string;
  enhancer?: DesktopEnhancerSettings;
}

export const desktopBridge = {
  hasTauri(): boolean {
    return getInvoke() !== null;
  },

  getMiniPlayerState(): boolean {
    return miniPlayerActive;
  },

  getExternalPlayerPath(): string {
    return cachedExternalPlayerPath;
  },

  getEnhancerSettings(): DesktopEnhancerSettings {
    if (!isWindowsDesktop()) return { ...DEFAULT_DESKTOP_ENHANCER, enabled: false };
    return { ...cachedEnhancer };
  },

  setEnhancerSettings(next: DesktopEnhancerSettings, persistRemote = true): void {
    if (!isWindowsDesktop()) return;
    cachedEnhancer = normalizeEnhancer(next as any);
    try {
      localStorage.setItem(ENHANCER_STORAGE_KEY, JSON.stringify(cachedEnhancer));
    } catch {
      /* ignore */
    }
    enhancerListeners.forEach((cb) => cb({ ...cachedEnhancer }));
    if (persistRemote) persistEnhancerRemote(cachedEnhancer);
  },

  subscribeEnhancer(cb: (next: DesktopEnhancerSettings) => void): () => void {
    if (!isWindowsDesktop()) return () => {};
    enhancerListeners.add(cb);
    return () => enhancerListeners.delete(cb);
  },

  subscribeMiniPlayer(cb: (active: boolean) => void): () => void {
    miniListeners.add(cb);
    return () => miniListeners.delete(cb);
  },

  async syncPreferences(prefs: DesktopPreferencesSync): Promise<void> {
    cachedExternalPlayerPath = prefs.externalPlayerPath ?? '';
    if (prefs.enhancer && isWindowsDesktop()) {
      const { config, changed } = migrateLegacyEnhancer(normalizeEnhancer(prefs.enhancer));
      this.setEnhancerSettings(config, false);
      // Make the migration stick on the engine so the next launch starts safe.
      if (changed) persistEnhancerRemote(config);
    }
    await call<void>('sync_desktop_preferences', {
      discordEnabled: prefs.discordRpcEnabled,
      discordPrivacy: prefs.discordPrivacyMode,
      wakeLockEnabled: prefs.wakeLockEnabled,
      minimizeToTray: prefs.minimizeToTray,
    });
  },

  async syncPreferencesFromEngine(): Promise<void> {
    if (!isDesktop()) return;
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/desktop/settings`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<DesktopPreferencesSync>;
      await this.syncPreferences({
        discordRpcEnabled: data.discordRpcEnabled ?? true,
        discordPrivacyMode: data.discordPrivacyMode ?? false,
        wakeLockEnabled: data.wakeLockEnabled ?? true,
        minimizeToTray: data.minimizeToTray ?? true,
        externalPlayerPath: data.externalPlayerPath ?? '',
        enhancer: data.enhancer,
      });
    } catch {
      /* ignore */
    }
  },

  async init(): Promise<void> {
    if (!isDesktop()) return;
    document.documentElement.classList.add('is-desktop');
    const events = (window as any).__TAURI__?.event;
    if (events?.listen) {
      try {
        await events.listen('window://mini-player', (event: { payload: boolean }) => {
          applyMiniPlayerState(Boolean(event.payload));
        });
      } catch {
        /* event bridge unavailable */
      }
    }
    const mini = await call<boolean>('get_mini_player');
    if (typeof mini === 'boolean') applyMiniPlayerState(mini);
    const port = await call<number>('get_engine_port');
    if (typeof port === 'number' && port > 0) {
      setDesktopEngineUrl(`http://127.0.0.1:${port}`);
    }
  },

  async restartEngine(): Promise<number> {
    if (!isDesktop()) return 0;
    const port = await call<number>('restart_engine');
    if (typeof port === 'number' && port > 0) {
      setDesktopEngineUrl(`http://127.0.0.1:${port}`);
      return port;
    }
    return 0;
  },

  async waitForEngineReady(timeoutMs = 12000): Promise<boolean> {
    if (!isDesktop()) return true;
    const deadline = Date.now() + timeoutMs;
    const healthUrl = `${getApiBaseUrl()}/api/desktop/health`;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(healthUrl, { cache: 'no-store', signal: AbortSignal.timeout(800) });
        if (res.ok) return true;
      } catch {
        /* local sidecar still booting */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  },

  windowStartDragging(): Promise<void | null> {
    return call<void>('window_start_dragging');
  },

  windowMinimize(): Promise<void | null> {
    return call<void>('window_minimize');
  },

  async windowToggleMaximize(): Promise<boolean> {
    const res = await call<boolean>('window_toggle_maximize');
    return Boolean(res);
  },

  async windowIsMaximized(): Promise<boolean> {
    const res = await call<boolean>('window_is_maximized');
    return Boolean(res);
  },

  async setPlayerFullscreen(fullscreen: boolean): Promise<boolean> {
    if (!isDesktop()) return false;
    const res = await call<boolean>('set_window_fullscreen', { fullscreen });
    return Boolean(res);
  },

  windowClose(minimizeToTray?: boolean): Promise<void | null> {
    return call<void>('window_close', { minimizeToTray });
  },

  resetWindow(): Promise<void | null> {
    return call<void>('reset_window');
  },

  async setMiniPlayer(enabled: boolean): Promise<boolean> {
    const res = await call<boolean>('set_mini_player', { enabled });
    const next = typeof res === 'boolean' ? res : enabled;
    if (next !== miniPlayerActive) {
      applyMiniPlayerState(next);
    }
    return next;
  },

  async toggleMiniPlayer(): Promise<boolean> {
    return this.setMiniPlayer(!miniPlayerActive);
  },

  setWakeLock(enabled: boolean): Promise<void | null> {
    return call<void>('set_wake_lock', { enabled });
  },

  updateDiscordPresence(payload: DiscordPresencePayload): Promise<void | null> {
    return call<void>('update_discord_presence', { payload });
  },

  clearDiscordPresence(): Promise<void | null> {
    return call<void>('clear_discord_presence');
  },

  setDiscordEnabled(enabled: boolean): Promise<void | null> {
    return call<void>('set_discord_enabled', { enabled });
  },

  async launchExternalPlayer(url: string, title?: string, playerPath?: string): Promise<boolean> {
    const windowsOnly = isWindowsDesktop();
    const enh = cachedEnhancer;
    const res = await call<boolean>('launch_external_player', {
      url,
      title,
      playerPath,
      enhancerEnabled: windowsOnly && enh.enabled,
      mpvRtxVsr: windowsOnly && enh.enabled && enh.upscaler === 'rtx-vsr',
      mpvInterpolation: windowsOnly && enh.enabled && enh.motionMode !== 'off',
      mpvDeband: windowsOnly && enh.enabled && enh.deband,
    });
    return Boolean(res);
  },

  async pickFolder(): Promise<string | null> {
    return call<string | null>('pick_folder');
  },

  async openWindowsGraphicsSettings(): Promise<boolean> {
    if (!isWindowsDesktop()) return false;
    const res = await call<boolean>('open_windows_graphics_settings');
    return Boolean(res);
  },

  async mpvIsAvailable(): Promise<boolean> {
    if (!isWindowsDesktop()) return false;
    const res = await call<boolean>('mpv_is_available');
    return Boolean(res);
  },

  async mpvGpuInfo(): Promise<{ name: string; isRtx: boolean; hasRife?: boolean } | null> {
    if (!isWindowsDesktop()) return null;
    return call<{ name: string; isRtx: boolean; hasRife?: boolean }>('mpv_gpu_info');
  },

  async mpvLoad(opts: {
    url: string;
    startAt?: number;
    volume?: number;
    muted?: boolean;
    rate?: number;
    enhancer?: DesktopEnhancerSettings;
    disableGovernor?: boolean;
  }): Promise<boolean> {
    if (!isWindowsDesktop()) return false;
    const res = await call<boolean>('mpv_load', opts);
    return Boolean(res);
  },

  mpvSetPaused(paused: boolean): Promise<void | null> {
    return call<void>('mpv_set_paused', { paused });
  },

  mpvSeek(timeSec: number): Promise<void | null> {
    return call<void>('mpv_seek', { timeSec });
  },

  mpvSetVolume(volume: number): Promise<void | null> {
    return call<void>('mpv_set_volume', { volume });
  },

  mpvSetMuted(muted: boolean): Promise<void | null> {
    return call<void>('mpv_set_muted', { muted });
  },

  mpvSetRate(rate: number): Promise<void | null> {
    return call<void>('mpv_set_rate', { rate });
  },

  mpvSetAudioTrack(trackId: number): Promise<void | null> {
    return call<void>('mpv_set_audio_track', { trackId });
  },

  mpvSetVideoTrack(vid: string): Promise<void | null> {
    return call<void>('mpv_set_video_track', { vid });
  },

  mpvApplyEnhancer(enhancer: DesktopEnhancerSettings): Promise<void | null> {
    if (!isWindowsDesktop()) return Promise.resolve(null);
    return call<void>('mpv_apply_enhancer', { enhancer });
  },

  mpvStop(): Promise<void | null> {
    return call<void>('mpv_stop');
  },

  onMpvEvent<T = unknown>(eventName: string, handler: (payload: T) => void): () => void {
    if (!isDesktop() || typeof window === 'undefined') return () => {};
    const tauriListen = (window as any).__TAURI__?.event?.listen as
      | ((name: string, cb: (ev: { payload: T }) => void) => Promise<() => void>)
      | undefined;
    if (typeof tauriListen !== 'function') return () => {};

    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void tauriListen(eventName, (ev) => {
      if (!cancelled) handler(ev.payload);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  },
};
