import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleAi } from './server/ai';

// Serves POST /api/ai during `vite dev` / `vite preview`, backed by local Ollama.
function relayAi(): Plugin {
  const middleware = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    if (req.url !== '/api/ai' || req.method !== 'POST') return next();
    let raw = '';
    req.on('data', chunk => { raw += chunk; if (raw.length > 30000) req.destroy(); });
    req.on('end', async () => {
      let body: unknown = null;
      try { body = JSON.parse(raw); } catch { /* handled below */ }
      const result = await handleAi(body, process.env);
      res.statusCode = result.status;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify(result.json));
    });
  };
  return {
    name: 'relay-ai',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default defineConfig({
  plugins: [react(), relayAi()],
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
  build: { chunkSizeWarningLimit: 1500 },
});
