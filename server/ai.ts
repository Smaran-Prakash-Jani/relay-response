// Coordinator language-model bridge, shared by the Vite dev server and the Vercel function.
// The model only proposes a ranking or writes a brief. src/engine/engine.ts validates
// every proposal; the model can never change stock, capacity or routes directly.

type Env = Record<string, string | undefined>;
export interface AiResult { status: number; json: unknown }

const PLAN_SYSTEM = `You are the Coordinator agent of RELAY, a flood-relief logistics swarm (a labelled simulation; the operation area is the "theatre" field).
Specialist agents have reported: Weather (rain, flood zones), Demand (open shelter needs), Supply (depot stock), Routing (closures) and Dispatch (idle vehicles).
Rank the open needs for dispatch. Weigh priority band, people affected, item criticality (medical > water > food > blankets), waiting time and the field note.
Use only ids from openNeeds. Code enforces stock, capacity and road-safety rules after you reply.
Reply as JSON: {"order": [ids, most urgent first], "rationale": "at most two sentences naming the decisive factors"}.`;

const BRIEF_SYSTEM = `You are the Coordinator agent of RELAY, a flood-relief logistics swarm (a labelled simulation; the operation area is the "theatre" field).
Write a situation report for the incident commander from the JSON data only. Never invent numbers or places.
Format: exactly four lines starting with "Situation:", "Actions:", "Risks:", "Next:". At most 85 words in total.
Reply as JSON: {"brief": "the four lines separated by \\n"}.`;

const PLAN_SCHEMA = { type: 'object', properties: { order: { type: 'array', items: { type: 'string' } }, rationale: { type: 'string' } }, required: ['order', 'rationale'] };
const BRIEF_SCHEMA = { type: 'object', properties: { brief: { type: 'string' } }, required: ['brief'] };

function provider(env: Env, oidc?: string) {
  if (env.RELAY_AI === 'off') return null;
  const gatewayKey = env.AI_GATEWAY_API_KEY || oidc || env.VERCEL_OIDC_TOKEN;
  if (gatewayKey && env.RELAY_AI !== 'local') {
    return { kind: 'gateway' as const, url: 'https://ai-gateway.vercel.sh/v1/chat/completions', key: gatewayKey, model: env.RELAY_HOSTED_MODEL || 'openai/gpt-4.1-mini' };
  }
  if (env.VERCEL) return null; // no local model exists on a hosted deployment
  return { kind: 'ollama' as const, url: `${env.OLLAMA_URL || 'http://127.0.0.1:11434'}/api/chat`, key: '', model: env.RELAY_MODEL || 'qwen3.5:2b' };
}

async function chat(p: NonNullable<ReturnType<typeof provider>>, system: string, user: string, schema: object, timeoutMs: number) {
  const signal = AbortSignal.timeout(timeoutMs);
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  if (p.kind === 'ollama') {
    const res = await fetch(p.url, {
      method: 'POST', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: p.model, stream: false, think: false, keep_alive: '30m', format: schema, options: { temperature: 0.2, num_ctx: 4096 }, messages }),
    });
    if (!res.ok) throw new Error(`Local model returned HTTP ${res.status}`);
    const data = await res.json() as { message?: { content?: string } };
    return data.message?.content ?? '';
  }
  const res = await fetch(p.url, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
    body: JSON.stringify({ model: p.model, temperature: 0.2, max_tokens: 400, response_format: { type: 'json_schema', json_schema: { name: 'reply', schema } }, messages }),
  });
  if (!res.ok) throw new Error(`Hosted model returned HTTP ${res.status}`);
  const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content ?? '';
}

function parseJson(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Model reply was not JSON');
  return JSON.parse(text.slice(start, end + 1));
}

/** Numbers in text that do not appear anywhere in the source data (ordinals 1-4 allowed). */
export function unsupportedNumbers(text: string, data: string): string[] {
  const known = new Set((data.match(/\d+(?:\.\d+)?/g) ?? []).flatMap(n => [n, String(Math.round(Number(n)))]));
  const cited = (text.replace(/(\d),(?=\d{2,3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []);
  return [...new Set(cited.filter(n => Number(n) > 4 && !known.has(n) && !known.has(String(Math.round(Number(n))))))];
}

export async function handleAi(body: unknown, env: Env, oidc?: string): Promise<AiResult> {
  if (!body || typeof body !== 'object') return { status: 400, json: { error: 'Expected a JSON body' } };
  const { task, snapshot } = body as { task?: unknown; snapshot?: unknown };
  if (task !== 'plan' && task !== 'brief' && task !== 'status') return { status: 400, json: { error: 'Unknown task' } };
  const p = provider(env, oidc);
  if (task === 'status') return { status: 200, json: { available: !!p, kind: p?.kind ?? 'none', model: p?.model ?? null } };
  if (!p) return { status: 503, json: { error: 'No language model configured' } };
  const data = JSON.stringify(snapshot ?? {});
  if (data.length > 24000) return { status: 413, json: { error: 'Snapshot too large' } };
  const timeout = p.kind === 'ollama' ? 45000 : 20000;
  try {
    if (task === 'plan') {
      const out = parseJson(await chat(p, PLAN_SYSTEM, data, PLAN_SCHEMA, timeout));
      const order = Array.isArray(out.order) ? out.order.filter((x): x is string => typeof x === 'string' && /^REQ-\d{1,6}$/.test(x)).slice(0, 60) : [];
      const rationale = typeof out.rationale === 'string' ? out.rationale.slice(0, 600) : '';
      if (order.length === 0) return { status: 502, json: { error: 'Model returned no usable ranking' } };
      return { status: 200, json: { order, rationale, model: p.model } };
    }
    // Grounding guardrail: a brief may only cite numbers that exist in the engine snapshot.
    let rejected: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const hint = attempt === 0 ? '' : `\nYour previous draft cited numbers that are not in the data (${rejected.join(', ')}). Use only numbers that appear in the data.`;
      const out = parseJson(await chat(p, BRIEF_SYSTEM + hint, data, BRIEF_SCHEMA, timeout));
      const brief = typeof out.brief === 'string' ? out.brief.slice(0, 1200).replace(/\s*(Actions|Risks|Next):/g, '\n$1:').trim() : '';
      if (!brief) continue;
      rejected = unsupportedNumbers(brief, data);
      if (rejected.length === 0) return { status: 200, json: { brief, model: p.model, attempts: attempt + 1 } };
    }
    return { status: 422, json: { error: `brief rejected: cited ${rejected.join(', ') || 'nothing usable'} not present in engine data` } };
  } catch (err) {
    const message = err instanceof Error ? (err.name === 'TimeoutError' ? 'Model timed out' : err.message) : 'Model call failed';
    return { status: 502, json: { error: message } };
  }
}
