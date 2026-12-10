// Model bridge guardrails, tested against a stubbed model: the AI can only propose,
// and anything it invents (unknown ids, numbers not in the data) is filtered or rejected.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleAi } from '../server/ai';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Replace fetch with a fake local model that answers each call with the next reply. */
function fakeModel(...replies: Array<object | number>) {
  const calls: Array<{ url: string; body: { messages: Array<{ content: string }> } }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const next = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (typeof next === 'number') return new Response('nope', { status: next });
    return Response.json({ message: { content: JSON.stringify(next) } });
  }) as typeof fetch;
  return calls;
}

const local = { RELAY_AI: 'local', OLLAMA_URL: 'http://model.test' };
const snapshot = { requests: [{ id: 'REQ-1041', people: 320 }, { id: 'REQ-1042', people: 180 }], vehicles: 8 };

test('plan: ids that are not request ids are dropped before the engine sees them', async () => {
  const calls = fakeModel({ order: ['REQ-1042', 'DROP TABLE requests', 'REQ-1041', 42], rationale: 'Medical first.' });
  const out = await handleAi({ task: 'plan', snapshot }, local);
  assert.equal(out.status, 200);
  assert.deepEqual((out.json as { order: string[] }).order, ['REQ-1042', 'REQ-1041']);
  assert.equal(calls[0].url, 'http://model.test/api/chat');
});

test('plan: a reply with no usable ranking is refused, not guessed', async () => {
  fakeModel({ order: ['nonsense'], rationale: '' });
  assert.equal((await handleAi({ task: 'plan', snapshot }, local)).status, 502);
});

test('brief: invented numbers trigger one retry with feedback, then succeed if grounded', async () => {
  const calls = fakeModel(
    { brief: 'Situation: 12 vehicles serve 999 people.' },
    { brief: 'Situation: 8 vehicles; 320 people at REQ-1041.' },
  );
  const out = await handleAi({ task: 'brief', snapshot }, local);
  assert.equal(out.status, 200);
  assert.equal((out.json as { attempts: number }).attempts, 2);
  assert.match(calls[1].body.messages[0].content, /12, 999/, 'the retry tells the model which numbers were invented');
});

test('brief: still ungrounded after the retry is rejected with 422', async () => {
  fakeModel({ brief: 'Situation: 77 trucks.' });
  const out = await handleAi({ task: 'brief', snapshot }, local);
  assert.equal(out.status, 422);
  assert.match((out.json as { error: string }).error, /77/);
});

test('model outage and oversized snapshots fail closed', async () => {
  fakeModel(500);
  assert.equal((await handleAi({ task: 'plan', snapshot }, local)).status, 502);
  assert.equal((await handleAi({ task: 'plan', snapshot: { blob: 'x'.repeat(25_000) } }, local)).status, 413);
  assert.equal((await handleAi('just text', local)).status, 400);
  assert.equal(((await handleAi({ task: 'status' }, { VERCEL: '1' })).json as { available: boolean }).available, false, 'no local model on a hosted deploy');
});
