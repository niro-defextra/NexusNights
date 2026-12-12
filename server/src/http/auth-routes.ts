import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { DiscordOAuth, DiscordUser } from '../auth/discord-oauth';
import type { GoogleOAuth, GoogleUser } from '../auth/google-oauth';
import type { AccountStore, Account, LinkedProvider, OAuthProvider } from '../auth/account-store';
import type { SessionManager } from '../auth/session';
import type { Config } from '../config';
import { requireAuth } from '../auth/middleware';
import {
  OAUTH_STATE_COOKIE,
  clearOAuthStateCookie,
  clearSessionCookie,
  cookieValue,
  sessionFromRequest,
  setOAuthStateCookie,
  setSessionCookie,
} from '../auth/http-session';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: express.NextFunction) => {
  fn(req, res).catch(next);
};

/** Constant-time compare so secrets and nonces can't be probed by timing. */
function tokenMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface OAuthState {
  typ: 'oauth';
  p: OAuthProvider;
  n: string;
  plat: 'web' | 'android';
  ch?: string;
  ret?: string;
  ruri?: string;
}

interface MobileCode {
  accountId: string;
  challenge: string;
  exp: number;
}

const MOBILE_CODE_TTL_MS = 120_000;
const MOBILE_CODE_RE = /^[A-Za-z0-9_-]{24,120}$/;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const publicProfile = (profile: Account['profiles'][number]) => ({
  id: profile.id,
  name: profile.name,
  bio: profile.bio,
  avatar: profile.avatar,
  preferredProviders: profile.preferredProviders,
  watchLaterCount: profile.watchLater.length,
  createdAt: profile.createdAt,
  updatedAt: profile.updatedAt,
});

function publicAccount(account: Account) {
  return {
    id: account.id,
    email: account.email,
    emailVerified: account.emailVerified,
    displayName: account.displayName,
    providers: account.providers.map((p) => ({ provider: p.provider, username: p.username })),
    profiles: account.profiles.map(publicProfile),
    maxProfiles: 2,
  };
}

function base64url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

/** Only same-site hash paths are accepted as post-login destinations. */
function safeReturn(value: unknown): string {
  const ret = String(value ?? '').trim();
  if (!ret || !ret.startsWith('/') || ret.startsWith('//') || ret.length > 200) return '/#/profiles';
  return ret;
}

function requestOrigin(req: Request): string {
  const proto = String(req.get('x-forwarded-proto') || (req.secure ? 'https' : 'http')).split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function webBase(req: Request, cfg: Config): string {
  if (cfg.publicUrl) return cfg.publicUrl;
  const explicit = (process.env.CLIENT_URL || '').replace(/\/+$/, '');
  if (explicit) return explicit;
  const host = String(req.get('x-forwarded-host') || req.get('host') || '');
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) return 'http://localhost:5173';
  return requestOrigin(req);
}

function redirectError(req: Request, res: Response, cfg: Config, platform: 'web' | 'android', code: string): void {
  if (platform === 'android') {
    res.redirect(`nexusnight://auth/callback?error=${encodeURIComponent(code)}`);
    return;
  }
  const base = webBase(req, cfg) || requestOrigin(req);
  res.redirect(`${base}/?auth_error=${encodeURIComponent(code)}#/welcome`);
}

function providerCallbackUrl(req: Request, cfg: Config, provider: OAuthProvider): string {
  const configured = provider === 'google' ? cfg.google.redirectUri : cfg.discord.redirectUri;
  if (configured) return configured;
  return `${requestOrigin(req)}/api/auth/${provider}/callback`;
}

function verifiedEmail(provider: OAuthProvider, user: GoogleUser | DiscordUser): string | null {
  if (provider === 'google') {
    const g = user as GoogleUser;
    return g.email_verified && g.email ? g.email.trim().toLowerCase() : null;
  }
  const d = user as DiscordUser;
  return d.verified && d.email ? d.email.trim().toLowerCase() : null;
}

function providerLink(provider: OAuthProvider, user: GoogleUser | DiscordUser, email: string | null): LinkedProvider {
  if (provider === 'google') {
    const g = user as GoogleUser;
    return {
      provider,
      providerUserId: g.sub,
      username: g.name || g.email || 'Google user',
      email,
      linkedAt: Date.now(),
    };
  }
  const d = user as DiscordUser;
  return {
    provider,
    providerUserId: d.id,
    username: d.global_name || d.username,
    email,
    linkedAt: Date.now(),
  };
}

function displayNameFor(provider: OAuthProvider, user: GoogleUser | DiscordUser, email: string | null): string {
  if (provider === 'google') {
    const g = user as GoogleUser;
    return (g.name || g.given_name || g.email?.split('@')[0] || email?.split('@')[0] || 'Viewer').trim();
  }
  const d = user as DiscordUser;
  return (d.global_name || d.username || email?.split('@')[0] || 'Viewer').trim();
}

