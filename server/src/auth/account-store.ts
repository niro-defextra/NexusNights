import crypto from 'node:crypto';
import path from 'node:path';
import type { Config } from '../config';
import { readJson, writeJsonAtomic } from '../util/fsx';

export type OAuthProvider = 'google' | 'discord';

export interface LinkedProvider {
  provider: OAuthProvider;
  providerUserId: string;
  username: string;
  email?: string | null;
  linkedAt: number;
}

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

export interface UserProfile {
  id: string;
  name: string;
  bio: string;
  avatar: string | null;
  preferredProviders: string[];
  watchLater: WatchLaterItem[];
  customLists?: CustomList[];
  createdAt: number;
  updatedAt: number;
}

export interface Account {
  id: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  providers: LinkedProvider[];
  profiles: UserProfile[];
  createdAt: number;
  updatedAt: number;
}

const MAX_PROFILES = 2;
const MAX_WATCH_LATER = 120;
const MAX_CUSTOM_LISTS = 12;
const MAX_CUSTOM_LIST_ITEMS = 100;

export const AVATAR_PRESETS = ['ember', 'noir', 'gilt', 'moss', 'tide', 'dusk'] as const;
export type AvatarPreset = (typeof AVATAR_PRESETS)[number];

const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');

function cleanName(value: unknown, fallback = 'Viewer'): string {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return name || fallback;
}

function cleanBio(value: unknown): string {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, 160);
}

function defaultProfileName(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0] || 'Viewer';
  return cleanName(first);
}

/**
 * Persistent account + profile store.
 *
 * OAuth access tokens are never stored. A provider identity is kept only to
 * recognise a returning account; all content lives on the profile so two people
 * sharing one account keep separate history, lists and preferences.
 */
export class AccountStore {
  private accounts = new Map<string, Account>();
  private byProvider = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private dirty = false;
  private loaded = false;
  readonly avatarsDir: string;
  private readonly file: string;

  constructor(private readonly cfg: Config) {
    this.file = path.join(cfg.dataDir, 'accounts.json');
    this.avatarsDir = path.join(cfg.dataDir, 'avatars');
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await import('node:fs/promises')
      .then((fs) => fs.mkdir(this.avatarsDir, { recursive: true }))
      .catch(() => {});
    const raw = await readJson<Account[]>(this.file);
    if (!raw || !Array.isArray(raw)) return;
    for (const account of raw) {
      if (!account?.id || !Array.isArray(account.profiles)) continue;
      this.accounts.set(account.id, account);
      for (const link of account.providers ?? []) {
        this.byProvider.set(this.providerKey(link.provider, link.providerUserId), account.id);
      }
    }
  }

  private providerKey(provider: OAuthProvider, providerUserId: string): string {
    return `${provider}:${providerUserId}`;
  }

  getAccount(id: string): Account | undefined {
    return this.accounts.get(id);
  }

  markChanged(): void {
    this.scheduleSave();
  }

  updateAccount(accountId: string, patch: { displayName?: string; email?: string | null }): Account | undefined {
    const account = this.accounts.get(accountId);
    if (!account) return undefined;
    if (patch.displayName !== undefined) account.displayName = cleanName(patch.displayName, account.displayName);
    if (patch.email !== undefined) {
      const email = String(patch.email ?? '').trim().toLowerCase();
      account.email = email || null;
    }
    account.updatedAt = Date.now();
    this.scheduleSave();
    return account;
  }

  findByProvider(provider: OAuthProvider, providerUserId: string): Account | undefined {
    const id = this.byProvider.get(this.providerKey(provider, providerUserId));
    return id ? this.accounts.get(id) : undefined;
  }

  findByEmail(email: string | null | undefined): Account | undefined {
    const needle = (email ?? '').trim().toLowerCase();
    if (!needle) return undefined;
    for (const account of this.accounts.values()) {
      if (account.email?.toLowerCase() === needle) return account;
    }
    return undefined;
  }

