// Read-only views of the operation state for the UI and the language model.
import { available, committed, needOf } from './ledger';
import { ITEMS, type Item, type OperationState, type ReliefRequest } from './types';

/** Proof of autonomy, counted from the audit log: what the agents decided and what the safety gate checked. */
export function autonomyLedger(s: OperationState) {
  let checksPassed = 0, checksCaught = 0;
  for (const e of s.events) for (const c of e.checks ?? []) { if (c.pass) checksPassed++; else checksCaught++; }
  const ai = s.events.filter(e => e.kind === 'ai');
  return {
    cycles: s.cycle,
    decisions: s.events.filter(e => e.kind === 'decision').length,
    dispatches: s.deliveries.length,
    checksPassed,
    checksCaught,
    reroutes: s.revisions.length,
    rejectedPaths: s.revisions.reduce((a, r) => a + r.rejected.length, 0),
    aiRankings: ai.length,
    aiCorrections: ai.filter(e => e.checks?.some(c => !c.pass)).length,
  };
}

export function metrics(s: OperationState) {
  const active = s.deliveries.filter(d => d.status !== 'delivered');
  const enRoute = active.filter(d => d.status === 'en_route');
  const peopleServed = s.requests.reduce((a, r) => a + (r.delivered >= r.quantity ? r.people : Math.round(r.people * (r.delivered / r.quantity))), 0);
  const peopleTotal = s.requests.reduce((a, r) => a + r.people, 0);
  const etas = enRoute.map(d => Math.max(0, d.eta - s.clock));
  return {
    openRequests: s.requests.filter(r => r.delivered < r.quantity).length,
    fulfilled: s.requests.filter(r => r.delivered >= r.quantity).length,
    peopleServed,
    peopleTotal,
    inTransitKg: Math.round(active.reduce((a, d) => a + d.quantity * ITEMS[d.item].kg, 0)),
    activeVehicles: s.vehicles.filter(v => v.status !== 'available').length,
    fleet: s.vehicles.length,
    avgEta: etas.length ? Math.round(etas.reduce((a, b) => a + b, 0) / etas.length) : 0,
    unmetUnits: s.requests.reduce((a, r) => a + r.unmet, 0),
    unmetRequests: s.requests.filter(r => r.unmet > 0).length,
    held: active.filter(d => d.status === 'held').length,
    closures: s.closures.length,
  };
}

export function requestStatus(s: OperationState, r: ReliefRequest): 'fulfilled' | 'en_route' | 'queued' | 'partial' | 'unmet' | 'open' {
  if (r.delivered >= r.quantity) return 'fulfilled';
  if (r.unmet > 0) return 'unmet';
  const c = committed(s, r.id);
  if (r.delivered + c.inTransit + c.reserved >= r.quantity) return c.inTransit > 0 ? 'en_route' : 'queued';
  if (r.delivered + c.inTransit + c.reserved > 0) return 'partial';
  return 'open';
}

/** Compact snapshot handed to the language model. Contains no personal data. */
export function aiSnapshot(s: OperationState) {
  return {
    theatre: `${s.theatre.name}, ${s.theatre.region}`,
    clockMin: Math.round(s.clock),
    weather: s.weather,
    closures: s.closures.map(c => c.label),
    floodedZones: s.zones.filter(z => z.floodRadiusKm > 0).map(z => z.name),
    openNeeds: s.requests.filter(r => needOf(s, r) > 0).map(r => ({
      id: r.id, shelter: r.shelter, priority: r.priority, item: r.item, need: needOf(s, r), people: r.people, waitingMin: Math.round(s.clock - r.createdAt), note: r.note,
    })),
    depots: s.depots.map(d => ({ id: d.id, area: d.area, available: Object.fromEntries((Object.keys(d.stock) as Item[]).map(i => [i, available(s, d, i)])) })),
    idleVehicles: s.vehicles.filter(v => v.status === 'available').map(v => ({ id: v.id, depot: v.depotId, capacityKg: v.capacityKg })),
    metrics: metrics(s),
    recentDecisions: s.events.slice(-12).map(e => `${e.agent}: ${e.title}`),
  };
}
