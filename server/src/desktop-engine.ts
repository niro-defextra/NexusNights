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
import { createProxyRoutes } from './http/proxy-routes';
import { DesktopSettingsManager } from './desktop-settings';
import { subdlAPI } from './subtitles/subdl-api';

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
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, Range, accept');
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
  const { router } = createRoutes(svc, { sessions, progress });
  app.use('/api', router);

  const server = http.createServer(app);
  server.listen(port, '127.0.0.1', () => {
    console.log(`▶ NexusNights Local Desktop Engine listening on http://127.0.0.1:${port}`);
    console.log(`  dataDir: ${cfg.dataDir}`);
    console.log(`  TMDB: ${svc.tmdb.enabled ? 'active' : 'not configured (add key in Settings or sync bootstrap)'}`);
  });

  // Best-effort non-blocking remote bootstrap sync (never blocks local startup)
  void desktopSettings.syncBootstrap().then((sync) => {
    console.log(`  bootstrap: ${sync.status}${sync.error ? ` (${sync.error})` : ''}`);
  });

  // Scan local folders if configured
  if (desktopSettings.getSettings().localMediaFolders.length > 0) {
    void svc.scan();
  }

  const shutdown = () => {
    svc.hls.shutdown();
    void progress.flush().finally(() => server.close(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[DesktopEngine] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
