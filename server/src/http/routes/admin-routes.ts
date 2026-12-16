import express from 'express';
import { opLog } from '../../util/op-log';
import { analyticsTracker } from '../../analytics/tracker';
import { providerRegistry } from '../../streaming/provider-registry';
import { providerHealth } from '../../streaming/provider-health';
import { streamResolver } from '../../streaming/stream-resolver';
import { playbackOrchestrator } from '../../streaming/playback-orchestrator';
import { clearStreamProxyCache } from '../../streaming/stream-proxy';
import { clearSegmentCache, segmentCacheStats } from '../../streaming/segment-cache';
import { roomRegistry } from '../../realtime/room-registry';
import { getRuntimePerformanceStats } from '../../core/telemetry/perf-metrics';
import type { RouteContext } from './context';

export function registerAdminRoutes(router: express.Router, ctx: RouteContext): void {
  const { svc, deps, present, discoveryService, requireAdmin, limiters } = ctx;
  const { store } = svc;
  const { adminLimiter, apiLimiter } = limiters;

  router.post('/library/rescan', adminLimiter, requireAdmin, (_req, res) => {
    void svc.scan();
    res.status(202).json({ started: true });
  });

  router.get('/admin/library', adminLimiter, requireAdmin, (_req, res) => {
    res.json({ ...present.status(), warnings: svc.status.warnings });
  });

  router.post('/admin/verify', adminLimiter, express.json(), requireAdmin, (_req, res) => {
    res.json({ ok: true, admin: true });
  });

  router.post('/admin/clear-cache', adminLimiter, requireAdmin, (_req, res) => {
    clearSegmentCache();
    clearStreamProxyCache();
    streamResolver.clearCache();
    playbackOrchestrator.clearCache();
    discoveryService.clearCache();
    res.json({ ok: true, message: 'All stream, provider, segment, and discovery caches cleared successfully' });
  });

  router.post('/admin/rooms/:id/close', adminLimiter, requireAdmin, (req, res) => {
    const closed = roomRegistry.closeRoom(req.params.id);
    res.json({ ok: closed });
  });

  router.post('/admin/telemetry/reset', adminLimiter, requireAdmin, (_req, res) => {
    analyticsTracker.clearTelemetry();
    res.json({ ok: true, message: 'Telemetry data reset successfully' });
  });

  router.get('/admin/logs', adminLimiter, requireAdmin, (req, res) => {
    const limit = Number(req.query.limit) || 100;
    res.json({ logs: opLog.recent(limit) });
  });

  router.get('/admin/stats', adminLimiter, requireAdmin, (_req, res) => {
    const analytics = analyticsTracker.getStats();

    const providerStats = providerRegistry.getAll().map((p) => ({
      id: p.id,
      name: p.name,
      enabled: providerRegistry.isEnabled(p.id),
      healthScore: providerHealth.getProviderScore(p.id),
      successRate: providerHealth.getSuccessRate(p.id),
      inCooldown: providerHealth.isProviderInCooldown(p.id),
      totalAttempts: providerHealth.getAttempts(p.id),
    }));

    const allMedia = Array.from(store.media.values());
    const titles = Array.from(store.titles.values());
    const movies = titles.filter((t) => t.kind === 'movie');
    const episodes = allMedia.filter((m) => store.titles.get(m.titleId)?.kind === 'series');
    const allRooms = roomRegistry.getAllRooms();
    const streamStats = streamResolver.getStats();
    const segStats = segmentCacheStats();

    res.json({
      ...analytics,
      providers: providerStats,
      rooms: allRooms,
      activeRooms: allRooms.length,
      totalRooms: allRooms.length,
      library: {
        movies: movies.length,
        episodes: episodes.length,
        total: allMedia.length,
      },
      streaming: {
        activeBrowserSessions: streamStats.activeBrowsers,
        maxBrowserSessions: streamStats.maxBrowsers,
        cachedStreams: streamStats.cachedStreams,
        pendingResolutions: streamStats.pendingResolutions,
        segmentCache: segStats,
      },
      runtime: getRuntimePerformanceStats(),
    });
  });

  // ── Universal Telemetry Endpoints ───────────────────────────────────────────
  router.post('/telemetry/playback', apiLimiter, express.json(), (req, res) => {
    const clientIP = req.ip || req.socket.remoteAddress || '127.0.0.1';
    const userAgent = req.get('user-agent') || '';
    const authHeader = req.get('authorization')?.replace(/^Bearer\s+/i, '');
    let userId: string | undefined;
    let userName: string | undefined;
    if (authHeader) {
      try {
        const u = deps.sessions.verifyToken(authHeader);
        userId = u.userId;
        userName = u.globalName || u.username;
      } catch {}
    }

    const { tmdbId, kind, title, season, episode, posterUrl, provider, currentTime, duration, completed } = req.body || {};
    if (!tmdbId || !title) {
      return res.status(400).json({ error: 'missing_fields' });
    }

    analyticsTracker.trackPlayback({
      userId,
      userName,
      userIP: clientIP,
      userAgent,
      headers: req.headers,
      tmdbId: Number(tmdbId),
      kind: kind === 'series' ? 'series' : 'movie',
      title: String(title),
      season: season ? Number(season) : undefined,
      episode: episode ? Number(episode) : undefined,
      posterUrl: posterUrl ? String(posterUrl) : undefined,
      provider: provider ? String(provider) : undefined,
      currentTime: Number(currentTime) || 0,
      duration: Number(duration) || 0,
      completed: Boolean(completed),
    });

    res.json({ ok: true });
  });

  router.post('/telemetry/search', apiLimiter, express.json(), (req, res) => {
    const clientIP = req.ip || req.socket.remoteAddress || '127.0.0.1';
    const { query, resultsCount } = req.body || {};
    if (query && typeof query === 'string') {
      analyticsTracker.trackSearch({
        query,
        resultsCount: Number(resultsCount) || 0,
        ip: clientIP,
        headers: req.headers,
      });
    }
    res.json({ ok: true });
  });
}
