import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { LibraryService } from '../library/service';
import type { UserProfile } from '../auth/account-store';
import { sessionFromRequest } from '../auth/http-session';
import { AvatarCache, ImageCache } from './images';
import { Presenter } from './present';
import { DiscoveryPresenter } from '../tmdb/discovery-presenter';
import { DiscoveryService } from '../modules/catalog/discovery.service';
import { PlaybackService } from '../modules/playback/playback.service';
import { providerRegistry } from '../streaming/provider-registry';
import { streamProxyRouter } from '../streaming/stream-proxy';
import { providerStreamProxyRouter } from '../streaming/provider-stream-proxy';
import { sportsRouter } from '../streaming/sports-resolver';
import { createRateLimiters, notFound, wrap } from '../core/http/route-helpers';
import type { RouteContext, RouteDeps } from './routes/context';
import { registerMediaRoutes } from './routes/media-routes';
import { registerSubtitlesRoutes } from './routes/subtitles-routes';
import { registerDiscoveryRoutes } from './routes/discovery-routes';
import { registerPlaybackRoutes } from './routes/playback-routes';
import { registerAdminRoutes } from './routes/admin-routes';

export function createRoutes(
  svc: LibraryService,
  deps: RouteDeps,
): { router: express.Router; adminToken: string } {
  const { cfg } = svc;
  const router = express.Router();

  const streamingEnabled = cfg.streaming.enabled;
  if (streamingEnabled) {
    providerRegistry.initPersistence(path.join(cfg.dataDir, 'providers-state.json'));
    console.log('[Playback] Custom Multi-Provider Streaming enabled');
    providerRegistry.checkHealth().then((health) => {
      const active = Object.entries(health).filter(([, ok]) => ok).map(([id]) => id).join(', ');
      console.log(`[Playback] Active streaming providers: ${active || 'none'}`);
    });
  } else {
    console.log('[Playback] Streaming integration disabled');
  }

  const profileForRequest = (req: Request): UserProfile | undefined => {
    if (!deps.accounts) return undefined;
    const session = sessionFromRequest(req, deps.sessions);
    if (!session?.accountId) return undefined;
    const account = deps.accounts.getAccount(session.accountId);
    if (!account) return undefined;
    const profileId = String(req.get('x-profile-id') || session.profileId || '').trim();
    return account.profiles.find((p) => p.id === profileId);
  };

  const providerPrefsForRequest = (req: Request): string[] | undefined => {
    const fromProfile = profileForRequest(req)?.preferredProviders;
    const raw = fromProfile?.length
      ? fromProfile
      : String(req.get('x-preferred-providers') || '').split(',');
    const clean = raw
      .map((id) => id.trim().toLowerCase())
      .filter((id) => /^[a-z0-9-]{2,40}$/.test(id))
      .slice(0, 3);
    return clean.length ? clean : undefined;
  };

  const withUser = (handler: (req: Request, res: Response, userId: string) => unknown): RequestHandler =>
    wrap(async (req, res) => {
      const session = sessionFromRequest(req, deps.sessions);
      if (!session) return res.status(401).json({ error: 'unauthorized' });

      let userId = session.userId;
      if (session.accountId) {
        if (!deps.accounts) return res.status(401).json({ error: 'unauthorized' });
        const account = deps.accounts.getAccount(session.accountId);
        if (!account) return res.status(401).json({ error: 'unauthorized' });
        const profileId = String(req.get('x-profile-id') || session.profileId || '').trim();
        const profile = account.profiles.find((p) => p.id === profileId);
        if (!profile) return res.status(428).json({ error: 'profile_required' });
        userId = `${account.id}:${profile.id}`;
      }
      return handler(req, res, userId);
    });

  const adminToken = cfg.adminToken ?? randomBytes(16).toString('hex');
  const requireAdmin: RequestHandler = (req, res, next) => {
    const rawHeader =
      req.get('x-admin-token') ??
      req.get('authorization')?.replace(/^Bearer\s+/i, '') ??
      (req.query.adminToken as string) ??
      '';
    if (rawHeader) {
      const a = Buffer.from(rawHeader);
      const b = Buffer.from(adminToken);
      if (a.length === b.length && timingSafeEqual(a, b)) return next();
    }
    if (cfg.adminDiscordId && rawHeader) {
      try {
        const u = deps.sessions.verifyToken(rawHeader);
        if (u.userId === cfg.adminDiscordId || u.id === cfg.adminDiscordId) return next();
      } catch {
        // invalid session token
      }
    }
    res.status(401).json({ error: 'unauthorized', message: 'Admin authentication required' });
  };

  const ctx: RouteContext = {
    svc,
    deps,
    present: new Presenter(svc),
    discovery: new DiscoveryPresenter(svc.store),
    discoveryService: new DiscoveryService(svc),
    playbackService: new PlaybackService(svc),
    images: new ImageCache(cfg),
    avatars: new AvatarCache(cfg),
    streamingEnabled,
    adminToken,
    requireAdmin,
    profileForRequest,
    providerPrefsForRequest,
    withUser,
    limiters: {
      ...createRateLimiters(),
      progressLimiter: rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: true, legacyHeaders: false }),
    },
  };

  registerMediaRoutes(router, ctx);
  registerSubtitlesRoutes(router, ctx);
  registerPlaybackRoutes(router, ctx);
  registerDiscoveryRoutes(router, ctx);
  registerAdminRoutes(router, ctx);

  // Mount Stream & Live Proxies
  router.use('/stream-proxy', streamProxyRouter);
  router.use('/provider-stream-proxy', providerStreamProxyRouter);
  router.use('/sports', sportsRouter);

  router.use((_req, res) => notFound(res));
  router.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[api]', err.message);
    res.status(500).json({ error: 'internal_error' });
  });

  return { router, adminToken };
}
