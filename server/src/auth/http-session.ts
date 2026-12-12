import type { Request, Response } from 'express';
import type { Config } from '../config';
import type { SessionManager, SessionPayload } from './session';

export const SESSION_COOKIE = 'nn_session';
export const OAUTH_STATE_COOKIE = 'nn_oauth_state';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function cookieValue(req: Request, name: string): string | null {
  return parseCookies(req.headers.cookie)[name] || null;
}

/**
 * Cookie policy:
 *  - httpOnly so page scripts cannot read the session token.
 *  - SameSite=Lax lets the OAuth callback (a top-level navigation) carry the
 *    session while blocking cross-site form POSTs.
 *  - Secure whenever the public origin is HTTPS (or in production).
 */
export function secureCookies(cfg: Config): boolean {
  return Boolean(cfg.isProd || cfg.publicUrl?.startsWith('https://'));
}

export function setSessionCookie(res: Response, cfg: Config, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies(cfg),
    maxAge: THIRTY_DAYS_MS,
    path: '/',
  });
}

export function clearSessionCookie(res: Response, cfg: Config): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies(cfg),
    path: '/',
  });
}

export function setOAuthStateCookie(res: Response, cfg: Config, nonce: string): void {
  res.cookie(OAUTH_STATE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies(cfg),
    maxAge: 10 * 60 * 1000,
    path: '/',
  });
}

export function clearOAuthStateCookie(res: Response, cfg: Config): void {
  res.clearCookie(OAUTH_STATE_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies(cfg),
    path: '/',
  });
}

/**
 * Resolve a session from an Authorization bearer token (Android) or the
 * httpOnly cookie (website). Returns null for missing/invalid tokens.
 */
export function sessionFromRequest(req: Request, sessions: SessionManager): SessionPayload | null {
  const bearer = sessions.extractToken(req.headers.authorization);
  const token = bearer || cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  try {
    return sessions.verifyToken(token);
  } catch {
    return null;
  }
}
