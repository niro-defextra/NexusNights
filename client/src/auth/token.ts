import { getApiBaseUrl } from '../native/platform';

const TOKEN_KEY = 'nexusnight_token';
let activeProfileId: string | null = null;
let activeProviderPrefs: string[] = [];

/** Bearer token is only persisted on native Android; the website uses the httpOnly cookie. */
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function getActiveProfileId(): string | null {
  return activeProfileId;
}

export function setActiveProfileId(id: string | null): void {
  activeProfileId = id;
}

/**
 * Desktop/local profiles have no server session, so their provider preference
 * rides along as a header. It is only a ranking hint, never a credential.
 */
export function setActiveProviderPrefs(providers: string[] | null | undefined): void {
  activeProviderPrefs = Array.isArray(providers) ? providers.slice(0, 3) : [];
}

export function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (activeProfileId) headers.set('X-Profile-Id', activeProfileId);
  if (activeProviderPrefs.length) headers.set('X-Preferred-Providers', activeProviderPrefs.join(','));
  return headers;
}

/**
 * All first-party API calls carry the session cookie and, on Android, the
 * bearer token. Profile-scoped endpoints also receive the active profile.
 */
export function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = authHeaders(init.headers);
  return fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });
}

/** Absolute API URL for native OAuth start/callback links. */
export function absoluteApiUrl(path: string): string {
  const base = getApiBaseUrl();
  return `${base || (typeof window !== 'undefined' ? window.location.origin : '')}${path}`;
}
