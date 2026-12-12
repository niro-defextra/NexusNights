import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { DEFAULT_LANGUAGE, languageForCountry } from '../i18n/languages';

type GeoSource = 'header' | 'ip' | 'default';

const COUNTRY_HEADERS = [
  'cf-ipcountry', // Cloudflare
  'x-vercel-ip-country', // Vercel
  'x-country-code', // generic CDN / reverse proxy
  'x-geo-country',
  'x-appengine-country', // Google App Engine
] as const;

const COUNTRY_RE = /^[A-Z]{2}$/;
const UNKNOWN_COUNTRIES = new Set(['XX', 'T1', 'A1', 'A2', 'O1']);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 4096;
const LOOKUP_TIMEOUT_MS = 1200;

const countryCache = new Map<string, { country: string | null; expiresAt: number }>();

function cleanCountry(value: unknown): string | null {
  const code = String(value ?? '').trim().toUpperCase();
  if (!COUNTRY_RE.test(code) || UNKNOWN_COUNTRIES.has(code)) return null;
  return code;
}

function headerCountry(req: express.Request): string | null {
  for (const name of COUNTRY_HEADERS) {
    const code = cleanCountry(req.get(name));
    if (code) return code;
  }
  return null;
}

function clientIp(req: express.Request): string {
  return String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function isPrivateIp(ip: string): boolean {
  if (!ip || ip === '::1' || ip === 'localhost') return true;
  if (/^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(ip) || /^fe80:/i.test(ip)) return true;
  return false;
}

/**
 * Country lookup for deployments that are not behind a CDN that already adds
 * a country header. The response is cached per IP; failures are cached briefly
 * so a flaky lookup service cannot slow down every request.
 */
async function lookupCountry(ip: string): Promise<string | null> {
  const cached = countryCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.country;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) return remember(ip, null, FAILURE_TTL_MS);
    const data = (await res.json()) as { country?: unknown };
    return remember(ip, cleanCountry(data.country), CACHE_TTL_MS);
  } catch {
    return remember(ip, null, FAILURE_TTL_MS);
  } finally {
    clearTimeout(timer);
  }
}

function remember(ip: string, country: string | null, ttl: number): string | null {
  if (countryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = countryCache.keys().next().value;
    if (oldest) countryCache.delete(oldest);
  }
  countryCache.set(ip, { country, expiresAt: Date.now() + ttl });
  return country;
}

/**
 * GET /api/locale
 * Returns the visitor's country (when known) and the language it should start
 * in. The client only applies the result when it has no saved preference.
 */
export function createLocaleRoutes(): express.Router {
  const router = express.Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });

  router.get('/', limiter, async (req, res) => {
    let country = headerCountry(req);
    let source: GeoSource = country ? 'header' : 'default';

    if (!country) {
      const ip = clientIp(req);
      if (!isPrivateIp(ip)) {
        country = await lookupCountry(ip);
        if (country) source = 'ip';
      }
    }

    res.set('Cache-Control', 'private, max-age=300');
    res.json({
      country,
      language: country ? languageForCountry(country) : DEFAULT_LANGUAGE,
      source,
    });
  });

  return router;
}
