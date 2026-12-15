import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import dotenv from 'dotenv';
import express from 'express';
import helmet from 'helmet';

// Load workspace root .env if present (dev convenience); packaged builds work without it.
const ROOT_DIR = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

import dns from 'node:dns';
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  /* ignore */
}

import { loadConfig, ROOT } from './config';
import { SessionManager } from './auth/session';
import { LibraryService } from './library/service';
import { ProgressStore } from './realtime/progress';
import { createRoutes } from './http/routes';
import { httpCompression } from './http/compression';
import { createProxyRoutes } from './http/proxy-routes';
import { createLocaleRoutes } from './http/locale-routes';
import { DesktopSettingsManager } from './desktop-settings';
import { subdlAPI } from './subtitles/subdl-api';
import { providerRegistry } from './streaming/provider-registry';
import { providerHealth } from './streaming/provider-health';

const LOG_FILE_NAMES: Record<string, string> = {
  engine: 'engine.log',
  mpv: 'mpv.log',
};

function resolveLogDir(): string {
  if (process.env.NEXUS_DESKTOP_LOG_DIR) {
    return path.resolve(process.env.NEXUS_DESKTOP_LOG_DIR);
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    return path.join(localAppData, 'NexusNights', 'logs');
  }
  return path.join(os.homedir(), '.nexusnights', 'logs');
}

function readLogTail(name: string, maxLines: number) {
  const fileName = LOG_FILE_NAMES[name] ?? LOG_FILE_NAMES.engine;
  const logPath = path.join(resolveLogDir(), fileName);
  const info = {
    file: name in LOG_FILE_NAMES ? name : 'engine',
    path: logPath,
    exists: false,
    size: 0,
    updatedAt: null as number | null,
    text: '',
    truncated: false,
  };

  try {
    const stat = fs.statSync(logPath);
    if (!stat.isFile()) return info;
    info.exists = true;
    info.size = stat.size;
    info.updatedAt = stat.mtimeMs;

    // Read only the tail so a multi-megabyte mpv log never blocks the UI.
    const maxBytes = 512 * 1024;
    const start = Math.max(0, stat.size - maxBytes);
    info.truncated = start > 0;

    const length = Math.min(maxBytes, stat.size);
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(logPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }

    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const firstBreak = text.indexOf('\n');
      if (firstBreak >= 0) text = text.slice(firstBreak + 1);
    }
    const allLines = text.split(/\r?\n/);
    info.text = allLines.slice(-maxLines).join('\n').trimEnd();
    return info;
  } catch {
    return info;
  }
}

function listLogFiles() {
  const logDir = resolveLogDir();
  return Object.entries(LOG_FILE_NAMES).map(([name, fileName]) => {
    const logPath = path.join(logDir, fileName);
    try {
      const stat = fs.statSync(logPath);
      return {
        name,
        file: fileName,
        path: logPath,
        exists: stat.isFile(),
        size: stat.size,
        updatedAt: stat.mtimeMs,
      };
    } catch {
      return { name, file: fileName, path: logPath, exists: false, size: 0, updatedAt: null };
    }
  });
}

function resolveLocalDataRoot(): string {
  if (process.env.NEXUS_DESKTOP_DATA_DIR) {
    return path.resolve(process.env.NEXUS_DESKTOP_DATA_DIR);
  }
  if (process.env.NEXUS_DESKTOP_PACKAGED === '1') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'NexusNights', 'data');
  }
  return path.join(ROOT, 'data', 'desktop');
}

function isLocalDesktopOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host === 'tauri.localhost' ||
      u.protocol === 'tauri:'
    );
  } catch {
    return false;
  }
}

