// Coordinator agent: runs the coordination cycle, gates the language model's ranking, and declares unsafe areas.
import { fmtQty, log, type Ctx } from '../core';
import { distanceKm, nearestEdge, remainingEdges, roadLabel } from '../graph';
import { needOf } from '../ledger';
import { PRIORITY_WEIGHT } from '../scenario';
import type { Check, Coordinate, OperationState, ReliefRequest } from '../types';
import { priorityScore, triage } from './demand';
import { dispatchReservations } from './dispatch';
import { validateTrips } from './routing';
import { allocate, validateReservations } from './supply';
import { hazardFor } from './weather';

/** A ranking proposed by the language model. Advisory only: applyAiOrder() decides what is used. */
export interface AiPlan { order: string[]; rationale: string; model: string }

/** One coordination cycle: re-validate trips and reservations, dispatch queued work, then triage and allocate. */
export function coordinate(s: OperationState, ctx: Ctx, trigger: string, ai?: AiPlan | { error: string }) {
  s.cycle++;
  s.cycleRequested = null;
  log(s, { agent: 'Coordinator', kind: 'decision', severity: 'info', title: `Coordination cycle ${s.cycle}`, detail: `Trigger: ${trigger}. Agents re-check weather, routes, stock, fleet and open demand.` });
  for (const r of s.requests) { r.unmet = 0; r.unmetReason = ''; }
  validateTrips(s, ctx);
  validateReservations(s);
  dispatchReservations(s, ctx);

  const open = triage(s);
  let order = open;
  if (ai && 'order' in ai) order = applyAiOrder(s, open, ai);
  else if (ai && 'error' in ai) log(s, { agent: 'Coordinator', kind: 'ai', severity: 'warning', title: 'AI coordinator unavailable', detail: `${ai.error}. Deterministic priority scoring used instead.` });
  if (order.length) {
    log(s, { agent: 'Demand', kind: 'proposal', severity: 'info', title: `${order.length} open need${order.length > 1 ? 's' : ''} triaged`, detail: order.slice(0, 6).map((r, i) => `${i + 1}. ${r.shelter} (${r.priority}, ${fmtQty(r.item, needOf(s, r))})`).join(' · ') });
  }
  for (const r of order) allocate(s, ctx, r);

  const unmet = s.requests.filter(r => r.unmet > 0);
  const active = s.deliveries.filter(d => d.status !== 'delivered').length;
  log(s, {
    agent: 'Coordinator', kind: 'decision', severity: unmet.length ? 'warning' : 'success',
    title: `Cycle ${s.cycle} committed`,
    detail: `${active} active deliver${active === 1 ? 'y' : 'ies'}, ${s.reservations.length} queued reservation${s.reservations.length === 1 ? '' : 's'}. ${unmet.length ? `Unmet: ${unmet.map(r => `${r.shelter} ${fmtQty(r.item, r.unmet)} (${r.unmetReason})`).join('; ')}.` : 'All open demand is covered by a delivery or reservation.'}`,
  });
}

/** Guardrail for the model's ranking: unknown ids dropped, missing needs appended, critical never behind lower bands. */
function applyAiOrder(s: OperationState, open: ReliefRequest[], ai: AiPlan): ReliefRequest[] {
  const byId = new Map(open.map(r => [r.id, r]));
  const seen = new Set<string>();
  const proposed: ReliefRequest[] = [];
  const unknown: string[] = [];
  for (const id of ai.order) {
    const r = byId.get(id);
    if (!r) { unknown.push(id); continue; }
    if (!seen.has(id)) { seen.add(id); proposed.push(r); }
  }
  const missing = open.filter(r => !seen.has(r.id));
  let order = [...proposed, ...missing];
  // The model may reorder within a priority band, never put critical needs behind lower bands.
  const banded = [...order].sort((a, b) => PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]);
  const corrected = banded.some((r, i) => r !== order[i]);
  order = banded;
  const checks: Check[] = [
    { label: 'Only known open requests', pass: unknown.length === 0, detail: unknown.length ? `Dropped ${unknown.join(', ')}` : undefined },
    { label: 'Every open request ranked', pass: missing.length === 0, detail: missing.length ? `Appended ${missing.map(r => r.id).join(', ')}` : undefined },
    { label: 'Critical needs ranked first', pass: !corrected, detail: corrected ? 'Re-banded by priority' : undefined },
  ];
  log(s, {
    agent: 'Coordinator', kind: 'ai', severity: checks.every(c => c.pass) ? 'success' : 'warning',
    title: `AI triage ${checks.every(c => c.pass) ? 'accepted' : 'accepted with corrections'} · ${ai.model}`,
    detail: ai.rationale.slice(0, 400),
    checks,
  });
  return order;
}

// Conflict: hostilities reported across the busiest active corridor. Relief convoys are
// barred from the core (impassable) and slowed in a caution ring; shelters inside are held
// for a negotiated humanitarian corridor instead of sending a vehicle into danger.
export function unsafeArea(s: OperationState, ctx: Ctx) {
  if (s.disruptions.unsafe) return;
  const g = ctx.graph;
  const active = s.vehicles
    .filter(v => v.status === 'en_route' && v.route)
    .map(v => ({ v, r: s.requests.find(r => r.id === s.deliveries.find(d => d.id === v.deliveryId)?.requestId)! }))
    .filter(x => x.r)
    .sort((a, b) => priorityScore(s, b.r) - priorityScore(s, a.r));
  let point: Coordinate | null = null;
  for (const { v } of active) {
    const edges = remainingEdges(v.route!, v.progress);
    if (edges.length < 10) continue;
    const e = edges[Math.floor(edges.length * 0.55)];
    point = [g.midLon[e], g.midLat[e]];
    break;
  }
  point ??= s.theatre.fallbackClosure;
  const near = nearestEdge(g, point, 0.3);
  const name = near >= 0 ? roadLabel(g, g.road[near]) : s.theatre.name;
  const zone = { id: `UZ-${++s.seq}`, name, center: point, riskRadiusKm: 1.1, floodRadiusKm: 0.7, kind: 'unsafe' as const };
  s.zones = [...s.zones, zone];
  s.disruptions.unsafe = true;
  const hazard = hazardFor(g, s.zones);
  const affected = s.vehicles.filter(v => v.route && v.status !== 'available' && remainingEdges(v.route, v.progress).some(e => hazard[e] === Infinity));
  const inside = s.requests.filter(r => distanceKm(r.coordinate, point!) < zone.floodRadiusKm && r.delivered < r.quantity);
  log(s, {
    agent: 'Coordinator', kind: 'alert', severity: 'critical',
    title: `Unsafe area declared near ${name}`,
    detail: `Hostilities reported (simulated). Relief convoys barred within ${zone.floodRadiusKm} km; roads up to ${zone.riskRadiusKm} km away are driven with caution. ${affected.length ? `Vehicles to re-plan: ${affected.map(v => v.id).join(', ')}.` : 'No active vehicle crosses it.'}${inside.length ? ` Shelters inside: ${inside.map(r => r.shelter).join(', ')}.` : ''}`,
  });
  s.cycleRequested = `Unsafe area near ${name}`;
}
