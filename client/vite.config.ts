import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API = process.env.API_URL ?? 'http://localhost:3001';

// `npm run dev`         → local development (http://localhost:5173)
// `npm run dev:tunnel`  → same, but the page is opened through a Cloudflare tunnel / Discord
//                         (HMR websocket must talk to the public https port 443).
export default defineConfig(({ mode }) => {
  // Load .env from repo root first, then allow client-local or process env overrides.
  const rootDir = path.resolve(__dirname, '..');
  const env = {
    ...loadEnv(mode, rootDir, ''),
    ...loadEnv(mode, process.cwd(), ''),
  };
  const discordClientId = env.DISCORD_CLIENT_ID || process.env.DISCORD_CLIENT_ID || '';

  return {
    plugins: [react(), tailwindcss()],
    define: {
      // Expose Discord Client ID to the client
      'process.env.DISCORD_CLIENT_ID': JSON.stringify(discordClientId),
    },
    server: {
      host: true,
      port: 5173,
      strictPort: true,
      // Vite rejects unknown Host headers by default → allow the tunnel + Discord proxy hosts.
      allowedHosts: ['.trycloudflare.com', '.discordsays.com', '.ngrok-free.app', '.ngrok.app', 'localhost'],
      hmr: mode === 'tunnel' ? { protocol: 'wss', clientPort: 443 } : undefined,
      proxy: {
        '/.proxy': {
          target: API,
          changeOrigin: false,
          ws: true,
          rewrite: (p) => p.replace(/^\/\.proxy/, ''),
        },
        '/api': { target: API, changeOrigin: false },
        '/socket.io': { target: API, ws: true },
        '/ws': { target: API, ws: true },
        '/hls': { target: API, changeOrigin: false },
      },
    },
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks: {
            hls: ['hls.js'],
            three: ['three'],
          },
        },
      },
    },
  };
});
