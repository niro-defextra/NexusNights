import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BASE } from '../api';
import { isDesktop, isNative, nativeStorage } from '../native/platform';
import { AVATAR_PRESET_IDS } from './avatar-presets';
import { fileToAvatarDataUrl } from './avatar-image';
import { apiFetch, absoluteApiUrl, getActiveProfileId, getToken, setActiveProfileId, setActiveProviderPrefs, setToken } from './token';
import { setProgressScope } from '../progress';

export type OAuthProviderId = 'discord' | 'google';

export interface WatchLaterItem {
  id: string;
  kind: 'movie' | 'series';
  title: string;
  year?: number | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  rating?: number | null;
  tmdbId?: number | null;
  localId?: string | null;
  addedAt: number;
}

export interface CustomList {
  id: string;
  name: string;
  items: WatchLaterItem[];
  createdAt: number;
  updatedAt: number;
}

export interface Profile {
  id: string;
  name: string;
  bio: string;
  avatar: string | null;
  preferredProviders: string[];
  watchLaterCount: number;
  watchLater?: WatchLaterItem[];
  customLists?: CustomList[];
  createdAt: number;
  updatedAt: number;
}

export interface LinkedProvider {
  provider: OAuthProviderId;
  username: string;
}

export interface Account {
  id: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  providers: LinkedProvider[];
  profiles: Profile[];
  maxProfiles: number;
}

export interface User {
  id: string;
  username: string;
  discriminator: string;
  avatar: string | null;
  globalName: string | null;
  name: string;
}

export type AuthMode = 'account' | 'local' | 'guest';

export interface AuthState {
  user: User | null;
  account: Account | null;
  profiles: Profile[];
  activeProfile: Profile | null;
  watchLater: WatchLaterItem[];
  customLists: CustomList[];
  loading: boolean;
  error: string | null;
  isAdmin: boolean;
  mode: AuthMode;
  providers: Record<OAuthProviderId, boolean>;
  /** Dev/staging only: the server admits account-free room guests. */
  guestAllowed: boolean;
}

export interface ProfilePatch {
  name?: string;
  bio?: string;
  avatar?: string | null;
  preferredProviders?: string[];
}

const AuthContext = createContext<AuthState & {
  login: (provider?: OAuthProviderId, returnTo?: string) => void;
  logout: () => Promise<void>;
  selectProfile: (profileId: string) => void;
  clearActiveProfile: () => void;
  refreshSession: () => Promise<void>;
  refreshAdmin: () => Promise<void>;
  createProfile: (name: string) => Promise<Profile>;
  updateProfile: (profileId: string, patch: ProfilePatch) => Promise<Profile>;
  uploadAvatar: (profileId: string, file: File) => Promise<Profile>;
  deleteProfile: (profileId: string) => Promise<void>;
  addWatchLater: (item: Omit<WatchLaterItem, 'addedAt'>) => Promise<void>;
  removeWatchLater: (itemId: string) => Promise<void>;
  createCustomList: (name: string) => Promise<CustomList | null>;
  renameCustomList: (listId: string, name: string) => Promise<void>;
  deleteCustomList: (listId: string) => Promise<void>;
  addToCustomList: (listId: string, item: Omit<WatchLaterItem, 'addedAt'>) => Promise<void>;
  removeFromCustomList: (listId: string, itemId: string) => Promise<void>;
  updateAccountName: (displayName: string) => Promise<void>;
}>({
  user: null,
  account: null,
  profiles: [],
  activeProfile: null,
  watchLater: [],
  customLists: [],
  loading: true,
  error: null,
  isAdmin: false,
  mode: 'account',
  providers: { discord: false, google: false },
  guestAllowed: false,
  login: () => {},
  logout: async () => {},
  selectProfile: () => {},
  clearActiveProfile: () => {},
  refreshSession: async () => {},
  refreshAdmin: async () => {},
  createProfile: async () => { throw new Error('not_ready'); },
  updateProfile: async () => { throw new Error('not_ready'); },
  uploadAvatar: async () => { throw new Error('not_ready'); },
  deleteProfile: async () => {},
  addWatchLater: async () => {},
  removeWatchLater: async () => {},
  createCustomList: async () => null,
  renameCustomList: async () => {},
  deleteCustomList: async () => {},
  addToCustomList: async () => {},
  removeFromCustomList: async () => {},
  updateAccountName: async () => {},
});

