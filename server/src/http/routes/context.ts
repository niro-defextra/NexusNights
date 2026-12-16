import type { Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { LibraryService } from '../../library/service';
import type { SessionManager } from '../../auth/session';
import type { AccountStore, UserProfile } from '../../auth/account-store';
import type { ProgressStore } from '../../realtime/progress';
import type { StatusMonitor } from '../../status/monitor';
import type { Presenter } from '../present';
import type { DiscoveryPresenter } from '../../tmdb/discovery-presenter';
import type { AvatarCache, ImageCache } from '../images';
import type { DiscoveryService } from '../../modules/catalog/discovery.service';
import type { PlaybackService } from '../../modules/playback/playback.service';
import { createRateLimiters } from '../../core/http/route-helpers';

export interface RouteDeps {
  sessions: SessionManager;
  progress: ProgressStore;
  accounts?: AccountStore;
  statusMonitor?: StatusMonitor;
}

export interface RouteContext {
  svc: LibraryService;
  deps: RouteDeps;
  present: Presenter;
  discovery: DiscoveryPresenter;
  discoveryService: DiscoveryService;
  playbackService: PlaybackService;
  images: ImageCache;
  avatars: AvatarCache;
  streamingEnabled: boolean;
  adminToken: string;
  requireAdmin: RequestHandler;
  profileForRequest: (req: Request) => UserProfile | undefined;
  providerPrefsForRequest: (req: Request) => string[] | undefined;
  withUser: (handler: (req: Request, res: Response, userId: string) => unknown) => RequestHandler;
  limiters: ReturnType<typeof createRateLimiters> & {
    progressLimiter: ReturnType<typeof rateLimit>;
  };
}

export const FILE_OPTS = { maxAge: '7d', immutable: true, dotfiles: 'allow' as const };
