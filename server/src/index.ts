import path from 'node:path';
import dotenv from 'dotenv';

// Always load root .env first regardless of cwd
const ROOT_DIR = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });
dotenv.config(); // fallback to cwd .env if present

import dns from 'node:dns';
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  /* ignore */
}
import { loadConfig } from './config';
import { initHttpPool, closeHttpPool } from './core/net/http-client';
import { LibraryService } from './library/service';
import http from 'node:http';
import { createApp } from './http/app';
import { attachRealtime } from './realtime/hub';
import { WebSocketServer } from 'ws';
import { WebSocketStreamHandler } from './streaming/websocket-stream-handler';
import { authorizeStreamUpgrade } from './auth/room-identity';
import { opLog } from './util/op-log';

const HTTP_STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
};

async function main() {
  initHttpPool();
  const cfg = loadConfig();
  const svc = new LibraryService(cfg);
  await svc.init();

  const { app, adminToken, sessions, progress, accounts, statusMonitor } = await createApp(svc);
  const server = http.createServer(app);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  
  // WebSocket server for screen capture streaming (4 MiB frame cap protects against memory exhaustion)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  const streamHandlers = new Map<string, WebSocketStreamHandler>();

  // Attach realtime (Socket.IO) first
  const rt = attachRealtime(server, svc, sessions, accounts, {
    onRoomClosed: (roomId) => {
      const active = streamHandlers.get(roomId);
      if (active) {
        try { active.stop(); } catch { /* ignore */ }
        streamHandlers.delete(roomId);
      }
    },
  });
  statusMonitor.setRealtimeReady(true);
  await statusMonitor.start();
  
  // Then override 'upgrade' to handle streaming WebSocket
  const originalUpgrade = server.listeners('upgrade')[0];
  server.removeAllListeners('upgrade');
  
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);

    // Handle /ws/stream/:roomId endpoint (authorized host/controller screen streaming)
    if (url.pathname.startsWith('/ws/stream/')) {
      const segments = url.pathname.replace(/^\/ws\/stream\/?/, '').split('/').filter(Boolean);
      const roomId = segments.length === 1 ? segments[0] : '';
      const token = url.searchParams.get('token') || undefined;
      const profileId = url.searchParams.get('profileId') || undefined;

      const auth = authorizeStreamUpgrade({
        roomId,
        token,
        profileId,
        cookieHeader: request.headers.cookie,
        allowGuest: cfg.allowGuest,
        sessions,
        accounts,
        rooms: rt.rooms,
      });

      if (!auth.ok) {
        opLog.record('warn', 'ws-stream', `Rejected stream upgrade (${auth.error})`, { roomId, status: auth.status });
        const text = HTTP_STATUS_TEXT[auth.status] || 'Forbidden';
        socket.write(`HTTP/1.1 ${auth.status} ${text}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }

      opLog.record('info', 'ws-stream', 'Authorized screen-share stream started', { roomId: auth.roomId, userId: auth.user.id });

      wss.handleUpgrade(request, socket, head, (ws) => {
        // Stop any previous handler for this room
        const oldHandler = streamHandlers.get(auth.roomId);
        if (oldHandler) {
          try { oldHandler.stop(); } catch { /* ignore */ }
          streamHandlers.delete(auth.roomId);
        }

        const handler = new WebSocketStreamHandler(auth.roomId);
        streamHandlers.set(auth.roomId, handler);

        ws.on('close', () => {
          if (streamHandlers.get(auth.roomId) === handler) {
            handler.stop();
            streamHandlers.delete(auth.roomId);
          }
        });

        handler.start(ws);

        // Send initial confirmation
        const confirmMsg = JSON.stringify({ type: 'connected', roomId: auth.roomId, hlsUrl: handler.getHLSUrl() });
        ws.send(confirmMsg);
      });
    } else {
      // Pass to Socket.IO for all other WebSocket paths
      console.log(`[Server] Passing WebSocket to Socket.IO: ${url.pathname}`);
      if (typeof originalUpgrade === 'function') {
        originalUpgrade(request, socket, head);
      }
    }
  });
  
  server.listen(cfg.port, () => {
    console.log(`▶ API listening on http://localhost:${cfg.port}`);
    console.log(`  library: ${svc.store.titles.size} titles / ${svc.store.media.size} files (from last index)`);
    console.log(`  Discord: ${cfg.discord.clientId && cfg.discord.clientSecret ? 'configured' : 'NOT configured (set DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET)'} · guest rooms: ${cfg.allowGuest ? 'allowed (?room=…)' : 'off'}`);
    console.log(`  TMDB: ${svc.tmdb.enabled ? 'enabled' : 'disabled (set TMDB_API_KEY) → using filenames + data/metadata.json'}`);
    if (!cfg.adminToken) console.log(`  admin token (random this run, set ADMIN_TOKEN to pin it): ${adminToken}`);
  });

  if (cfg.scanOnStart) {
    svc.scan().then(() => {
      const s = svc.status;
      console.log(`✓ scan finished: ${svc.store.titles.size} titles, ${svc.store.media.size} files, ${s.warnings.length} warning(s)`);
    });
  }

  const shutdown = () => {
    svc.hls.shutdown();
    void Promise.all([rt.close(), progress.flush(), statusMonitor.stop(), closeHttpPool()])
      .catch((error: unknown) => console.error('[Server] Shutdown flush failed:', error))
      .finally(() => server.close(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