export const useAuth = () => useContext(AuthContext);

const PKCE_KEY = 'nexusnight_pkce_verifier';
const LOCAL_PROFILES_KEY = 'nexusnight_local_profiles_v1';

interface LocalProfile extends Profile {
  watchLater: WatchLaterItem[];
}

function randomProfileId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newVerifier(): string {
  const bytes = new Uint8Array(48);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function makeLocalProfile(name: string, index: number): LocalProfile {
  const now = Date.now();
  return {
    id: randomProfileId(),
    name,
    bio: '',
    avatar: `preset:${AVATAR_PRESET_IDS[index % AVATAR_PRESET_IDS.length]}`,
    preferredProviders: [],
    watchLaterCount: 0,
    watchLater: [],
    customLists: [],
    createdAt: now,
    updatedAt: now,
  };
}

function loadLocalProfiles(): LocalProfile[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PROFILES_KEY) ?? 'null') as LocalProfile[] | null;
    if (Array.isArray(raw) && raw.length) {
      return raw.filter((p) => p && p.id && typeof p.name === 'string').map((p) => ({
        ...p,
        bio: p.bio ?? '',
        avatar: p.avatar ?? 'preset:ember',
        preferredProviders: Array.isArray(p.preferredProviders) ? p.preferredProviders : [],
        watchLater: Array.isArray(p.watchLater) ? p.watchLater : [],
        customLists: Array.isArray(p.customLists) ? p.customLists : [],
        watchLaterCount: Array.isArray(p.watchLater) ? p.watchLater.length : 0,
        createdAt: p.createdAt || Date.now(),
        updatedAt: p.updatedAt || Date.now(),
      }));
    }
  } catch {
    /* corrupted local data → start clean */
  }
  const seeded = [makeLocalProfile('Viewer', 0)];
  saveLocalProfiles(seeded);
  return seeded;
}

function saveLocalProfiles(profiles: LocalProfile[]): void {
  try {
    localStorage.setItem(LOCAL_PROFILES_KEY, JSON.stringify(profiles.map((p) => ({ ...p, watchLaterCount: p.watchLater.length }))));
  } catch {
    /* storage blocked */
  }
}

function toUser(profile: Profile): User {
  return {
    id: profile.id,
    username: profile.name,
    discriminator: '0',
    avatar: profile.avatar,
    globalName: profile.name,
    name: profile.name,
  };
}

function fromMe(data: any): User | null {
  if (!data) return null;
  return {
    id: data.id || data.userId || '',
    username: data.username || data.globalName || 'User',
    discriminator: data.discriminator || '0',
    avatar: data.avatar ?? null,
    globalName: data.globalName ?? data.username ?? null,
    name: data.globalName || data.username || 'User',
  };
}

function friendlyAuthError(code: string): string {
  const map: Record<string, string> = {
    state_mismatch: 'The sign-in link expired or cookies were blocked. Please try again.',
    invalid_state: 'The sign-in link is no longer valid. Please start again.',
    oauth_failed: 'The provider could not complete sign-in. Please try again.',
    discord_not_configured: 'Discord sign-in is not configured on this server yet.',
    google_not_configured: 'Google sign-in is not configured on this server yet.',
    invalid_challenge: 'The app could not start a secure sign-in. Please update and try again.',
  };
  return map[code] || 'Sign-in did not complete. Please try again.';
}

/** A Discord Activity is account-free and uses its own Discord session. */
function inDiscordActivity(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hostname.endsWith('.discordsays.com') ||
    new URLSearchParams(window.location.search).has('frame_id') ||
    window.location.hash.startsWith('#/discord')
  );
}

/** Is the current URL a watch-party invite? */
export function hasRoomInvite(): boolean {
  if (typeof window === 'undefined') return false;
  const search = new URLSearchParams(window.location.search);
  const hash = window.location.hash;
  const q = hash.indexOf('?');
  const hashSearch = q !== -1 ? new URLSearchParams(hash.slice(q + 1)) : null;
  return ['room', 'invite'].some((k) => search.has(k) || !!hashSearch?.has(k));
}

const AUTH_RETURN_KEY = 'nexusnight_auth_return';

