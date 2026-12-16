import dns, { type LookupAddress } from 'node:dns';
import net from 'node:net';
import { Agent, setGlobalDispatcher } from 'undici';

interface DnsCacheEntry {
  addresses: LookupAddress[];
  expiresAt: number;
}

const DNS_TTL_MS = 60_000;
const DNS_MAX_ENTRIES = 2000;
const dnsCache = new Map<string, DnsCacheEntry>();
let dnsHits = 0;
let dnsMisses = 0;

function cachedLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  const ipVer = net.isIP(hostname);
  if (ipVer === 4 || ipVer === 6) {
    if (options?.all) {
      callback(null, [{ address: hostname, family: ipVer }]);
    } else {
      callback(null, hostname, ipVer);
    }
    return;
  }

  const familyKey = options?.family || 0;
  const cacheKey = `${hostname.toLowerCase()}:${familyKey}`;
  const now = Date.now();
  const cached = dnsCache.get(cacheKey);

  if (cached && now < cached.expiresAt && cached.addresses.length > 0) {
    dnsHits++;
    // Refresh LRU position
    dnsCache.delete(cacheKey);
    dnsCache.set(cacheKey, cached);
    if (options?.all) {
      callback(null, cached.addresses);
    } else {
      const first = cached.addresses[0];
      callback(null, first.address, first.family);
    }
    return;
  }

  dnsMisses++;
  dns.lookup(
    hostname,
    { family: familyKey || undefined, hints: options?.hints, verbatim: false, all: true },
    (err, addresses) => {
      if (err || !Array.isArray(addresses) || addresses.length === 0) {
        callback(err || new Error(`DNS lookup failed for ${hostname}`), '', 4);
        return;
      }

      // Prefer IPv4 entries first to avoid broken local IPv6 WAN routes
      const ordered = [...addresses].sort((a, b) => a.family - b.family);
      if (dnsCache.size >= DNS_MAX_ENTRIES) {
        const oldest = dnsCache.keys().next().value;
        if (oldest) dnsCache.delete(oldest);
      }
      dnsCache.set(cacheKey, { addresses: ordered, expiresAt: Date.now() + DNS_TTL_MS });

      if (options?.all) {
        callback(null, ordered);
      } else {
        callback(null, ordered[0].address, ordered[0].family);
      }
    },
  );
}

let globalAgent: Agent | null = null;
let initialized = false;

/**
 * Configures global undici HTTP/HTTPS connection pooling + 60s DNS cache
 * for all `fetch()` calls across TMDB, streaming proxies, and scrapers.
 */
export function initHttpPool(): Agent {
  if (initialized && globalAgent) return globalAgent;
  globalAgent = new Agent({
    connections: 128,
    pipelining: 1,
    keepAliveTimeout: 55_000,
    keepAliveMaxTimeout: 300_000,
    connectTimeout: 8_000,
    connect: {
      lookup: cachedLookup as any,
    },
  });
  setGlobalDispatcher(globalAgent);
  initialized = true;
  return globalAgent;
}

export function getHttpPoolStats() {
  const stats = globalAgent?.stats;
  return {
    initialized,
    dnsCacheEntries: dnsCache.size,
    dnsHits,
    dnsMisses,
    connectedOrigins: stats ? Object.keys(stats).length : 0,
  };
}

export async function closeHttpPool(): Promise<void> {
  if (globalAgent) {
    try {
      await globalAgent.close();
    } catch {
      /* ignore */
    }
    globalAgent = null;
    initialized = false;
  }
}