  createAccount(input: {
    email?: string | null;
    emailVerified?: boolean;
    displayName: string;
    provider?: LinkedProvider;
  }): Account {
    const now = Date.now();
    const displayName = cleanName(input.displayName);
    const profile: UserProfile = {
      id: newId(8),
      name: defaultProfileName(displayName),
      bio: '',
      avatar: 'preset:ember',
      preferredProviders: [],
      watchLater: [],
      createdAt: now,
      updatedAt: now,
    };
    const account: Account = {
      id: newId(12),
      email: input.email?.trim().toLowerCase() || null,
      emailVerified: !!input.emailVerified,
      displayName,
      providers: input.provider ? [input.provider] : [],
      profiles: [profile],
      createdAt: now,
      updatedAt: now,
    };
    this.accounts.set(account.id, account);
    if (input.provider) {
      this.byProvider.set(this.providerKey(input.provider.provider, input.provider.providerUserId), account.id);
    }
    this.scheduleSave();
    return account;
  }

  linkProvider(accountId: string, link: LinkedProvider): Account | undefined {
    const account = this.accounts.get(accountId);
    if (!account) return undefined;
    const existing = account.providers.find(
      (p) => p.provider === link.provider && p.providerUserId === link.providerUserId,
    );
    if (existing) {
      existing.username = link.username || existing.username;
      if (link.email) existing.email = link.email;
    } else {
      account.providers.push(link);
      this.byProvider.set(this.providerKey(link.provider, link.providerUserId), account.id);
    }
    account.updatedAt = Date.now();
    this.scheduleSave();
    return account;
  }

  getProfile(account: Account, profileId: string): UserProfile | undefined {
    return account.profiles.find((p) => p.id === profileId);
  }

  createProfile(accountId: string, input: { name: string; avatar?: string | null }): UserProfile {
    const account = this.accounts.get(accountId);
    if (!account) throw new Error('account_not_found');
    if (account.profiles.length >= MAX_PROFILES) throw new Error('profile_limit');
    const now = Date.now();
    const index = account.profiles.length;
    const profile: UserProfile = {
      id: newId(8),
      name: cleanName(input.name, `Profile ${index + 1}`),
      bio: '',
      avatar: input.avatar ?? `preset:${AVATAR_PRESETS[index % AVATAR_PRESETS.length]}`,
      preferredProviders: [],
      watchLater: [],
      createdAt: now,
      updatedAt: now,
    };
    account.profiles.push(profile);
    account.updatedAt = now;
    this.scheduleSave();
    return profile;
  }

  updateProfile(
    accountId: string,
    profileId: string,
    patch: {
      name?: string;
      bio?: string;
      avatar?: string | null;
      preferredProviders?: string[];
    },
  ): UserProfile | undefined {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) return undefined;

