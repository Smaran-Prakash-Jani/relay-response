// Production server for containers (Cloud Run): serves the static build and POST /api/ai.
// Uses only node:http so the runtime needs no extra framework.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { handleAi } from './ai';

const ROOT = resolve(process.env.RELAY_DIST ?? 'dist');
const PORT = Number(process.env.PORT ?? 8080);
const MAX_BODY = 30_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.bin': 'application/octet-stream',
  '.geojson': 'application/geo+json', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
};

/** Only the app itself, the OpenFreeMap tile host and the Open-Meteo API may be contacted. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://tiles.openfreemap.org https://api.open-meteo.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(self)',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};

function send(res: ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The caller's address: the last X-Forwarded-For entry (appended by Cloud Run's front end), else the socket. */
function clientOf(req: IncomingMessage) {
  const forwarded = req.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '').split(',').map(x => x.trim()).filter(Boolean).at(-1);
  return last || req.socket.remoteAddress || 'unknown';
}

async function api(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') return send(res, 405, JSON.stringify({ error: 'Method not allowed' }), { 'content-type': 'application/json', allow: 'POST' });
  const text = await readBody(req);
  if (text === null) return send(res, 413, JSON.stringify({ error: 'Body too large' }), { 'content-type': 'application/json' });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return send(res, 400, JSON.stringify({ error: 'Invalid JSON' }), { 'content-type': 'application/json' }); }
  const result = await handleAi(body, process.env, undefined, clientOf(req));
  send(res, result.status, JSON.stringify(result.json), { 'content-type': 'application/json', 'cache-control': 'no-store', ...result.headers });
}

async function file(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { allow: 'GET, HEAD' });
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let target = normalize(join(ROOT, path));
  if (!target.startsWith(ROOT)) return send(res, 403, 'Forbidden');
  try {
    if ((await stat(target)).isDirectory()) target = join(target, 'index.html');
  } catch {
    target = join(ROOT, 'index.html'); // single-page app fallback
  }
  try {
    const data = await readFile(target);
    const immutable = target.includes(`${join(ROOT, 'assets')}`);
    send(res, 200, req.method === 'HEAD' ? '' : data, {
      'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  } catch {
    send(res, 404, 'Not found');
  }
}

/** The HTTP server: POST /api/ai goes to the model bridge, everything else is the static build. */
export function createRelayServer() {
  return createServer((req, res) => {
    const handler = req.url?.startsWith('/api/ai') ? api : file;
    handler(req, res).catch(() => { if (!res.headersSent) send(res, 500, 'Server error'); else res.end(); });
  });
}

// Listen only when run directly (tests import the server without binding a port).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createRelayServer().listen(PORT, () => console.log(`RELAY listening on :${PORT}`));
}
