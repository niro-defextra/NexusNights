import { getApiBaseUrl, isDesktop, setDesktopEngineUrl } from './platform';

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

export interface DesktopPreferencesSync {
  discordRpcEnabled: boolean;
  discordPrivacyMode: boolean;
  wakeLockEnabled: boolean;
  minimizeToTray: boolean;
  externalPlayerPath?: string;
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

  subscribeMiniPlayer(cb: (active: boolean) => void): () => void {
    miniListeners.add(cb);
    return () => miniListeners.delete(cb);
  },

  async syncPreferences(prefs: DesktopPreferencesSync): Promise<void> {
    cachedExternalPlayerPath = prefs.externalPlayerPath ?? '';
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
      });
    } catch {
      /* ignore */
    }
  },

  async init(): Promise<void> {
    if (!isDesktop()) return;
    document.documentElement.classList.add('is-desktop');
    const port = await call<number>('get_engine_port');
    if (typeof port === 'number' && port > 0) {
      setDesktopEngineUrl(`http://127.0.0.1:${port}`);
    }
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

  windowClose(minimizeToTray?: boolean): Promise<void | null> {
    return call<void>('window_close', { minimizeToTray });
  },

  async setMiniPlayer(enabled: boolean): Promise<boolean> {
    const res = await call<boolean>('set_mini_player', { enabled });
    const next = typeof res === 'boolean' ? res : enabled;
    miniPlayerActive = next;
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('is-mini-player', next);
    }
    miniListeners.forEach((cb) => cb(next));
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
    const res = await call<boolean>('launch_external_player', { url, title, playerPath });
    return Boolean(res);
  },

  async pickFolder(): Promise<string | null> {
    return call<string | null>('pick_folder');
  },
};
