import express from 'express';
import { ID_RE } from '../../util/fsx';
import { mapLimit } from '../../util/limiter';
import { isSafePublicUrl } from '../../util/ssrf';
import { resolveLang } from '../present';
import { providerRegistry } from '../../streaming/provider-registry';
import { providerHealth } from '../../streaming/provider-health';
import { streamResolver } from '../../streaming/stream-resolver';
import { proxiedSniffedSubtitles } from '../../modules/playback/playback.service';
import { getClientIp, notFound, parsePositiveInt, wrap } from '../../core/http/route-helpers';
import { getRuntimePerformanceStats } from '../../core/telemetry/perf-metrics';
import { wantsWebp } from '../images';
import { FILE_OPTS, type RouteContext } from './context';

export function registerPlaybackRoutes(router: express.Router, ctx: RouteContext): void {
  const {
    svc,
    deps,
    present,
    avatars,
    playbackService,
    streamingEnabled,
    requireAdmin,
    providerPrefsForRequest,
    withUser,
    limiters,
  } = ctx;
  const { store, cfg } = svc;
  const { apiLimiter, assetLimiter, tokenLimiter, progressLimiter } = limiters;

  // ── Playback API (Multi-Provider Streaming System) ──────────────────────────
  router.get('/playback/movie/:tmdbId', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parsePositiveInt(req.params.tmdbId);
    if (!tmdbId) return res.status(400).json({ error: 'invalid_tmdb_id' });

    const result = await playbackService.resolvePlayback({
      kind: 'movie',
      tmdbId,
      lang: resolveLang(req.query.lang),
      clientIP: getClientIp(req),
      preferredProviders: providerPrefsForRequest(req),
      streamingEnabled,
    });
    res.status(result.status).json(result.body);
  }));

  router.get('/playback/tv/:tmdbId/seasons/:season/episodes/:episode', apiLimiter, wrap(async (req, res) => {
    const tmdbId = parsePositiveInt(req.params.tmdbId);
    const season = parsePositiveInt(req.params.season);
    const episode = parsePositiveInt(req.params.episode);
    if (!tmdbId || !season || !episode) {
      return res.status(400).json({ error: 'invalid_parameters' });
    }

    const result = await playbackService.resolvePlayback({
      kind: 'series',
      tmdbId,
      season,
      episode,
      lang: resolveLang(req.query.lang),
      clientIP: getClientIp(req),
      preferredProviders: providerPrefsForRequest(req),
      streamingEnabled,
    });
    res.status(result.status).json(result.body);
  }));

  // ── Discord Config & Token Exchange ─────────────────────────────────────────
  router.get('/config', apiLimiter, (_req, res) =>
    res.json({
      discordClientId: cfg.discord.clientId ?? null,
      guestAllowed: cfg.allowGuest,
      roleScope: cfg.controlRoleIds.length > 0,
    }));

  router.post('/token', tokenLimiter, wrap(async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!/^[\w.~-]{8,512}$/.test(code)) return res.status(400).json({ error: 'bad_code' });
    const { clientId, clientSecret, apiBase } = cfg.discord;
    if (!clientId || !clientSecret) return res.status(503).json({ error: 'discord_not_configured' });

    try {
      const r = await fetch(`${apiBase}/oauth2/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const data = (await r.json().catch(() => null)) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      } | null;
      if (!r.ok || !data?.access_token) {
        console.error('[Discord Token] Exchange failed:', r.status, data?.error, data?.error_description);
        return res.status(502).json({ error: 'token_exchange_failed', detail: data?.error_description || data?.error });
      }

      let sessionToken: string | undefined;
      try {
        const userRes = await fetch(`${apiBase}/v10/users/@me`, {
          headers: { Authorization: `Bearer ${data.access_token}` },
          signal: AbortSignal.timeout(5_000),
        });
        if (userRes.ok) {
          const discordUser = (await userRes.json()) as {
            id: string;
            username: string;
            discriminator?: string;
            avatar: string | null;
            global_name?: string | null;
          };
          if (discordUser?.id) {
            sessionToken = deps.sessions.createTokens({
              id: discordUser.id,
              username: discordUser.username,
              discriminator: discordUser.discriminator || '0',
              avatar: discordUser.avatar ?? null,
              global_name: discordUser.global_name ?? null,
            }).accessToken;
          }
        }
      } catch (userErr) {
        console.warn('[Discord Token] Failed to mint session token (guest fallback remains):', userErr);
      }

      res.set('Cache-Control', 'no-store').json({
        access_token: data.access_token,
        ...(sessionToken ? { session_token: sessionToken } : {}),
      });
    } catch (err) {
      console.error('[Discord Token] Exchange error:', err);
      res.status(502).json({ error: 'token_exchange_failed' });
    }
  }));

  // ── Per-Profile Progress & Avatars ──────────────────────────────────────────
  const isValidProgressMediaId = (id: string): boolean => {
    if (ID_RE.test(id)) return store.media.has(id);
    if (id.startsWith('streaming-movie-') && /^\d+$/.test(id.replace('streaming-movie-', ''))) return true;
    if (id.startsWith('streaming-tv-') && /^streaming-tv-\d+-\d+-\d+$/.test(id)) return true;
    if (id.startsWith('movie-') && /^\d+$/.test(id.replace('movie-', ''))) return true;
    if (/^tv-\d+-s\d+e\d+$/.test(id)) return true;
    return false;
  };

  router.get('/progress', progressLimiter, withUser((_req, res, uid) => {
    res.set('Cache-Control', 'no-store').json({ progress: deps.progress.get(uid) });
  }));

  router.put('/progress/:id', progressLimiter, withUser((req, res, uid) => {
    const id = req.params.id;
    if (!isValidProgressMediaId(id)) return notFound(res);

    const { t, d, provider, tmdbId, kind, season, episode, completed } = (req.body ?? {}) as any;
    if (
      typeof t !== 'number' ||
      typeof d !== 'number' ||
      !Number.isFinite(t) ||
      !Number.isFinite(d) ||
      d <= 0 ||
      d > 1e6 ||
      t < 0 ||
      t > d + 60
    ) {
      return res.status(400).json({ error: 'invalid' });
    }

    const local = ID_RE.test(id) ? store.media.get(id) : undefined;
    const localTitle = local ? store.titles.get(local.titleId) : undefined;

    deps.progress.put(uid, id, t, d, {
      provider: typeof provider === 'string' ? provider : (local ? 'local' : undefined),
      tmdbId: typeof tmdbId === 'number' ? tmdbId : (localTitle?.meta?.tmdbId ?? undefined),
      kind: kind === 'movie' || kind === 'tv' ? kind : (localTitle?.kind === 'movie' ? 'movie' : (localTitle?.kind === 'series' ? 'tv' : undefined)),
      season: typeof season === 'number' ? season : (local?.season ?? undefined),
      episode: typeof episode === 'number' ? episode : (local?.episode ?? undefined),
      completed: typeof completed === 'boolean' ? completed : undefined,
      localMediaId: local ? local.id : undefined,
    });
    res.json({ ok: true });
  }));

  router.delete('/progress/:id', progressLimiter, withUser((req, res, uid) => {
    deps.progress.remove(uid, req.params.id);
    res.json({ ok: true });
  }));

  router.post('/progress/:id/complete', progressLimiter, withUser((req, res, uid) => {
    deps.progress.markCompleted(uid, req.params.id);
    res.json({ ok: true });
  }));

  router.get('/progress/continue-watching', progressLimiter, withUser(async (req, res, uid) => {
    const ids = deps.progress.getContinueWatchingIds(uid);
    const lang = resolveLang(req.query.lang);
    const resolved: Array<Awaited<ReturnType<typeof present.streamingEpisodeSummary>>> = new Array(ids.length).fill(null);
    await mapLimit(ids, 6, async (id, idx) => {
      if (ID_RE.test(id) && store.media.has(id)) {
        resolved[idx] = present.episode(store.media.get(id)!, lang);
        return;
      }
      resolved[idx] = await present.streamingEpisodeSummary(id, lang);
    });
    const items = resolved.filter((x): x is NonNullable<typeof x> => x !== null);
    res.json({ items });
  }));

  router.get('/avatar/:id/:hash', assetLimiter, wrap(async (req, res) => {
    const { id, hash } = req.params;
    if (!/^\d{15,25}$/.test(id) || !/^(?:a_)?[a-f0-9]{32}$/.test(hash)) return notFound(res);
    res.vary('Accept');
    const file = await avatars.get(id, hash, { acceptWebp: wantsWebp(req.headers.accept) });
    return file ? res.sendFile(file, FILE_OPTS) : notFound(res);
  }));

  // ── Health & Status ─────────────────────────────────────────────────────────
  router.get('/health', (_req, res) => {
    const perf = getRuntimePerformanceStats();
    res.json({
      ok: true,
      ...present.status(),
      runtime: {
        eventLoopP95Ms: perf.eventLoop.p95Ms,
        rssMb: perf.memory.rssMb,
        uptimeSec: perf.uptimeSec,
        httpPool: perf.httpPool,
      },
    });
  });
  router.get('/library/status', apiLimiter, (_req, res) => res.json(present.status()));
  if (deps.statusMonitor) {
    const statusMonitor = deps.statusMonitor;
    router.get('/status', apiLimiter, (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(statusMonitor.getSnapshot());
    });
  }

  // ── Provider Health Reporting & Streaming Management ────────────────────────
  router.post('/playback/report-failure', express.json(), (req, res) => {
    const { provider, sourceUrl, failureType, responseStatus, errorDetails } = req.body;
    if (!provider || !sourceUrl || !failureType) {
      return res.status(400).json({ error: 'missing_required_fields' });
    }
    providerHealth.recordFailure({
      provider,
      sourceUrl: sourceUrl.substring(0, 200),
      failureType,
      timestamp: Date.now(),
      responseStatus,
      errorDetails: errorDetails?.substring(0, 500),
    });
    res.json({ recorded: true });
  });

  router.post('/playback/report-success', express.json(), (req, res) => {
    const { provider, sourceUrl } = req.body;
    if (!provider || !sourceUrl) {
      return res.status(400).json({ error: 'missing_required_fields' });
    }
    providerHealth.recordSuccess(provider, sourceUrl.substring(0, 200));
    res.json({ recorded: true });
  });

  router.get('/playback/provider-health', (_req, res) => {
    const stats = Array.from(providerHealth.getAllStats().values()).map((stat: any) => ({
      provider: stat.provider,
      totalAttempts: stat.totalAttempts,
      successfulAttempts: stat.successfulAttempts,
      successRate: stat.totalAttempts > 0
        ? (stat.successfulAttempts / stat.totalAttempts * 100).toFixed(1) + '%'
        : 'N/A',
      failures: Object.fromEntries(stat.failures),
      lastSuccess: stat.lastSuccess ? new Date(stat.lastSuccess).toISOString() : null,
      lastFailure: stat.lastFailure ? new Date(stat.lastFailure).toISOString() : null,
      inCooldown: providerHealth.isProviderInCooldown(stat.provider),
      healthScore: providerHealth.getProviderScore(stat.provider).toFixed(2),
    }));
    res.json({ providers: stats });
  });

  router.get('/streaming/providers', apiLimiter, (_req, res) => {
    res.json({
      providers: providerRegistry.getStatuses(),
      streamingEnabled,
    });
  });

  router.post('/streaming/providers/:id/toggle', apiLimiter, requireAdmin, express.json(), (req, res) => {
    const { id } = req.params;
    const adapter = providerRegistry.get(id);
    if (!adapter) {
      return res.status(404).json({ error: 'provider_not_found', message: `Provider '${id}' not found` });
    }
    const currentEnabled = providerRegistry.isEnabled(id);
    const targetEnabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !currentEnabled;
    const newStatus = providerRegistry.setEnabled(id, targetEnabled);

    res.json({
      success: true,
      id: adapter.id,
      name: adapter.name,
      isEnabled: newStatus,
      status: providerRegistry.getStatuses().find((p) => p.id === adapter.id),
    });
  });

  router.post('/streaming/providers/:id/test', apiLimiter, requireAdmin, express.json(), wrap(async (req, res) => {
    const { id } = req.params;
    const adapter = providerRegistry.get(id);
    if (!adapter) return res.status(404).json({ error: 'provider_not_found' });

    const tmdbId = parseInt(req.body?.tmdbId, 10) || 1368337;
    const kind = req.body?.kind === 'series' ? 'series' : 'movie';
    const season = req.body?.season ? parseInt(req.body.season, 10) : undefined;
    const episode = req.body?.episode ? parseInt(req.body.episode, 10) : undefined;

    res.json(await providerRegistry.testProvider(id, { tmdbId, kind, season, episode }));
  }));

  router.post('/streaming/providers/reset-cooldowns', apiLimiter, requireAdmin, (_req, res) => {
    providerHealth.resetAllCooldowns();
    res.json({
      success: true,
      message: 'All cooldowns and failure metrics have been reset',
      providers: providerRegistry.getStatuses(),
    });
  });

  router.post('/streaming/resolve-native', apiLimiter, express.json(), wrap(async (req, res) => {
    const tmdbId = parseInt(req.body?.tmdbId, 10);
    if (!tmdbId || isNaN(tmdbId)) return res.status(400).json({ error: 'invalid_tmdb_id' });

    const kind = req.body?.kind === 'series' ? 'series' : 'movie';
    const season = req.body?.season ? parseInt(req.body.season, 10) : undefined;
    const episode = req.body?.episode ? parseInt(req.body.episode, 10) : undefined;
    const provider = req.body?.provider ? String(req.body.provider).replace(/\s*\([^)]*\)/g, '').trim() : undefined;
    let targetUrl = (req.body?.targetUrl || req.body?.embedUrl) ? String(req.body.targetUrl || req.body.embedUrl) : undefined;

    if (targetUrl && !isSafePublicUrl(targetUrl)) {
      return res.status(400).json({ error: 'invalid_target_url', message: 'Target URL is not an allowed public HTTP(S) address' });
    }

    if (!targetUrl && provider && /arab|moviz|seed/i.test(provider)) {
      const arabAdapter = providerRegistry.get('arab-media');
      if (arabAdapter) {
        try {
          const arabResult = await arabAdapter.resolve({ tmdbId, kind, season, episode });
          if (arabResult.sources && arabResult.sources.length > 0) {
            targetUrl = arabResult.sources[0].embedUrl || arabResult.sources[0].url;
          }
        } catch {}
      }
    }

    try {
      const resolved = await streamResolver.resolve({ tmdbId, kind, season, episode, provider, targetUrl });
      const isMp4 = resolved.playlistUrl.includes('.mp4') && !resolved.playlistUrl.includes('.m3u8');
      res.json({
        ok: true,
        streamId: resolved.id,
        streamUrl: isMp4 ? resolved.playlistUrl : `/api/stream-proxy/master/${resolved.id}.m3u8`,
        provider: resolved.provider,
        type: isMp4 ? 'mp4' : 'hls',
        subtitles: proxiedSniffedSubtitles(resolved),
      });
    } catch (err: any) {
      console.error('[Streaming] resolve-native failed:', err.message);
      res.status(502).json({
        ok: false,
        error: 'resolution_failed',
        message: err.message,
      });
    }
  }));

  router.post('/streaming/prewarm', apiLimiter, express.json(), (req, res) => {
    const tmdbId = parseInt(req.body?.tmdbId, 10);
    if (!tmdbId || isNaN(tmdbId)) return res.status(400).json({ error: 'invalid_tmdb_id' });
    const kind = req.body?.kind === 'series' ? 'series' : 'movie';
    const season = req.body?.season ? parseInt(req.body.season, 10) : undefined;
    const episode = req.body?.episode ? parseInt(req.body.episode, 10) : undefined;

    streamResolver.prewarm({ tmdbId, kind, season, episode });
    res.json({ ok: true, prewarming: true });
  });
}
