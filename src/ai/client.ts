import { aiSnapshot, metrics, fmtQty, type AiPlan } from '../engine/engine';
import type { OperationState } from '../engine/types';

export interface AiStatus { available: boolean; kind: 'ollama' | 'gemini' | 'gateway' | 'none'; model: string | null }

async function post<T>(task: string, snapshot: unknown, timeoutMs: number): Promise<T> {
  const res = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ task, snapshot }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `HTTP ${res.status}`);
  return json as T;
}

export async function aiStatus(): Promise<AiStatus> {
  try { return await post<AiStatus>('status', null, 4000); } catch { return { available: false, kind: 'none', model: null }; }
}

export async function aiPlan(s: OperationState, timeoutMs = 50000): Promise<AiPlan | { error: string }> {
  try { return await post<AiPlan>('plan', aiSnapshot(s), timeoutMs); }
  catch (e) { return { error: e instanceof Error ? (e.name === 'TimeoutError' ? 'Model timed out' : e.message) : 'Model call failed' }; }
}

export async function aiBrief(s: OperationState): Promise<{ brief: string; model: string }> {
  return post('brief', aiSnapshot(s), 50000);
}

/** Deterministic situation report, always available. */
export function ruleBrief(s: OperationState): string {
  const m = metrics(s);
  const flooded = s.zones.filter(z => z.floodRadiusKm > 0).map(z => z.name);
  const unmet = s.requests.filter(r => r.unmet > 0);
  const lines = [
    `Situation: ${m.openRequests} of ${s.requests.length} shelters still need supplies; ${m.peopleServed.toLocaleString('en-IN')} of ${m.peopleTotal.toLocaleString('en-IN')} people served. Rain ${s.weather.rainMm} mm/h (${s.weather.level}).`,
    `Actions: ${s.deliveries.filter(d => d.status !== 'delivered').length} deliveries active, ${s.reservations.length} reservations queued, ${s.revisions.length} route revisions, ${s.deliveries.filter(d => d.status === 'delivered').length} drops completed.`,
    `Risks: ${s.closures.length ? `${s.closures.length} road closure${s.closures.length > 1 ? 's' : ''}` : 'no closures'}${flooded.length ? `; ${flooded.join(', ')} flooded` : ''}${unmet.length ? `; shortfall at ${unmet.map(r => r.shelter).join(', ')}` : ''}.`,
    `Next: ${unmet.length ? `request external resupply of ${unmet.map(r => fmtQty(r.item, r.unmet)).join(', ')}` : m.held ? 'clear a route for held vehicles or switch to boat drop' : 'keep monitoring; queued reservations dispatch as vehicles return'}.`,
  ];
  return lines.join('\n');
}
