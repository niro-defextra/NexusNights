import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

const DEFAULT_SERVER_URL = 'https://nexusunights.tech';
const DEFAULT_LOCAL_ENGINE_URL = 'http://127.0.0.1:38421';
const SERVER_URL_KEY = 'nexusnight_server_url';
const DESKTOP_ENGINE_URL_KEY = 'nexusnight_desktop_engine_url';

let runtimeDesktopEngineUrl: string | null = null;

export function setDesktopEngineUrl(url: string): void {
  runtimeDesktopEngineUrl = url.replace(/\/+$/, '');
  try {
    sessionStorage.setItem(DESKTOP_ENGINE_URL_KEY, runtimeDesktopEngineUrl);
  } catch {
    /* ignore */
  }
}

export const isWindowsOs = (): boolean => {
  try {
    if (typeof navigator === 'undefined') return false;
    const uaPlatform = (navigator as any).userAgentData?.platform;
    if (typeof uaPlatform === 'string' && uaPlatform) {
      return /win/i.test(uaPlatform);
    }
    return /win/i.test(navigator.platform || navigator.userAgent || '');
  } catch {
    return false;
  }
};

export const isDesktop = (): boolean => {
  try {
    if (typeof window !== 'undefined') {
      if ((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__) return true;
      if (localStorage.getItem('nexusnight_desktop_mode') === '1') return true;
    }
    if ((import.meta as any).env?.VITE_DESKTOP_STANDALONE === 'true') return true;
  } catch {
    /* ignore */
  }
  return false;
};

/** Cinema Enhancer & native libmpv pipeline are strictly Windows-only. */
export const isWindowsDesktop = (): boolean => {
  try {
    if (typeof window === 'undefined') return false;
    const hasTauri = Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
    return hasTauri && isWindowsOs();
  } catch {
    return false;
  }
};

export const isNative = (): boolean => {
  try {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window !== 'undefined') {
      if ((window as any).Capacitor?.isNative) return true;
      if (window.location.protocol === 'capacitor:') return true;
      if (window.location.hostname === 'localhost' && !window.location.port) return true;
    }
  } catch {
    // ignore
  }
  return false;
};
export const getPlatform = (): string => (isWindowsDesktop() ? 'windows' : isDesktop() ? 'desktop' : Capacitor.getPlatform());

/**
 * Gets the base URL for API and Socket.IO requests.
 * - In Desktop Standalone (Tauri/Windows), always routes to the local loopback engine.
 * - In a standard browser, returns '' so relative requests hit the same origin/proxy.
 * - In native Android (Capacitor WebView), returns the live backend server URL.
 */
export function getApiBaseUrl(): string {
  if (isDesktop()) {
    if (runtimeDesktopEngineUrl) return runtimeDesktopEngineUrl;
    try {
      const cached = sessionStorage.getItem(DESKTOP_ENGINE_URL_KEY);
      if (cached) return cached.replace(/\/+$/, '');
    } catch {
      /* ignore */
    }
    const envDesktop = (import.meta as any).env?.VITE_LOCAL_ENGINE_URL;
    return (envDesktop || DEFAULT_LOCAL_ENGINE_URL).replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.discordsays.com')) {
    return '/.proxy';
  }
  if (!isNative()) {
    return '';
  }
  const envUrl = (import.meta as any).env?.VITE_API_URL;
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  const stored = localStorage.getItem(SERVER_URL_KEY);
  if (stored) {
    return stored.replace(/\/+$/, '');
  }
  return DEFAULT_SERVER_URL;
}

/**
 * Storage adapter that uses Capacitor Preferences on native platforms
 * and falls back to window.localStorage in browsers.
 */
export const nativeStorage = {
  async get(key: string): Promise<string | null> {
    if (isNative()) {
      try {
        const { value } = await Preferences.get({ key });
        return value;
      } catch {
        return localStorage.getItem(key);
      }
    }
    return localStorage.getItem(key);
  },

  async set(key: string, value: string): Promise<void> {
    localStorage.setItem(key, value);
    if (isNative()) {
      try {
        await Preferences.set({ key, value });
      } catch (e) {
        console.warn('[nativeStorage] Preferences.set failed:', e);
      }
    }
  },

  async remove(key: string): Promise<void> {
    localStorage.removeItem(key);
    if (isNative()) {
      try {
        await Preferences.remove({ key });
      } catch (e) {
        console.warn('[nativeStorage] Preferences.remove failed:', e);
      }
    }
  },

  async clear(): Promise<void> {
    localStorage.clear();
    if (isNative()) {
      try {
        await Preferences.clear();
      } catch (e) {
        console.warn('[nativeStorage] Preferences.clear failed:', e);
      }
    }
  },
};