/** The destination a fresh sign-in should come back to (invite links, deep links). */
export function currentAuthReturn(): string {
  if (typeof window === 'undefined') return '/#/profiles';
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/**
 * Read and clear the saved post-sign-in destination. Used after profile
 * selection, which otherwise always lands on the home page.
 */
export function takeAuthReturn(): string | null {
  try {
    const ret = sessionStorage.getItem(AUTH_RETURN_KEY);
    sessionStorage.removeItem(AUTH_RETURN_KEY);
    if (ret && ret.startsWith('/') && !ret.startsWith('//') && ret.length < 300) return ret;
  } catch { /* storage blocked */ }
  return null;
}

let externalAuthHandler: ((payload: { code?: string; token?: string }) => void) | null = null;
export const handleExternalAuth = (payload: { code?: string; token?: string }) => {
  externalAuthHandler?.(payload);
};
export const handleExternalToken = (token: string) => handleExternalAuth({ token });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfile, setActiveProfile] = useState<Profile | null>(null);
  const [watchLater, setWatchLater] = useState<WatchLaterItem[]>([]);
  const [customLists, setCustomLists] = useState<CustomList[]>([]);
  const [legacyUser, setLegacyUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [mode, setMode] = useState<AuthMode>('account');
  const [providers, setProviders] = useState<Record<OAuthProviderId, boolean>>({ discord: false, google: false });
  const [guestAllowed, setGuestAllowed] = useState(false);

  const profilesRef = useRef<Profile[]>(profiles);
  const activeRef = useRef<Profile | null>(activeProfile);
  const modeRef = useRef<AuthMode>(mode);
  profilesRef.current = profiles;
  activeRef.current = activeProfile;
  modeRef.current = mode;

  const refreshAdmin = useCallback(async () => {
    try {
      const adminToken = await nativeStorage.get('nexusnight_admin_token');
      const res = await apiFetch(`${BASE}/api/auth/is-admin`, {
        headers: adminToken ? { 'x-admin-token': adminToken } : undefined,
      });
      const data = res.ok ? await res.json() : { isAdmin: false };
      setIsAdmin(!!data.isAdmin);
    } catch {
      setIsAdmin(false);
    }
  }, []);

  const loadSession = useCallback(async (keepActive = false) => {
    // Public capability flags. These also decide whether an unauthenticated
    // visitor may enter a room as a guest (local/staging only).
    let guestRooms = false;
    try {
      const cfgRes = await apiFetch(`${BASE}/api/config`);
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        guestRooms = !!cfg.guestAllowed;
        setGuestAllowed(guestRooms);
      }
    } catch { /* older servers simply do not offer guest rooms */ }

    try {
      const res = await apiFetch(`${BASE}/api/auth/session`);
      if (!res.ok) throw new Error('session_unavailable');
      const data = await res.json();
      setProviders({
        discord: !!data.providers?.discord,
        google: !!data.providers?.google,
      });
      if (!data.authenticated || !data.account) {
        setAccount(null);
        setProfiles([]);
        setActiveProfile(null);
        setWatchLater([]);
        setCustomLists([]);
        setLegacyUser(null);
        setMode(guestRooms && !isNative() && hasRoomInvite() ? 'guest' : 'account');
        return;
      }
      setAccount(data.account);
      setProfiles(data.account.profiles);
      setLegacyUser(null);
      setMode('account');
      if (keepActive) {
        const current = activeRef.current;
        const next = current ? data.account.profiles.find((p: Profile) => p.id === current.id) : null;
        setActiveProfile(next ?? null);
      } else {
        setActiveProfile(null);
        setWatchLater([]);
        setCustomLists([]);
      }
    } catch {
      setAccount(null);
      setProfiles([]);
      setMode(guestRooms && !isNative() && hasRoomInvite() ? 'guest' : 'account');
    }
  }, []);

  const loadWatchLater = useCallback(async (profileId: string) => {
    const profile = profilesRef.current.find((p) => p.id === profileId);
    if (!profile) return;
    if (modeRef.current === 'account') {
      try {
        const [wlRes, listsRes] = await Promise.all([
          apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profileId)}/watch-later`),
          apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profileId)}/lists`),
        ]);
        if (wlRes.ok) {
          const data = await wlRes.json();
          setWatchLater(Array.isArray(data.items) ? data.items : []);
        }
        if (listsRes.ok) {
          const data = await listsRes.json();
          setCustomLists(Array.isArray(data.lists) ? data.lists : []);
        }
      } catch {
        /* keep whatever is shown */
      }
      return;
    }
    setWatchLater(profile.watchLater ?? []);
    setCustomLists(profile.customLists ?? []);
  }, []);

  const selectProfile = useCallback((profileId: string) => {
    const profile = profilesRef.current.find((p) => p.id === profileId);
    if (!profile) return;
    setActiveProfileId(profile.id);
    setActiveProviderPrefs(profile.preferredProviders);
    setActiveProfile(profile);
    setProgressScope(`profile-${profile.id}`, {
      token: getToken(),
      profileId: profile.id,
      server: modeRef.current === 'account',
    });
    void loadWatchLater(profile.id);
  }, [loadWatchLater]);

  const clearActiveProfile = useCallback(() => {
    setActiveProfileId(null);
    setActiveProviderPrefs(null);
    setActiveProfile(null);
    setWatchLater([]);
    setCustomLists([]);
    setProgressScope(null);
  }, []);

  const exchangeMobileCode = useCallback(async (code: string) => {
    const verifier = localStorage.getItem(PKCE_KEY);
    if (!verifier) {
      setError('The sign-in session expired. Please try again.');
      return;
    }
    try {
      const res = await apiFetch(`${BASE}/api/auth/mobile/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, verifier }),
      });
      if (!res.ok) throw new Error('exchange_failed');
      const data = await res.json();
      setToken(data.token);
      localStorage.removeItem(PKCE_KEY);
      setAccount(data.account);
      setProfiles(data.account.profiles);
      setActiveProfile(null);
      setWatchLater([]);
      setLegacyUser(null);
      setError(null);
      window.location.hash = '#/profiles';
    } catch {
      setError('The sign-in handoff failed. Please try again.');
    }
  }, []);

  const acceptToken = useCallback(async (token: string) => {
    setToken(token);
    try {
      const res = await apiFetch(`${BASE}/api/auth/me`);
      if (!res.ok) throw new Error('bad_token');
      const data = await res.json();
      if (data.account) {
        setAccount(data.account);
        setProfiles(data.account.profiles);
        setActiveProfile(null);
        setWatchLater([]);
        setLegacyUser(null);
        setError(null);
        window.location.hash = '#/profiles';
        return;
      }
      const user = fromMe(data);
      setLegacyUser(user);
      setProgressScope('discord-activity', { token, server: true });
    } catch {
      setToken(null);
      setError('Authentication failed. Please try again.');
    }
  }, []);

  // Register the deep-link handler once.
  useEffect(() => {
    externalAuthHandler = ({ code, token }) => {
      if (code) void exchangeMobileCode(code);
      else if (token) void acceptToken(token);
    };
    return () => {
      externalAuthHandler = null;
    };
  }, [acceptToken, exchangeMobileCode]);

  // Read ?auth_error= from OAuth failures without trapping it in the URL.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('auth_error');
    if (!code) return;
    setError(friendlyAuthError(code));
    params.delete('auth_error');
    const rest = params.toString();
    window.history.replaceState({}, document.title, `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  }, []);

  // Initial session / local profile load.
  useEffect(() => {
    if (isDesktop()) {
      setProfiles(loadLocalProfiles());
      setMode('local');
      setLoading(false);
      return;
    }

    if (inDiscordActivity()) {
      setMode('guest');
      setLoading(false);
      return;
    }

    // The website no longer stores the session JWT in localStorage.
    if (!isNative()) setToken(null);
    void loadSession().finally(() => setLoading(false));
  }, [loadSession]);

  // Admin status for both account users and token-only admins.
  useEffect(() => {
    if (isDesktop()) return;
    void refreshAdmin();
  }, [refreshAdmin, account?.id]);

  const login = useCallback(async (provider: OAuthProviderId = 'discord', returnTo?: string) => {
    setError(null);
    if (isDesktop()) return;
    try {
      if (returnTo) {
        try { sessionStorage.setItem(AUTH_RETURN_KEY, returnTo); } catch { /* storage blocked */ }
      }
      if (isNative()) {
        const verifier = newVerifier();
        const challenge = await challengeFor(verifier);
        localStorage.setItem(PKCE_KEY, verifier);
        const url = absoluteApiUrl(`/api/auth/${provider}?platform=android&challenge=${encodeURIComponent(challenge)}`);
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url, presentationStyle: 'popover' });
        return;
      }
      const ret = returnTo ? `?return=${encodeURIComponent(returnTo)}` : '';
      window.location.href = `${BASE}/api/auth/${provider}${ret}`;
    } catch {
      setError('Could not open the sign-in page. Please try again.');
    }
  }, []);

  const logout = useCallback(async () => {
    if (modeRef.current === 'local') {
      clearActiveProfile();
      window.location.hash = '#/profiles';
      return;
    }
    try {
      await apiFetch(`${BASE}/api/auth/logout`, { method: 'POST' });
    } catch {
      /* clear locally regardless */
    }
    setToken(null);
    setAccount(null);
    setProfiles([]);
    setLegacyUser(null);
    setWatchLater([]);
    clearActiveProfile();
    window.location.hash = '#/welcome';
  }, [clearActiveProfile]);

  const createProfile = useCallback(async (name: string): Promise<Profile> => {
    const clean = name.trim().slice(0, 24);
    if (!clean) throw new Error('invalid_name');

    if (modeRef.current === 'local') {
      const current = profilesRef.current;
      if (current.length >= 2) throw new Error('profile_limit');
      const created = makeLocalProfile(clean, current.length);
      const next = [...current, created];
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      return created;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: clean }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'profile_failed');
    }
    const data = await res.json();
    setAccount(data.account);
    setProfiles(data.account.profiles);
    return data.profile;
  }, []);

  const updateProfile = useCallback(async (profileId: string, patch: ProfilePatch): Promise<Profile> => {
    if (modeRef.current === 'local') {
      let updated: Profile | null = null;
      const next = profilesRef.current.map((p) => {
        if (p.id !== profileId) return p;
        updated = {
          ...p,
          ...patch,
          avatar: patch.avatar !== undefined ? patch.avatar : p.avatar,
          updatedAt: Date.now(),
        };
        return updated;
      });
      if (!updated) throw new Error('profile_not_found');
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      if (activeRef.current?.id === profileId) {
        setActiveProfile(updated);
        setActiveProviderPrefs((updated as Profile).preferredProviders);
      }
      return updated;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profileId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'profile_update_failed');
    }
    const data = await res.json();
    const updated = data.profile as Profile;
    setProfiles((prev) => prev.map((p) => (p.id === profileId ? { ...updated, watchLater: p.watchLater, watchLaterCount: p.watchLaterCount ?? updated.watchLaterCount } : p)));
    setAccount((prev) => prev ? { ...prev, profiles: prev.profiles.map((p) => (p.id === profileId ? { ...p, ...updated } : p)) } : prev);
    if (activeRef.current?.id === profileId) {
      setActiveProfile((prev) => prev ? { ...prev, ...updated } : { ...updated });
      if (patch.preferredProviders !== undefined) setActiveProviderPrefs(patch.preferredProviders);
    }
    return updated;
  }, []);

  const uploadAvatar = useCallback(async (profileId: string, file: File): Promise<Profile> => {
    const dataUrl = await fileToAvatarDataUrl(file);
    if (modeRef.current === 'local') {
      return updateProfile(profileId, { avatar: dataUrl });
    }
    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profileId)}/avatar`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'avatar_upload_failed');
    }
    const data = await res.json();
    const updated = data.profile as Profile;
    setProfiles((prev) => prev.map((p) => (p.id === profileId ? { ...p, ...updated } : p)));
    setAccount((prev) => prev ? { ...prev, profiles: prev.profiles.map((p) => (p.id === profileId ? { ...p, ...updated } : p)) } : prev);
    if (activeRef.current?.id === profileId) setActiveProfile((prev) => prev ? { ...prev, ...updated } : updated);
    return updated;
  }, [updateProfile]);

  const deleteProfile = useCallback(async (profileId: string): Promise<void> => {
    if (modeRef.current === 'local') {
      const current = profilesRef.current;
      if (current.length <= 1) throw new Error('last_profile');
      const next = current.filter((p) => p.id !== profileId);
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      if (activeRef.current?.id === profileId) clearActiveProfile();
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'delete_failed');
    }
    const data = await res.json();
    setAccount(data.account);
    setProfiles(data.account.profiles);
    if (activeRef.current?.id === profileId) clearActiveProfile();
  }, [clearActiveProfile]);

  const addWatchLater = useCallback(async (item: Omit<WatchLaterItem, 'addedAt'>): Promise<void> => {
    const profile = activeRef.current;
    if (!profile) return;

    if (modeRef.current === 'local') {
      const entry: WatchLaterItem = { ...item, addedAt: Date.now() };
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        const items = [entry, ...(p.watchLater ?? []).filter((x) => x.id !== entry.id)].slice(0, 120);
        return { ...p, watchLater: items, watchLaterCount: items.length, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setActiveProfile((prev) => prev ? { ...prev, watchLater: [entry, ...(prev.watchLater ?? []).filter((x) => x.id !== entry.id)], watchLaterCount: Math.min(120, (prev.watchLater?.length ?? 0) + 1) } : prev);
      setWatchLater((prev) => [entry, ...prev.filter((x) => x.id !== entry.id)]);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/watch-later`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item }),
    });
    if (!res.ok) return;
    const data = await res.json();
    setWatchLater(Array.isArray(data.items) ? data.items : []);
    setProfiles((prev) => prev.map((p) => p.id === profile.id ? { ...p, watchLaterCount: data.items.length } : p));
    setActiveProfile((prev) => prev?.id === profile.id ? { ...prev, watchLaterCount: data.items.length } : prev);
  }, []);

  const removeWatchLater = useCallback(async (itemId: string): Promise<void> => {
    const profile = activeRef.current;
    if (!profile) return;

    if (modeRef.current === 'local') {
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        const items = (p.watchLater ?? []).filter((x) => x.id !== itemId);
        return { ...p, watchLater: items, watchLaterCount: items.length, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setWatchLater((prev) => prev.filter((x) => x.id !== itemId));
      setActiveProfile((prev) => prev ? { ...prev, watchLater: (prev.watchLater ?? []).filter((x) => x.id !== itemId), watchLaterCount: Math.max(0, (prev.watchLaterCount ?? 1) - 1) } : prev);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/watch-later/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    setWatchLater(items);
    setProfiles((prev) => prev.map((p) => p.id === profile.id ? { ...p, watchLaterCount: items.length } : p));
    setActiveProfile((prev) => prev?.id === profile.id ? { ...prev, watchLaterCount: items.length } : prev);
  }, []);

  const createCustomList = useCallback(async (name: string): Promise<CustomList | null> => {
    const profile = activeRef.current;
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!profile || !clean) return null;

    if (modeRef.current === 'local') {
      const created: CustomList = { id: randomProfileId().slice(0, 12), name: clean, items: [], createdAt: Date.now(), updatedAt: Date.now() };
      let nextLists: CustomList[] = [];
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        nextLists = [...(p.customLists ?? []), created].slice(0, 12);
        return { ...p, customLists: nextLists, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setCustomLists(nextLists);
      return created;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/lists`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: clean }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data.lists)) setCustomLists(data.lists);
    return data.list ?? null;
  }, []);

  const renameCustomList = useCallback(async (listId: string, name: string): Promise<void> => {
    const profile = activeRef.current;
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!profile || !clean) return;

    if (modeRef.current === 'local') {
      let nextLists: CustomList[] = [];
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        nextLists = (p.customLists ?? []).map((l) => (l.id === listId ? { ...l, name: clean, updatedAt: Date.now() } : l));
        return { ...p, customLists: nextLists, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setCustomLists(nextLists);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/lists/${encodeURIComponent(listId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: clean }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.lists)) setCustomLists(data.lists);
  }, []);

  const deleteCustomList = useCallback(async (listId: string): Promise<void> => {
    const profile = activeRef.current;
    if (!profile) return;

    if (modeRef.current === 'local') {
      let nextLists: CustomList[] = [];
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        nextLists = (p.customLists ?? []).filter((l) => l.id !== listId);
        return { ...p, customLists: nextLists, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setCustomLists(nextLists);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/lists/${encodeURIComponent(listId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.lists)) setCustomLists(data.lists);
  }, []);

  const addToCustomList = useCallback(async (listId: string, item: Omit<WatchLaterItem, 'addedAt'>): Promise<void> => {
    const profile = activeRef.current;
    if (!profile) return;

    if (modeRef.current === 'local') {
      const entry: WatchLaterItem = { ...item, addedAt: Date.now() };
      let nextLists: CustomList[] = [];
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        nextLists = (p.customLists ?? []).map((l) =>
          l.id === listId
            ? { ...l, items: [entry, ...l.items.filter((x) => x.id !== entry.id)].slice(0, 100), updatedAt: Date.now() }
            : l,
        );
        return { ...p, customLists: nextLists, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setCustomLists(nextLists);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/lists/${encodeURIComponent(listId)}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ item }),
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.lists)) setCustomLists(data.lists);
  }, []);

  const removeFromCustomList = useCallback(async (listId: string, itemId: string): Promise<void> => {
    const profile = activeRef.current;
    if (!profile) return;

    if (modeRef.current === 'local') {
      let nextLists: CustomList[] = [];
      const next = profilesRef.current.map((p) => {
        if (p.id !== profile.id) return p;
        nextLists = (p.customLists ?? []).map((l) =>
          l.id === listId ? { ...l, items: l.items.filter((x) => x.id !== itemId), updatedAt: Date.now() } : l,
        );
        return { ...p, customLists: nextLists, updatedAt: Date.now() };
      });
      setProfiles(next);
      saveLocalProfiles(next as LocalProfile[]);
      setCustomLists(nextLists);
      return;
    }

    const res = await apiFetch(`${BASE}/api/account/profiles/${encodeURIComponent(profile.id)}/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.lists)) setCustomLists(data.lists);
  }, []);

  const updateAccountName = useCallback(async (displayName: string): Promise<void> => {
    if (modeRef.current !== 'account') return;
    const res = await apiFetch(`${BASE}/api/account`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName }),
    });
    if (!res.ok) throw new Error('account_update_failed');
    const data = await res.json();
    setAccount(data.account);
  }, []);

  const refreshSession = useCallback(async () => {
    await loadSession(true);
  }, [loadSession]);

  const user = useMemo(() => activeProfile ? toUser(activeProfile) : legacyUser, [activeProfile, legacyUser]);

  const value = useMemo<AuthState & {
    login: (provider?: OAuthProviderId, returnTo?: string) => void;
    logout: () => Promise<void>;
    selectProfile: (profileId: string) => void;
    clearActiveProfile: () => void;
    refreshSession: () => Promise<void>;
    refreshAdmin: () => Promise<void>;
    createProfile: (name: string) => Promise<Profile>;
    updateProfile: (profileId: string, patch: ProfilePatch) => Promise<Profile>;
    uploadAvatar: (profileId: string, file: File) => Promise<Profile>;
    deleteProfile: (profileId: string) => Promise<void>;
    addWatchLater: (item: Omit<WatchLaterItem, 'addedAt'>) => Promise<void>;
    removeWatchLater: (itemId: string) => Promise<void>;
    createCustomList: (name: string) => Promise<CustomList | null>;
    renameCustomList: (listId: string, name: string) => Promise<void>;
    deleteCustomList: (listId: string) => Promise<void>;
    addToCustomList: (listId: string, item: Omit<WatchLaterItem, 'addedAt'>) => Promise<void>;
    removeFromCustomList: (listId: string, itemId: string) => Promise<void>;
    updateAccountName: (displayName: string) => Promise<void>;
  }>(() => ({
    user,
    account,
    profiles,
    activeProfile,
    watchLater,
    customLists,
    loading,
    error,
    isAdmin,
    mode,
    providers,
    guestAllowed,
    login: (provider, returnTo) => { void login(provider, returnTo); },
    logout,
    selectProfile,
    clearActiveProfile,
    refreshSession,
    refreshAdmin,
    createProfile,
    updateProfile,
    uploadAvatar,
    deleteProfile,
    addWatchLater,
    removeWatchLater,
    createCustomList,
    renameCustomList,
    deleteCustomList,
    addToCustomList,
    removeFromCustomList,
    updateAccountName,
  }), [user, account, profiles, activeProfile, watchLater, customLists, loading, error, isAdmin, mode, providers, guestAllowed, login, logout, selectProfile, clearActiveProfile, refreshSession, refreshAdmin, createProfile, updateProfile, uploadAvatar, deleteProfile, addWatchLater, removeWatchLater, createCustomList, renameCustomList, deleteCustomList, addToCustomList, removeFromCustomList, updateAccountName]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Legacy helper used by room APIs; the website authenticates via cookie. */
export const getAuthToken = (): string | null => getToken();

/** Active profile id (used by non-React API helpers). */
export const getProfileId = (): string | null => getActiveProfileId();
