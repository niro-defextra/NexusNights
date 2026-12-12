import type { Request, Response, NextFunction } from 'express';
import type { SessionManager, SessionPayload } from './session';
import { sessionFromRequest } from './http-session';

// Extend Express Request to include user
declare global {
  namespace Express {
    interface Request {
      user?: SessionPayload;
    }
  }
}

/**
 * Authentication middleware
 * Verifies JWT token and attaches user to request
 */
export function requireAuth(sessionManager: SessionManager) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = sessionFromRequest(req, sessionManager);

    if (!user) {
      return res.status(401).json({ error: 'unauthorized', message: 'No valid session' });
    }

    req.user = user;
    next();
  };
}

/**
 * Optional authentication middleware
 * Attaches user if token is valid, but doesn't block request
 */
export function optionalAuth(sessionManager: SessionManager) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = sessionFromRequest(req, sessionManager);
    if (user) req.user = user;
    next();
  };
}
