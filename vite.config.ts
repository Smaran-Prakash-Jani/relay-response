import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleAi } from './server/ai.js';

// Serves POST /api/ai during `vite dev` / `vite preview` (local Ollama, or Gemini when GEMINI_API_KEY is set).
function relayAi(): Plugin {
  const middleware = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    if (req.url !== '/api/ai' || req.method !== 'POST') return next();
    let raw = '';
    req.on('data', chunk => { raw += chunk; if (raw.length > 30000) req.destroy(); });
    req.on('end', async () => {
      let body: unknown = null;
      try { body = JSON.parse(raw); } catch { /* handled below */ }
      const result = await handleAi(body, process.env, undefined, req.socket.remoteAddress ?? 'local');
      res.statusCode = result.status;
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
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
  build: {
    // MapLibre alone is ~1.1 MB minified and cannot be split further; everything else stays small.
    chunkSizeWarningLimit: 1200,
    // Split the large, rarely-changing libraries into their own long-cached chunks.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'ui', test: /node_modules[\\/](motion|framer-motion|motion-dom|motion-utils|lucide-react)[\\/]/ },
          ],
        },
      },
    },
  },
});