async function main() {
  const port = Number(process.env.LOCAL_ENGINE_PORT || 38421);
  const dataRoot = resolveLocalDataRoot();
  const defaultMediaRoot =
    process.env.NEXUS_DESKTOP_PACKAGED === '1'
      ? path.join(path.dirname(dataRoot), 'media')
      : path.join(ROOT, 'media');

  if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
    const bundledBrowsers = path.resolve(process.cwd(), 'ms-playwright');
    if (fs.existsSync(bundledBrowsers)) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = bundledBrowsers;
    }
  }

  const cfg = loadConfig({
    ...process.env,
    PORT: String(port),
    DATA_PATH: dataRoot,
    MEDIA_PATH: process.env.MEDIA_PATH || defaultMediaRoot,
    SCAN_ON_START: process.env.SCAN_ON_START ?? 'false',
    ALLOW_GUEST: 'true',
    STREAMING_PROVIDERS_ENABLED: 'true',
  });

  const desktopSettings = new DesktopSettingsManager(cfg);
  await desktopSettings.init();

  const svc = new LibraryService(cfg);
  await svc.init();

  const sessions = new SessionManager(cfg);
  const progress = new ProgressStore(cfg);
  await progress.load();

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isLocalDesktopOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, x-profile-id, x-preferred-providers, Range, accept');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: false,
    }),
  );

  app.use(httpCompression);
  app.use(express.json({ limit: '64kb' }));

  // ── Standalone Desktop Control Endpoints ───────────────────────────────────
  app.get('/api/desktop/health', (_req, res) => {
    const s = desktopSettings.getSettings();
    res.json({
      ok: true,
      mode: 'desktop-local',
      port,
      tmdbConfigured: svc.tmdb.enabled,
      subtitlesConfigured: {
        opensubtitles: Boolean(process.env.OPENSUBTITLES_API_KEY),
        subdl: subdlAPI.hasApiKey(),
        wyzie: true,
      },
      remoteBootstrap: {
        url: s.remoteBootstrapUrl,
        status: s.lastBootstrapStatus,
        lastSyncAt: s.lastBootstrapSyncAt,
        lastError: s.lastBootstrapError,
      },
      libraryCount: {
        titles: svc.store.titles.size,
        media: svc.store.media.size,
      },
    });
  });

  app.get('/api/desktop/settings', (_req, res) => {
    res.json(desktopSettings.getSettings());
  });

  app.post('/api/desktop/settings', async (req, res) => {
    try {
      const updated = await desktopSettings.updateSettings(req.body || {});
      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'invalid_settings',
      });
    }
  });

  app.post('/api/desktop/bootstrap', async (_req, res) => {
    const result = await desktopSettings.syncBootstrap();
    res.json(result);
  });

  // ── Desktop-local provider controls (no admin account required) ───────────
  app.get('/api/desktop/providers', (_req, res) => {
    res.json({ providers: providerRegistry.getStatuses(), streamingEnabled: true });
  });

  app.post('/api/desktop/providers/:id/toggle', (req, res) => {
    const adapter = providerRegistry.get(req.params.id);
    if (!adapter) {
      return res.status(404).json({ error: 'provider_not_found', message: `Provider '${req.params.id}' not found` });
    }
    const currentEnabled = providerRegistry.isEnabled(adapter.id);
    const targetEnabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !currentEnabled;
    const isEnabled = providerRegistry.setEnabled(adapter.id, targetEnabled);
    res.json({
      success: true,
      id: adapter.id,
      name: adapter.name,
      isEnabled,
      status: providerRegistry.getStatuses().find((p) => p.id === adapter.id),
    });
  });

  app.post('/api/desktop/providers/:id/test', async (req, res) => {
    const adapter = providerRegistry.get(req.params.id);
    if (!adapter) {
      return res.status(404).json({ error: 'provider_not_found' });
    }
    const tmdbId = parseInt(req.body?.tmdbId, 10) || 1368337;
    const kind = req.body?.kind === 'series' ? 'series' : 'movie';
    const result = await providerRegistry.testProvider(adapter.id, {
      tmdbId,
      kind,
      season: req.body?.season ? parseInt(req.body.season, 10) : undefined,
      episode: req.body?.episode ? parseInt(req.body.episode, 10) : undefined,
    });
    res.json(result);
  });

  app.post('/api/desktop/providers/reset-cooldowns', (_req, res) => {
    providerHealth.resetAllCooldowns();
    res.json({
      success: true,
      message: 'All provider cooldowns and failure metrics were reset',
      providers: providerRegistry.getStatuses(),
    });
  });

  // ── Desktop diagnostics (engine + libmpv logs) ────────────────────────────
  app.get('/api/desktop/logs', (req, res) => {
    const requested = String(req.query.file || 'engine').toLowerCase();
    const lines = Math.min(2000, Math.max(50, parseInt(String(req.query.lines || '400'), 10) || 400));
    res.json({
      ...readLogTail(requested, lines),
      lines,
      logDir: resolveLogDir(),
      available: listLogFiles(),
    });
  });

  // One-click support bundle: everything a maintainer needs to diagnose a
  // playback report, without asking the viewer to find local files.
  app.get('/api/desktop/diagnostics', (_req, res) => {
    const engine = readLogTail('engine', 2000);
    const mpv = readLogTail('mpv', 2000);
    let engineVersion = 'unknown';
    try {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
      engineVersion = String(pkg.version || 'unknown');
    } catch {
      /* ignore */
    }
    const health = providerRegistry.getStatuses().map((provider) => {
      const stats = providerHealth.getStats(provider.id);
      return {
        id: provider.id,
        name: provider.name,
        enabled: provider.isEnabled,
        supported: provider.isSupported,
        cooldown: provider.inCooldown,
        totalAttempts: stats?.totalAttempts ?? 0,
        successfulAttempts: stats?.successfulAttempts ?? 0,
        lastSuccess: stats?.lastSuccess ? new Date(stats.lastSuccess).toISOString() : null,
        lastFailure: stats?.lastFailure ? new Date(stats.lastFailure).toISOString() : null,
      };
    });
    const header = [
      'NexusNights diagnostics',
      `generated: ${new Date().toISOString()}`,
      `engineVersion: ${engineVersion}`,
      `node: ${process.version}`,
      `platform: ${os.platform()} ${os.release()} (${os.arch()})`,
      `enginePort: ${process.env.LOCAL_ENGINE_PORT || 'unknown'}`,
      `engineUptimeSec: ${Math.round(process.uptime())}`,
      `logDir: ${resolveLogDir()}`,
      '',
      '== Provider health ==',
      JSON.stringify(health, null, 2),
      '',
      `== engine.log (${engine.exists ? `${engine.size} bytes` : 'missing'}) ==`,
      engine.text || '(no data)',
      '',
      `== mpv.log (${mpv.exists ? `${mpv.size} bytes` : 'missing'}) ==`,
      mpv.text || '(no data)',
      '',
    ].join('\n');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    res.setHeader('Content-Disposition', `attachment; filename="NexusNights-Diagnostics-${stamp}.txt"`);
    res.type('text/plain; charset=utf-8').send(header);
  });

  app.post('/api/desktop/scan', async (_req, res) => {
    await svc.scan();
    res.json({ ok: true, status: svc.status });
  });

  // Local HLS static folder
  const hlsDir = path.resolve(cfg.dataDir, 'hls');
  if (!fs.existsSync(hlsDir)) {
    fs.mkdirSync(hlsDir, { recursive: true });
  }
  app.use(
    '/hls',
    express.static(hlsDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.m3u8')) {
          res.set('Content-Type', 'application/vnd.apple.mpegurl');
          res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.endsWith('.ts')) {
          res.set('Content-Type', 'video/MP2T');
          res.set('Cache-Control', 'public, max-age=3600');
        }
        res.set('Access-Control-Allow-Origin', '*');
      },
    }),
  );
  app.use('/hls', (_req, res) => {
    res.status(404).type('text/plain').send('HLS resource not ready or not found');
  });

  // Proxy + Full Solo Cinema API (TMDB, Streaming Adapters, Playwright Sniffers, Subtitles, Sports)
  app.use('/api/proxy', createProxyRoutes());
  app.use('/api/locale', createLocaleRoutes());
  const { router } = createRoutes(svc, { sessions, progress });
  app.use('/api', router);

  const server = http.createServer(app);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.on('error', (err) => {
    console.error('[DesktopEngine] HTTP server error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`▶ NexusNights Local Desktop Engine listening on http://127.0.0.1:${port}`);
    console.log(`  dataDir: ${cfg.dataDir}`);
    console.log(`  TMDB: ${svc.tmdb.enabled ? 'active' : 'not configured (add key in Settings or sync bootstrap)'}`);
  });

  // Best-effort non-blocking remote bootstrap sync (never blocks local startup)
  void desktopSettings.syncBootstrap().then((sync) => {
    console.log(`  bootstrap: ${sync.status}${sync.error ? ` (${sync.error})` : ''}`);
  }).catch(() => {});

  // Scan local folders if configured
  if (desktopSettings.getSettings().localMediaFolders.length > 0) {
    void svc.scan().catch((err) => {
      console.warn('[DesktopEngine] initial scan error:', err instanceof Error ? err.message : err);
    });
  }

  const shutdown = () => {
    svc.hls.shutdown();
    void progress.flush().finally(() => {
      try {
        (server as any).closeAllConnections?.();
      } catch {}
      server.close(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[DesktopEngine] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
