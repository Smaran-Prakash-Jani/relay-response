// Container server (Cloud Run): static files, SPA fallback, security headers and /api/ai input validation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const root = mkdtempSync(join(tmpdir(), 'relay-dist-'));
mkdirSync(join(root, 'assets'));
writeFileSync(join(root, 'index.html'), '<!doctype html><title>RELAY</title>');
writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)');
writeFileSync(join(root, '..', 'secret.txt'), 'do not serve');
process.env.RELAY_DIST = root;
process.env.RELAY_AI = 'off';

let server: Server;
let base = '';
before(async () => {
  const { createRelayServer } = await import('../server/serve');
  server = createRelayServer();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); rmSync(root, { recursive: true, force: true }); rmSync(join(root, '..', 'secret.txt'), { force: true }); });

test('serves the app with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));
  assert.ok(res.headers.get('strict-transport-security'));
});

test('hashed assets are cached immutably; unknown routes fall back to the app', async () => {
  const asset = await fetch(`${base}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
  const spa = await fetch(`${base}/requests`);
  assert.equal(spa.status, 200);
  assert.match(await spa.text(), /RELAY/);
});

test('path traversal cannot read files outside the build', async () => {
  const res = await fetch(`${base}/..%2fsecret.txt`);
  assert.notEqual(await res.text(), 'do not serve');
  assert.equal(res.status, 403);
});

test('/api/ai validates method, size, JSON and task', async () => {
  assert.equal((await fetch(`${base}/api/ai`)).status, 405);
  const post = (body: string) => fetch(`${base}/api/ai`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  assert.equal((await post('x'.repeat(31_000))).status, 413);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(JSON.stringify({ task: 'rm -rf' }))).status, 400);
  const status = await post(JSON.stringify({ task: 'status' }));
  assert.deepEqual(await status.json(), { available: false, kind: 'none', model: null });
  assert.equal((await post(JSON.stringify({ task: 'plan', snapshot: {} }))).status, 503, 'no model configured: refuse, never guess');
});
