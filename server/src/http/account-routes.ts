import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Config } from '../config';
import type { SessionManager } from '../auth/session';
import { sessionFromRequest } from '../auth/http-session';
import {
  MAX_ACCOUNT_PROFILES,
  type Account,
  type AccountStore,
  type UserProfile,
  type WatchLaterItem,
} from '../auth/account-store';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

const AVATAR_URL_RE = /^\/api\/account\/avatars\/([a-f0-9]{16}-[a-f0-9]{12}\.(?:png|jpg|webp))$/;
const AVATAR_FILE_RE = /^[a-f0-9]{16}-[a-f0-9]{12}\.(?:png|jpg|webp)$/;
const MAX_AVATAR_BYTES = 1_200_000;

function publicProfile(profile: UserProfile) {
  return {
    id: profile.id,
    name: profile.name,
    bio: profile.bio,
    avatar: profile.avatar,
    preferredProviders: profile.preferredProviders,
    watchLaterCount: profile.watchLater.length,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function publicAccount(account: Account) {
  return {
    id: account.id,
    email: account.email,
    emailVerified: account.emailVerified,
    displayName: account.displayName,
    providers: account.providers.map((p) => ({ provider: p.provider, username: p.username })),
    profiles: account.profiles.map(publicProfile),
    maxProfiles: MAX_ACCOUNT_PROFILES,
  };
}

function cleanWatchLater(raw: unknown): WatchLaterItem | null {
  const input = (raw ?? {}) as Record<string, unknown>;
  const id = String(input.id ?? '').trim().slice(0, 160);
  const title = String(input.title ?? '').trim().slice(0, 200);
  if (!id || !title) return null;

  const safeUrl = (value: unknown): string | null => {
    const url = String(value ?? '').trim();
    if (!url || url.length > 700) return null;
    return /^(https?:\/\/|\/)/i.test(url) ? url : null;
  };

  const year = Number(input.year);
  const rating = Number(input.rating);
  const tmdbId = Number(input.tmdbId);
  const localId = String(input.localId ?? '').trim().slice(0, 80);

  return {
    id,
    kind: input.kind === 'series' ? 'series' : 'movie',
    title,
    year: Number.isFinite(year) && year > 1800 && year < 2200 ? Math.round(year) : null,
    posterUrl: safeUrl(input.posterUrl),
    backdropUrl: safeUrl(input.backdropUrl),
    rating: Number.isFinite(rating) ? Math.max(0, Math.min(10, rating)) : null,
    tmdbId: Number.isFinite(tmdbId) && tmdbId > 0 ? Math.round(tmdbId) : null,
    localId: localId || null,
    addedAt: Date.now(),
  };
}

function decodeAvatar(dataUrl: unknown): { bytes: Buffer; ext: 'png' | 'jpg' | 'webp' } | null {
  const raw = String(dataUrl ?? '');
  const match = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  let bytes: Buffer;
  try {
    bytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  } catch {
    return null;
  }
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) return null;

  const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp =
    bytes.length > 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP';

  if (mime === 'png' && !isPng) return null;
  if ((mime === 'jpeg' || mime === 'jpg') && !isJpeg) return null;
  if (mime === 'webp' && !isWebp) return null;
  if (!isPng && !isJpeg && !isWebp) return null;

  return { bytes, ext: isPng ? 'png' : isJpeg ? 'jpg' : 'webp' };
}

async function removeOldAvatar(accounts: AccountStore, avatar: string | null): Promise<void> {
  const match = avatar ? AVATAR_URL_RE.exec(avatar) : null;
  if (!match) return;
  const file = path.join(accounts.avatarsDir, match[1]);
  if (!path.resolve(file).startsWith(path.resolve(accounts.avatarsDir) + path.sep)) return;
  await fs.unlink(file).catch(() => {});
}

/**
 * Website / Android account, profile and watch-later API.
 *
 * Every mutation is authorised against the account resolved from the session
 * cookie (web) or bearer token (Android); a profile id from a header is only
 * ever accepted when it belongs to that account.
 */
export function createAccountRoutes(
  accounts: AccountStore,
  sessions: SessionManager,
  cfg: Config,
): express.Router {
  const router = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });

  // Public profile avatars. Filenames are unguessable and immutable.
  router.get('/avatars/:file', (req, res) => {
    const file = req.params.file;
    if (!AVATAR_FILE_RE.test(file)) return res.status(404).end();
    const abs = path.join(accounts.avatarsDir, file);
    if (!path.resolve(abs).startsWith(path.resolve(accounts.avatarsDir) + path.sep)) return res.status(404).end();
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(abs, { maxAge: '30d', immutable: true }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  const requireAccount = (req: Request, res: Response, next: NextFunction) => {
    const session = sessionFromRequest(req, sessions);
    if (!session?.accountId) return res.status(401).json({ error: 'unauthorized' });
    const account = accounts.getAccount(session.accountId);
    if (!account) return res.status(401).json({ error: 'unauthorized' });
    (req as Request & { account?: Account }).account = account;
    (req as Request & { profileId?: string }).profileId = session.profileId;
    next();
  };

  router.get('/', requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const selected = String(req.get('x-profile-id') || '').trim();
    res.set('Cache-Control', 'no-store').json({
      account: publicAccount(account),
      activeProfileId: account.profiles.some((p) => p.id === selected) ? selected : null,
    });
  });

  router.patch('/', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const displayName = String(req.body?.displayName ?? '').trim();
    if (!displayName) return res.status(400).json({ error: 'invalid_name' });
    accounts.updateAccount(account.id, { displayName });
    res.json({ account: publicAccount(account) });
  });

  router.post('/profiles', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ error: 'invalid_name' });
    try {
      const profile = accounts.createProfile(account.id, { name });
      res.status(201).json({ profile: publicProfile(profile), account: publicAccount(account) });
    } catch (error) {
      const code = (error as Error).message;
      if (code === 'profile_limit') return res.status(409).json({ error: 'profile_limit', maxProfiles: MAX_ACCOUNT_PROFILES });
      return res.status(404).json({ error: 'account_not_found' });
    }
  });

  router.get('/profiles/:id', requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    res.set('Cache-Control', 'no-store').json({ profile: { ...publicProfile(profile), watchLater: profile.watchLater } });
  });

  router.patch('/profiles/:id', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: {
      name?: string;
      bio?: string;
      avatar?: string | null;
      preferredProviders?: string[];
    } = {};

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return res.status(400).json({ error: 'invalid_name' });
      patch.name = name;
    }
    if (body.bio !== undefined) patch.bio = String(body.bio);
    if (body.avatar !== undefined) {
      const avatar = String(body.avatar ?? '').trim();
      if (avatar && !/^(preset:[a-z]{2,20}|\/api\/account\/avatars\/[a-f0-9]{16}-[a-f0-9]{12}\.(?:png|jpg|webp))$/.test(avatar)) {
        return res.status(400).json({ error: 'invalid_avatar' });
      }
      patch.avatar = avatar || null;
    }
    if (body.preferredProviders !== undefined) {
      if (!Array.isArray(body.preferredProviders)) return res.status(400).json({ error: 'invalid_providers' });
      patch.preferredProviders = body.preferredProviders.map(String);
    }

    const previousAvatar = profile.avatar;
    const updated = accounts.updateProfile(account.id, profile.id, patch);
    if (!updated) return res.status(404).json({ error: 'profile_not_found' });
    if (body.avatar !== undefined && updated.avatar !== previousAvatar) {
      // Best effort: old avatar may already be gone.
      void removeOldAvatar(accounts, previousAvatar);
    }
    res.json({ profile: publicProfile(updated) });
  });

  router.delete('/profiles/:id', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const result = accounts.deleteProfile(account.id, profile.id);
    if (!result.ok) return res.status(409).json({ error: 'last_profile' });
    void removeOldAvatar(accounts, profile.avatar);
    res.json({ ok: true, activeProfileId: result.activeProfileId, account: publicAccount(account) });
  });

  router.post('/profiles/:id/avatar', limiter, requireAccount, express.json({ limit: '2mb' }), wrap(async (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });

    const decoded = decodeAvatar(req.body?.dataUrl);
    if (!decoded) return res.status(400).json({ error: 'invalid_image', maxBytes: MAX_AVATAR_BYTES });

    await fs.mkdir(accounts.avatarsDir, { recursive: true });
    const hash = crypto.createHash('sha256').update(decoded.bytes).digest('hex').slice(0, 12);
    const filename = `${profile.id}-${hash}.${decoded.ext}`;
    const abs = path.join(accounts.avatarsDir, filename);
    await fs.writeFile(abs, decoded.bytes);

    const previous = profile.avatar;
    const updated = accounts.setProfileAvatar(account.id, profile.id, `/api/account/avatars/${filename}`);
    if (!updated) return res.status(404).json({ error: 'profile_not_found' });
    if (previous !== updated.avatar) void removeOldAvatar(accounts, previous);
    res.json({ profile: publicProfile(updated) });
  }));

  router.delete('/profiles/:id/avatar', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const previous = profile.avatar;
    const updated = accounts.setProfileAvatar(account.id, profile.id, `preset:${profile.preferredProviders.length % 2 ? 'gilt' : 'ember'}`);
    void removeOldAvatar(accounts, previous);
    res.json({ profile: updated ? publicProfile(updated) : null });
  });

  // ── Watch later ──────────────────────────────────────────────────────────
  router.get('/profiles/:id/watch-later', requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    res.set('Cache-Control', 'no-store').json({ items: profile.watchLater });
  });

  router.post('/profiles/:id/watch-later', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const item = cleanWatchLater(req.body?.item ?? req.body);
    if (!item) return res.status(400).json({ error: 'invalid_item' });
    const items = accounts.addWatchLater(account.id, profile.id, item);
    if (!items) return res.status(404).json({ error: 'profile_not_found' });
    res.status(201).json({ items });
  });

  router.delete('/profiles/:id/watch-later/:itemId', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const items = accounts.removeWatchLater(account.id, profile.id, req.params.itemId);
    if (!items) return res.status(404).json({ error: 'profile_not_found' });
    res.json({ items });
  });

  // ── Custom lists ─────────────────────────────────────────────────────────
  router.get('/profiles/:id/lists', requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    res.set('Cache-Control', 'no-store').json({ lists: profile.customLists ?? [] });
  });

  router.post('/profiles/:id/lists', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    try {
      const list = accounts.createCustomList(account.id, profile.id, String(req.body?.name ?? ''));
      res.status(201).json({ list, lists: profile.customLists ?? [] });
    } catch (err) {
      const code = (err as Error).message;
      if (code === 'list_limit') return res.status(409).json({ error: 'list_limit' });
      return res.status(400).json({ error: 'invalid_name' });
    }
  });

  router.patch('/profiles/:id/lists/:listId', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const list = accounts.renameCustomList(account.id, profile.id, req.params.listId, String(req.body?.name ?? ''));
    if (!list) return res.status(400).json({ error: 'invalid_list_or_name' });
    res.json({ list, lists: profile.customLists ?? [] });
  });

  router.delete('/profiles/:id/lists/:listId', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const lists = accounts.deleteCustomList(account.id, profile.id, req.params.listId);
    res.json({ lists: lists ?? [] });
  });

  router.post('/profiles/:id/lists/:listId/items', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const item = cleanWatchLater(req.body?.item ?? req.body);
    if (!item) return res.status(400).json({ error: 'invalid_item' });
    const lists = accounts.addCustomListItem(account.id, profile.id, req.params.listId, item);
    if (!lists) return res.status(404).json({ error: 'list_not_found' });
    res.status(201).json({ lists });
  });

  router.delete('/profiles/:id/lists/:listId/items/:itemId', limiter, requireAccount, (req, res) => {
    const account = (req as Request & { account: Account }).account;
    const profile = accounts.getProfile(account, req.params.id);
    if (!profile) return res.status(404).json({ error: 'profile_not_found' });
    const lists = accounts.removeCustomListItem(account.id, profile.id, req.params.listId, req.params.itemId);
    if (!lists) return res.status(404).json({ error: 'list_not_found' });
    res.json({ lists });
  });

  return router;
}