    if (patch.name !== undefined) profile.name = cleanName(patch.name, profile.name);
    if (patch.bio !== undefined) profile.bio = cleanBio(patch.bio);
    if (patch.avatar !== undefined) {
      const next = String(patch.avatar ?? '').trim();
      profile.avatar = next === '' ? null : next.slice(0, 240);
    }
    if (patch.preferredProviders !== undefined) {
      profile.preferredProviders = Array.from(
        new Set(
          patch.preferredProviders
            .map((id) => String(id).trim().toLowerCase())
            .filter((id) => /^[a-z0-9-]{2,40}$/.test(id)),
        ),
      ).slice(0, 3);
    }
    profile.updatedAt = Date.now();
    account.updatedAt = profile.updatedAt;
    this.scheduleSave();
    return profile;
  }

  setProfileAvatar(accountId: string, profileId: string, avatar: string | null): UserProfile | undefined {
    return this.updateProfile(accountId, profileId, { avatar });
  }

  deleteProfile(accountId: string, profileId: string): { ok: boolean; activeProfileId?: string } {
    const account = this.accounts.get(accountId);
    if (!account) return { ok: false };
    if (account.profiles.length <= 1) return { ok: false };
    const index = account.profiles.findIndex((p) => p.id === profileId);
    if (index === -1) return { ok: false };
    account.profiles.splice(index, 1);
    account.updatedAt = Date.now();
    this.scheduleSave();
    return { ok: true, activeProfileId: account.profiles[0].id };
  }

  deleteAccount(accountId: string): boolean {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    for (const link of account.providers) {
      this.byProvider.delete(this.providerKey(link.provider, link.providerUserId));
    }
    this.accounts.delete(accountId);
    this.scheduleSave();
    return true;
  }

  addWatchLater(accountId: string, profileId: string, item: WatchLaterItem): WatchLaterItem[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) return null;
    const clean: WatchLaterItem = {
      ...item,
      id: String(item.id).slice(0, 160),
      title: String(item.title).slice(0, 200),
      addedAt: Date.now(),
    };
    profile.watchLater = [clean, ...profile.watchLater.filter((x) => x.id !== clean.id)].slice(0, MAX_WATCH_LATER);
    profile.updatedAt = Date.now();
    account.updatedAt = profile.updatedAt;
    this.scheduleSave();
    return profile.watchLater;
  }

  removeWatchLater(accountId: string, profileId: string, mediaId: string): WatchLaterItem[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) return null;
    profile.watchLater = profile.watchLater.filter((x) => x.id !== mediaId);
    profile.updatedAt = Date.now();
    account.updatedAt = profile.updatedAt;
    this.scheduleSave();
    return profile.watchLater;
  }

  getCustomLists(accountId: string, profileId: string): CustomList[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) return null;
    return profile.customLists ?? [];
  }

  createCustomList(accountId: string, profileId: string, rawName: string): CustomList {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) throw new Error('profile_not_found');
    const lists = profile.customLists ?? [];
    if (lists.length >= MAX_CUSTOM_LISTS) throw new Error('list_limit');
    const name = String(rawName ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) throw new Error('invalid_name');
    const now = Date.now();
    const created: CustomList = {
      id: newId(6),
      name,
      items: [],
      createdAt: now,
      updatedAt: now,
    };
    profile.customLists = [...lists, created];
    profile.updatedAt = now;
    account.updatedAt = now;
    this.scheduleSave();
    return created;
  }

  renameCustomList(accountId: string, profileId: string, listId: string, rawName: string): CustomList | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    const list = profile?.customLists?.find((l) => l.id === listId);
    if (!account || !profile || !list) return null;
    const name = String(rawName ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) return null;
    const now = Date.now();
    list.name = name;
    list.updatedAt = now;
    profile.updatedAt = now;
    account.updatedAt = now;
    this.scheduleSave();
    return list;
  }

  deleteCustomList(accountId: string, profileId: string, listId: string): CustomList[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    if (!account || !profile) return null;
    const lists = profile.customLists ?? [];
    profile.customLists = lists.filter((l) => l.id !== listId);
    profile.updatedAt = Date.now();
    account.updatedAt = profile.updatedAt;
    this.scheduleSave();
    return profile.customLists;
  }

  addCustomListItem(accountId: string, profileId: string, listId: string, item: WatchLaterItem): CustomList[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    const list = profile?.customLists?.find((l) => l.id === listId);
    if (!account || !profile || !list) return null;
    const clean: WatchLaterItem = {
      ...item,
      id: String(item.id).slice(0, 160),
      title: String(item.title).slice(0, 200),
      addedAt: Date.now(),
    };
    list.items = [clean, ...list.items.filter((x) => x.id !== clean.id)].slice(0, MAX_CUSTOM_LIST_ITEMS);
    list.updatedAt = Date.now();
    profile.updatedAt = list.updatedAt;
    account.updatedAt = list.updatedAt;
    this.scheduleSave();
    return profile.customLists!;
  }

  removeCustomListItem(accountId: string, profileId: string, listId: string, mediaId: string): CustomList[] | null {
    const account = this.accounts.get(accountId);
    const profile = account?.profiles.find((p) => p.id === profileId);
    const list = profile?.customLists?.find((l) => l.id === listId);
    if (!account || !profile || !list) return null;
    list.items = list.items.filter((x) => x.id !== mediaId);
    list.updatedAt = Date.now();
    profile.updatedAt = list.updatedAt;
    account.updatedAt = list.updatedAt;
    this.scheduleSave();
    return profile.customLists!;
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch(() => {});
    }, 1200);
    this.timer.unref();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      await writeJsonAtomic(this.file, Array.from(this.accounts.values()));
    } catch (err) {
      this.dirty = true;
      throw err;
    }
  }
}

export const MAX_ACCOUNT_PROFILES = MAX_PROFILES;