/**
 * Account authentication routes.
 *
 * Web uses an httpOnly cookie. Android opens the same OAuth page in the system
 * browser and receives a short-lived, single-use code on the custom scheme; the
 * app exchanges that code (with a PKCE verifier) for a bearer session.
 */
export function createAuthRoutes(
  discord: DiscordOAuth,
  google: GoogleOAuth,
  accounts: AccountStore,
  sessions: SessionManager,
  cfg: Config,
): express.Router {
  const router = express.Router();
  const authLimiter = rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false });
  const mobileCodes = new Map<string, MobileCode>();

  const upsertAccount = (provider: OAuthProvider, user: GoogleUser | DiscordUser): Account => {
    const providerUserId = provider === 'google' ? (user as GoogleUser).sub : (user as DiscordUser).id;
    const email = verifiedEmail(provider, user);
    const link = providerLink(provider, user, email);

    let account = accounts.findByProvider(provider, providerUserId);

    // Link identities by verified email. Unverified emails never merge accounts.
    if (!account && email) {
      const byEmail = accounts.findByEmail(email);
      if (byEmail?.emailVerified) account = byEmail;
    }

    if (!account) {
      return accounts.createAccount({
        email,
        emailVerified: !!email,
        displayName: displayNameFor(provider, user, email),
        provider: link,
      });
    }

    accounts.linkProvider(account.id, link);

    // Fill in (or upgrade) the account email only from a provider-verified address.
    if (email && (!account.email || !account.emailVerified)) {
      account.email = email;
      account.emailVerified = true;
      accounts.markChanged();
    }
    return account;
  };

  router.get('/providers', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
      discord: discord.configured,
      google: google.configured,
    });
  });

  const start = (provider: OAuthProvider) => (req: Request, res: Response) => {
    const client = provider === 'google' ? google : discord;
    const platform: 'web' | 'android' = req.query.platform === 'android' ? 'android' : 'web';
    if (!client.configured) {
      redirectError(req, res, cfg, platform, `${provider}_not_configured`);
      return;
    }

    const challenge = platform === 'android' ? String(req.query.challenge || '') : '';
    if (platform === 'android' && !PKCE_CHALLENGE_RE.test(challenge)) {
      redirectError(req, res, cfg, platform, 'invalid_challenge');
      return;
    }

    const nonce = crypto.randomBytes(24).toString('base64url');
    const redirectUri = providerCallbackUrl(req, cfg, provider);
    const state = sessions.signTransient(
      {
        typ: 'oauth',
        p: provider,
        n: nonce,
        plat: platform,
        ...(challenge ? { ch: challenge } : {}),
        ret: safeReturn(req.query.return),
        ruri: redirectUri,
      } satisfies OAuthState,
      '10m',
    );

    setOAuthStateCookie(res, cfg, nonce);
    const url =
      provider === 'google'
        ? google.getAuthUrl({ state, redirectUri })
        : discord.getAuthUrl({ state, scope: 'identify email', redirectUri });
    res.redirect(url);
  };

  router.get('/discord', authLimiter, start('discord'));
  router.get('/google', authLimiter, start('google'));

  const callback = (provider: OAuthProvider) => wrap(async (req: Request, res: Response) => {
    const rawState = String(req.query.state || '');
    let state: OAuthState | null = null;
    try {
      state = sessions.verifyTransient<OAuthState>(rawState);
    } catch {
      state = null;
    }

    const platform: 'web' | 'android' = state?.plat === 'android' ? 'android' : 'web';

    if (!state || state.typ !== 'oauth' || state.p !== provider) {
      redirectError(req, res, cfg, platform, 'invalid_state');
      return;
    }

    const cookieNonce = cookieValue(req, OAUTH_STATE_COOKIE) || '';
    clearOAuthStateCookie(res, cfg);
    if (!cookieNonce || !tokenMatches(cookieNonce, state.n)) {
      // A missing cookie usually means the browser blocked cookies or the link
      // was replayed in another browser. Fail closed.
      redirectError(req, res, cfg, platform, 'state_mismatch');
      return;
    }

    if (req.query.error) {
      redirectError(req, res, cfg, platform, String(req.query.error).slice(0, 80));
      return;
    }

    const code = String(req.query.code || '');
    if (!code) {
      redirectError(req, res, cfg, platform, 'missing_code');
      return;
    }

    try {
      const redirectUri = state.ruri || providerCallbackUrl(req, cfg, provider);
      let user: GoogleUser | DiscordUser;
      if (provider === 'google') {
        const token = await google.exchangeCode(code, redirectUri);
        user = await google.getUser(token.access_token);
      } else {
        const token = await discord.exchangeCode(code, redirectUri);
        user = await discord.getUser(token.access_token);
      }

      const account = upsertAccount(provider, user);

      if (platform === 'android') {
        if (state.ch) {
          const oneTimeCode = base64url(crypto.randomBytes(32));
          mobileCodes.set(base64url(sha256(oneTimeCode)), {
            accountId: account.id,
            challenge: state.ch,
            exp: Date.now() + MOBILE_CODE_TTL_MS,
          });
          res.redirect(`nexusnight://auth/callback?code=${encodeURIComponent(oneTimeCode)}`);
          return;
        }
        // Backwards-compatible direct token handoff for older installed builds.
        const token = sessions.createAccountToken(account);
        res.redirect(`nexusnight://auth/callback?token=${encodeURIComponent(token)}`);
        return;
      }

      setSessionCookie(res, cfg, sessions.createAccountToken(account));
      const target = `${webBase(req, cfg)}${state.ret || '/#/profiles'}`;
      res.redirect(target);
    } catch (error) {
      console.error(`[Auth] ${provider} OAuth callback failed:`, error);
      redirectError(req, res, cfg, platform, 'oauth_failed');
    }
  });

  router.get('/discord/callback', authLimiter, callback('discord'));
  router.get('/google/callback', authLimiter, callback('google'));

  router.post('/mobile/exchange', authLimiter, express.json({ limit: '8kb' }), wrap(async (req, res) => {
    const code = String(req.body?.code || '');
    const verifier = String(req.body?.verifier || '');
    if (!MOBILE_CODE_RE.test(code) || !PKCE_VERIFIER_RE.test(verifier)) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const key = base64url(sha256(code));
    const entry = mobileCodes.get(key);
    mobileCodes.delete(key);
    if (!entry || entry.exp < Date.now()) {
      return res.status(400).json({ error: 'code_expired' });
    }

    const derived = base64url(sha256(verifier));
    if (!tokenMatches(derived, entry.challenge)) {
      return res.status(400).json({ error: 'invalid_verifier' });
    }

    const account = accounts.getAccount(entry.accountId);
    if (!account) return res.status(401).json({ error: 'account_not_found' });

    // Opportunistic cleanup so the map cannot grow without bound.
    for (const [k, v] of mobileCodes) {
      if (v.exp < Date.now()) mobileCodes.delete(k);
    }

    res.set('Cache-Control', 'no-store').json({
      token: sessions.createAccountToken(account),
      account: publicAccount(account),
    });
  }));

  router.get('/session', (req, res) => {
    const session = sessionFromRequest(req, sessions);
    if (!session?.accountId) {
      res.set('Cache-Control', 'no-store').json({
        authenticated: false,
        providers: { discord: discord.configured, google: google.configured },
      });
      return;
    }
    const account = accounts.getAccount(session.accountId);
    if (!account) {
      clearSessionCookie(res, cfg);
      res.set('Cache-Control', 'no-store').json({
        authenticated: false,
        providers: { discord: discord.configured, google: google.configured },
      });
      return;
    }
    const selected = String(req.get('x-profile-id') || '').trim();
    res.set('Cache-Control', 'no-store').json({
      authenticated: true,
      account: publicAccount(account),
      activeProfileId: account.profiles.some((p) => p.id === selected) ? selected : null,
      providers: { discord: discord.configured, google: google.configured },
    });
  });

  // Get current user (kept compatible with the room + Activity client shape).
  router.get('/me', requireAuth(sessions), (req, res) => {
    const session = req.user!;
    const account = session.accountId ? accounts.getAccount(session.accountId) : undefined;
    if (session.accountId && !account) return res.status(401).json({ error: 'unauthorized' });

    const selected = String(req.get('x-profile-id') || '').trim();
    const profile = account?.profiles.find((p) => p.id === selected) || null;
    res.set('Cache-Control', 'no-store').json({
      id: account?.id || session.id || session.userId,
      userId: account?.id || session.userId,
      username: profile?.name || session.username,
      discriminator: session.discriminator,
      globalName: profile?.name || session.globalName,
      avatar: profile?.avatar ?? session.avatar,
      account: account ? publicAccount(account) : null,
      profile: profile ? publicProfile(profile) : null,
    });
  });

  /**
   * GET /api/auth/is-admin
   * True when the caller is the configured Discord admin OR supplies a valid ADMIN_TOKEN.
   * The token path lets you open the dashboard without a Discord identity.
   */
  router.get('/is-admin', (req, res) => {
    const provided = (req.get('x-admin-token') ?? '').trim();
    const byToken = cfg.adminToken ? tokenMatches(provided, cfg.adminToken) : false;

    let byDiscord = false;
    if (cfg.adminDiscordId) {
      const session = sessionFromRequest(req, sessions);
      if (session) {
        if (session.accountId) {
          const account = accounts.getAccount(session.accountId);
          byDiscord = !!account?.providers.some(
            (p) => p.provider === 'discord' && p.providerUserId === cfg.adminDiscordId,
          );
        } else {
          byDiscord = session.userId === cfg.adminDiscordId || session.id === cfg.adminDiscordId;
        }
      }
    }

    res.json({ isAdmin: byToken || byDiscord });
  });

  router.post('/logout', (req, res) => {
    clearSessionCookie(res, cfg);
    clearOAuthStateCookie(res, cfg);
    res.json({ success: true });
  });

  // Reserved for future friend discovery.
  router.get('/friends', requireAuth(sessions), wrap(async (_req, res) => {
    res.json({ friends: [] });
  }));

  return router;
}
