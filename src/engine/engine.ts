// RELAY scenario engine. The agents propose; the engine's constraint checks decide.
// Every state change goes through apply(), which is pure (returns a new state).
import {
  type Graph, distanceKm, edgeCoords, findRoute, nearestEdge, positionAlong, remainingCoordinates,
  remainingEdges, remainingRoads, roadLabel, roadsAhead,
} from './graph';
import { PRIORITY_WEIGHT, weatherFor, zonesFor } from './scenario';
import {
  ITEMS, type ActivityEvent, type Check, type Coordinate, type Delivery, type Depot, type FloodZone, type Item,
  type OperationState, type ReliefRequest, type Route, type RouteRevision, type Vehicle,
} from './types';

export interface Ctx { graph: Graph }

export interface AiPlan { order: string[]; rationale: string; model: string }

export type Command =
  | { type: 'coordinate'; id: string; trigger: string; ai?: AiPlan | { error: string } }
  | { type: 'tick'; minutes: number }
  | { type: 'closeRoadAt'; id: string; coordinate: Coordinate }
  | { type: 'reopen'; id: string; closureId: string }
  | { type: 'bridgeClosure'; id: string }
  | { type: 'depotShortage'; id: string }
  | { type: 'rainSurge'; id: string }
  | { type: 'sosRequest'; id: string }
  | { type: 'unsafeArea'; id: string };

const MAX_EVENTS = 400;

export function apply(state: OperationState, cmd: Command, ctx: Ctx): OperationState {
  if ('id' in cmd && state.applied.includes(cmd.id)) return state;
  const s = structuredClone(state);
  if ('id' in cmd) {
    s.applied.push(cmd.id);
    if (s.applied.length > 300) s.applied.splice(0, s.applied.length - 300);
  }
  switch (cmd.type) {
    case 'tick': tick(s, ctx, cmd.minutes); break;
    case 'coordinate': coordinate(s, ctx, cmd.trigger, cmd.ai); break;
    case 'closeRoadAt': closeRoadAt(s, ctx, cmd.coordinate, 0.15, 'Manual closure', 'Road reported impassable by field team'); break;
    case 'reopen': reopen(s, cmd.closureId); break;
    case 'bridgeClosure': bridgeClosure(s, ctx); break;
    case 'depotShortage': depotShortage(s); break;
    case 'rainSurge': rainSurge(s, ctx); break;
    case 'sosRequest': sosRequest(s); break;
    case 'unsafeArea': unsafeArea(s, ctx); break;
  }
  s.revision++;
  return s;
}

// ───────────────────────── helpers ─────────────────────────

function log(s: OperationState, ev: Omit<ActivityEvent, 'id' | 't' | 'cycle'>) {
  // A standing alert (same title and detail as one already in the recent log) is not repeated every cycle.
  if (ev.kind === 'alert' && s.events.slice(-60).some(e => e.title === ev.title && e.detail === ev.detail)) return;
  s.events.push({ ...ev, id: `EV-${++s.seq}`, t: s.clock, cycle: s.cycle });
  if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
}

export const fmtQty = (item: Item, q: number) => `${Math.round(q).toLocaleString('en-IN')} ${ITEMS[item].noun}`;
const mins = (m: number) => `${Math.round(m)} min`;

export function blockedRoads(s: OperationState) {
  const set = new Set<number>();
  for (const c of s.closures) for (const r of c.roads) set.add(r);
  return set;
}

const hazardCache = new WeakMap<Graph, { key: string; hazard: Float32Array }>();
export function hazardFor(g: Graph, zones: FloodZone[]): Float32Array {
  const key = zones.map(z => `${z.id}:${z.riskRadiusKm}:${z.floodRadiusKm}`).join('|');
  const cached = hazardCache.get(g);
  if (cached && cached.key === key) return cached.hazard;
  const hazard = new Float32Array(g.edgeCount).fill(1);
  for (let e = 0; e < g.edgeCount; e++) {
    const mid: Coordinate = [g.midLon[e], g.midLat[e]];
    for (const z of zones) {
      if (Math.abs(mid[1] - z.center[1]) > 0.04) continue;
      const d = distanceKm(mid, z.center);
      if (d < z.floodRadiusKm) { hazard[e] = Infinity; break; }
      if (d < z.riskRadiusKm) hazard[e] = Math.max(hazard[e], 1.8);
    }
  }
  hazardCache.set(g, { key, hazard });
  return hazard;
}

function routeBetween(s: OperationState, ctx: Ctx, from: Coordinate, to: Coordinate) {
  return findRoute(ctx.graph, from, to, { blockedRoads: blockedRoads(s), hazard: hazardFor(ctx.graph, s.zones) });
}

export function committed(s: OperationState, requestId: string) {
  let inTransit = 0, reserved = 0;
  for (const d of s.deliveries) if (d.requestId === requestId && d.status !== 'delivered') inTransit += d.quantity;
  for (const r of s.reservations) if (r.requestId === requestId) reserved += r.quantity;
  return { inTransit, reserved };
}

export function needOf(s: OperationState, r: ReliefRequest) {
  const c = committed(s, r.id);
  return Math.max(0, r.quantity - r.delivered - c.inTransit - c.reserved);
}

export function reservedAt(s: OperationState, depotId: string, item: Item) {
  return s.reservations.filter(r => r.depotId === depotId && r.item === item).reduce((a, r) => a + r.quantity, 0);
}

export function available(s: OperationState, depot: Depot, item: Item) {
  return Math.max(0, depot.stock[item] - reservedAt(s, depot.id, item));
}

export function priorityScore(s: OperationState, r: ReliefRequest) {
  return PRIORITY_WEIGHT[r.priority] * 100 + r.people / 10 + ITEMS[r.item].urgency + (s.clock - r.createdAt) * 0.2;
}

function closureFor(s: OperationState, roads: number[]) {
  const set = new Set(roads);
  return s.closures.find(c => c.roads.some(r => set.has(r)));
}

function floodedZoneFor(s: OperationState, g: Graph, edges: number[]) {
  const hazard = hazardFor(g, s.zones);
  const e = edges.find(x => hazard[x] === Infinity);
  if (e === undefined) return null;
  const mid: Coordinate = [g.midLon[e], g.midLat[e]];
  return [...s.zones].sort((a, b) => distanceKm(mid, a.center) - distanceKm(mid, b.center))[0];
}

// ───────────────────────── simulation clock ─────────────────────────

function tick(s: OperationState, ctx: Ctx, minutes: number) {
  s.clock += minutes;
  for (const v of s.vehicles) {
    if (!v.route || (v.status !== 'en_route' && v.status !== 'returning')) continue;
    v.progress = Math.min(1, v.progress + minutes / v.route.minutes);
    v.coordinate = positionAlong(v.route, v.progress);
    if (v.progress < 1) continue;
    if (v.status === 'en_route') arrive(s, ctx, v);
    else {
      const depot = s.depots.find(d => d.id === v.depotId)!;
      Object.assign(v, { status: 'available', route: null, progress: 0, coordinate: [...depot.coordinate], previousRoute: null });
      log(s, { agent: 'Dispatch', kind: 'decision', severity: 'info', title: `${v.id} back at ${depot.id}`, detail: `${v.name} (${v.driver}) is available for the next assignment.` });
      if (s.reservations.some(r => r.depotId === depot.id) || s.requests.some(r => needOf(s, r) > 0)) s.cycleRequested = `${v.id} available at ${depot.id}`;
    }
  }
}

function arrive(s: OperationState, ctx: Ctx, v: Vehicle) {
  const d = s.deliveries.find(x => x.id === v.deliveryId);
  if (!d) return;
  const r = s.requests.find(x => x.id === d.requestId)!;
  d.status = 'delivered';
  d.deliveredAt = s.clock;
  r.delivered += d.quantity;
  const late = Math.round(s.clock - d.originalEta);
  log(s, {
    agent: 'Dispatch', kind: 'decision', severity: 'success',
    title: `Delivered to ${r.shelter}`,
    detail: `${v.id} delivered ${fmtQty(d.item, d.quantity)}${d.revisions ? ` after ${d.revisions} route revision${d.revisions > 1 ? 's' : ''}` : ''} (${late > 1 ? `${late} min later than first plan` : 'on plan'}). ${r.delivered >= r.quantity ? 'Request fulfilled.' : `${fmtQty(r.item, r.quantity - r.delivered)} still outstanding.`}`,
  });
  const depot = s.depots.find(x => x.id === v.depotId)!;
  const back = routeBetween(s, ctx, v.coordinate, depot.coordinate);
  v.deliveryId = null;
  v.previousRoute = null;
  if (back) Object.assign(v, { status: 'returning', route: back, progress: 0 });
  else {
    Object.assign(v, { status: 'held', route: null, progress: 0 });
    log(s, { agent: 'Routing', kind: 'alert', severity: 'warning', title: `${v.id} holding at ${r.area}`, detail: `No safe road back to ${depot.id}. The vehicle waits at the shelter until a route reopens.` });
  }
}

// ───────────────────────── disruptions ─────────────────────────

function closeRoadAt(s: OperationState, ctx: Ctx, at: Coordinate, radiusKm: number, label: string, reason: string) {
  const g = ctx.graph;
  const e = nearestEdge(g, at, 0.15);
  if (e < 0) return false;
  const name = g.names[g.roadName[g.road[e]]];
  const roads = new Set<number>([g.road[e]]);
  if (name) {
    // Close the named stretch (both carriageways) around the point.
    for (let x = 0; x < g.edgeCount; x++) {
      if (g.names[g.roadName[g.road[x]]] !== name) continue;
      if (distanceKm([g.midLon[x], g.midLat[x]], at) <= radiusKm) roads.add(g.road[x]);
    }
  }
  const already = blockedRoads(s);
  const fresh = [...roads].filter(r => !already.has(r));
  if (fresh.length === 0) return false;
  const coordinates = fresh.map(r => edgeCoords(g, g.roadEdges[g.roadEdgesStart[r]]));
  const closure = { id: `CL-${++s.seq}`, roads: fresh, label: `${label} · ${roadLabel(g, g.road[e])}`, coordinates, reason, t: s.clock };
  s.closures.push(closure);
  const affected = s.vehicles.filter(v => v.route && v.status !== 'available' && remainingRoads(v.route, v.progress).some(r => roads.has(r)));
  log(s, {
    agent: 'Routing', kind: 'alert', severity: 'critical',
    title: `${label}: ${roadLabel(g, g.road[e])}`,
    detail: `${reason}. ${fresh.length} road segment${fresh.length > 1 ? 's' : ''} closed in both directions. ${affected.length ? `${affected.length} active vehicle${affected.length > 1 ? 's' : ''} affected: ${affected.map(v => v.id).join(', ')}.` : 'No active vehicle uses it.'}`,
  });
  s.cycleRequested = closure.label;
  return true;
}

function bridgeClosure(s: OperationState, ctx: Ctx) {
  const g = ctx.graph;
  // Pick the busiest major road ahead of the highest-priority vehicle on the road.
  const active = s.vehicles
    .filter(v => v.status === 'en_route' && v.route)
    .map(v => ({ v, r: s.requests.find(r => r.id === s.deliveries.find(d => d.id === v.deliveryId)?.requestId)! }))
    .filter(x => x.r)
    .sort((a, b) => priorityScore(s, b.r) - priorityScore(s, a.r));
  let point: Coordinate | null = null;
  for (const { v } of active) {
    const edges = remainingEdges(v.route!, v.progress);
    if (edges.length < 8) continue;
    const window = edges.slice(Math.floor(edges.length * 0.3), Math.floor(edges.length * 0.7));
    const best = window
      .filter(e => g.names[g.roadName[g.road[e]]])
      .sort((a, b) => g.roadClass[g.road[a]] - g.roadClass[g.road[b]] || g.lenKm[b] - g.lenKm[a])[0];
    if (best !== undefined) { point = [g.midLon[best], g.midLat[best]]; break; }
  }
  point ??= s.theatre.fallbackClosure; // a major road near the centre when nothing is moving
  s.disruptions.bridge = true;
  closeRoadAt(s, ctx, point, 0.45, 'Bridge closure', 'Flyover deck closed for inspection after waterlogging');
}

// Conflict: hostilities reported across the busiest active corridor. Relief convoys are
// barred from the core (impassable) and slowed in a caution ring; shelters inside are held
// for a negotiated humanitarian corridor instead of sending a vehicle into danger.
function unsafeArea(s: OperationState, ctx: Ctx) {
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

function depotShortage(s: OperationState) {
  const byReserved = [...s.depots].sort((a, b) =>
    s.reservations.filter(r => r.depotId === b.id).reduce((x, r) => x + r.quantity, 0) -
    s.reservations.filter(r => r.depotId === a.id).reduce((x, r) => x + r.quantity, 0));
  const depot = byReserved[0] && s.reservations.some(r => r.depotId === byReserved[0].id) ? byReserved[0] : s.depots.find(d => d.id === 'DEP-B')!;
  const lost: string[] = [];
  for (const item of Object.keys(depot.stock) as Item[]) {
    const loss = Math.round(depot.stock[item] * 0.7);
    if (loss > 0) lost.push(fmtQty(item, loss));
    depot.stock[item] -= loss;
  }
  s.disruptions.shortage = true;
  log(s, {
    agent: 'Supply', kind: 'alert', severity: 'critical',
    title: `Stock loss at ${depot.id} ${depot.area}`,
    detail: `Ground-floor storage flooded. Written off: ${lost.join(', ')}. Reservations against this depot will be re-validated.`,
  });
  s.cycleRequested = `Stock loss at ${depot.id}`;
}

function rainSurge(s: OperationState, ctx: Ctx) {
  const rain = 88;
  s.weather = weatherFor(rain);
  s.zones = [...zonesFor(rain, s.theatre.lakes), ...s.zones.filter(z => z.kind === 'unsafe')];
  s.disruptions.surge = true;
  const hazard = hazardFor(ctx.graph, s.zones);
  let flooded = 0;
  for (let e = 0; e < hazard.length; e++) if (hazard[e] === Infinity) flooded++;
  const names = s.zones.filter(z => z.floodRadiusKm > 0 && z.kind !== 'unsafe').map(z => z.name);
  log(s, {
    agent: 'Weather', kind: 'alert', severity: 'critical',
    title: `Rainfall surge: ${rain} mm/h`,
    detail: `${names.length ? `${names.join(' and ')} overflowing` : 'Drains overwhelmed'}. ${Math.round(flooded / 2).toLocaleString('en-IN')} road segments inside the flood cores are now impassable; surrounding risk zones widened.`,
  });
  s.cycleRequested = 'Rainfall surge';
}

function sosRequest(s: OperationState) {
  const sos = s.theatre.sos;
  if (s.requests.some(r => r.shelter === sos.shelter)) return;
  const id = `REQ-${1041 + s.requests.length}`;
  s.requests.push({ ...sos, coordinate: [...sos.coordinate] as Coordinate, id, delivered: 0, createdAt: s.clock, unmet: 0, unmetReason: '' });
  s.disruptions.sos = true;
  log(s, { agent: 'Demand', kind: 'alert', severity: 'critical', title: `New SOS: ${sos.shelter}`, detail: `${id} · ${fmtQty(sos.item, sos.quantity)} for ${sos.people} people. ${sos.note}` });
  s.cycleRequested = `SOS from ${sos.area}`;
}

function reopen(s: OperationState, closureId: string) {
  const c = s.closures.find(x => x.id === closureId);
  if (!c) return;
  s.closures = s.closures.filter(x => x.id !== closureId);
  log(s, { agent: 'Routing', kind: 'decision', severity: 'success', title: `Reopened: ${c.label}`, detail: 'Field team cleared the road. Held vehicles will be re-routed.' });
  s.cycleRequested = `Reopened ${c.label}`;
}

// ───────────────────────── coordination cycle ─────────────────────────

function coordinate(s: OperationState, ctx: Ctx, trigger: string, ai?: AiPlan | { error: string }) {
  s.cycle++;
  s.cycleRequested = null;
  log(s, { agent: 'Coordinator', kind: 'decision', severity: 'info', title: `Coordination cycle ${s.cycle}`, detail: `Trigger: ${trigger}. Agents re-check weather, routes, stock, fleet and open demand.` });
  for (const r of s.requests) { r.unmet = 0; r.unmetReason = ''; }
  validateTrips(s, ctx, trigger);
  validateReservations(s);
  dispatchReservations(s, ctx);

  // Demand agent triage.
  const open = s.requests.filter(r => needOf(s, r) > 0).sort((a, b) => priorityScore(s, b) - priorityScore(s, a));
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
  // Guardrail: the model may reorder within a priority band, never put critical needs behind lower bands.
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

function destinationOf(s: OperationState, v: Vehicle): { to: Coordinate; label: string; delivery?: Delivery } {
  const delivery = s.deliveries.find(d => d.id === v.deliveryId && d.status !== 'delivered');
  if (delivery) {
    const r = s.requests.find(x => x.id === delivery.requestId)!;
    return { to: r.coordinate, label: r.shelter, delivery };
  }
  const depot = s.depots.find(d => d.id === v.depotId)!;
  return { to: depot.coordinate, label: depot.id };
}

/** Routing agent: every remaining route must avoid closures and flooded roads. */
function validateTrips(s: OperationState, ctx: Ctx, trigger: string) {
  const g = ctx.graph;
  const blocked = blockedRoads(s);
  const hazard = hazardFor(g, s.zones);
  for (const v of s.vehicles) {
    if (v.status === 'available') continue;
    const { to, label, delivery } = destinationOf(s, v);
    let cause = '';
    if (v.status === 'held') cause = 'Retrying held vehicle';
    else if (v.route) {
      const roads = remainingRoads(v.route, v.progress);
      const edges = remainingEdges(v.route, v.progress);
      const closure = roadsAhead(roads, blocked).some(r => blocked.has(r)) ? closureFor(s, roads) : undefined;
      // A vehicle already inside a flooded area is driving out of it: only flag
      // flooded segments that lie ahead, after it has reached dry road.
      const dry = edges.findIndex(e => hazard[e] !== Infinity);
      const ahead = dry < 0 ? [] : edges.slice(dry);
      const zone = ahead.some(e => hazard[e] === Infinity) ? floodedZoneFor(s, g, ahead) : null;
      if (closure) cause = closure.label;
      else if (zone) cause = zone.kind === 'unsafe' ? `Unsafe area near ${zone.name}` : `Flooding near ${zone.name}`;
    }
    if (!cause) continue;

    const beforeMinutes = v.route ? v.route.minutes * (1 - v.progress) : 0;
    const beforeKm = v.route ? v.route.distanceKm * (1 - v.progress) : 0;
    const next = routeBetween(s, ctx, v.coordinate, to);
    if (!delivery) {
      // Empty vehicle heading back to its depot.
      if (next) Object.assign(v, { route: next, progress: 0, status: 'returning', previousRoute: v.route ? remainingCoordinates(v.route, v.progress) : null });
      else Object.assign(v, { status: 'held' });
      log(s, { agent: 'Routing', kind: 'decision', severity: next ? 'info' : 'warning', title: `${v.id} return ${next ? 're-routed' : 'on hold'}`, detail: next ? `${cause}. New return path to ${label}: ${next.distanceKm.toFixed(1)} km, ${mins(next.minutes)}.` : `${cause}. No safe road back to ${label}; holding position.` });
      continue;
    }
    const r = s.requests.find(x => x.id === delivery.requestId)!;
    // A held vehicle that is still cut off stays held quietly: no duplicate revision or alert.
    if (v.status === 'held' && !next) continue;
    const rejected: RouteRevision['rejected'] = [];
    if (v.route && v.status !== 'held') rejected.push({ label: 'Current route', minutes: Math.round(beforeMinutes), reason: cause });
    const unsafe = findRoute(g, v.coordinate, to, { blockedRoads: blocked, hazard, ignoreHazard: true });
    if (unsafe && next && unsafe.minutes < next.minutes - 0.5) {
      const unsafeRisk = unsafe.edges.filter(e => hazard[e] > 1);
      if (unsafeRisk.length) {
        const flooded = unsafe.edges.some(e => hazard[e] === Infinity);
        rejected.push({ label: 'Shortest road path', minutes: Math.round(unsafe.minutes), reason: flooded ? 'passes through a flooded lake-side road' : `${unsafeRisk.length} segments inside a flood-risk zone` });
      }
    }
    const checks: Check[] = next ? [
      { label: 'Avoids every active closure', pass: !roadsAhead(next.roads, blocked).some(x => blocked.has(x)), detail: blocked.has(next.roads[0]) ? 'Backs out of the closed stretch first' : undefined },
      { label: 'No flooded road segments', pass: !next.edges.some(e => hazard[e] === Infinity) },
      { label: 'Follows the OSM road graph', pass: next.edges.length > 0 || next.distanceKm < 0.5 },
      { label: 'Cargo and vehicle unchanged', pass: true, detail: `${fmtQty(delivery.item, delivery.quantity)} on ${v.id}` },
    ] : [{ label: 'Safe road route exists', pass: false, detail: 'Every path is closed or flooded' }];
    const revision: RouteRevision = {
      id: `RV-${++s.seq}`, t: s.clock, deliveryId: delivery.id, vehicleId: v.id, shelter: r.shelter, trigger: cause,
      beforeMinutes, beforeKm, afterMinutes: next?.minutes ?? null, afterKm: next?.distanceKm ?? null, riskKm: next?.riskKm ?? 0,
      rejected, checks, outcome: next ? 'rerouted' : 'held',
    };
    s.revisions.push(revision);
    if (s.revisions.length > 40) s.revisions.shift();
    if (next) {
      v.previousRoute = v.route ? remainingCoordinates(v.route, v.progress) : null;
      Object.assign(v, { route: next, progress: 0, status: 'en_route' });
      delivery.status = 'en_route';
      delivery.revisions++;
      delivery.eta = s.clock + next.minutes;
      const delta = next.minutes - beforeMinutes;
      log(s, {
        agent: 'Routing', kind: 'decision', severity: 'warning',
        title: `${v.id} re-routed to ${r.shelter}`,
        detail: `${cause}. Detour ${next.distanceKm.toFixed(1)} km, ETA ${delta >= 0 ? '+' : ''}${Math.round(delta)} min (${mins(beforeMinutes)} → ${mins(next.minutes)})${next.riskKm > 0.05 ? `, ${next.riskKm.toFixed(1)} km in risk zones at reduced speed` : ''}.`,
        checks,
      });
    } else {
      Object.assign(v, { status: 'held' });
      delivery.status = 'held';
      log(s, { agent: 'Routing', kind: 'alert', severity: 'critical', title: `No safe route to ${r.shelter}`, detail: `${cause}. ${v.id} holds at a safe point with ${fmtQty(delivery.item, delivery.quantity)}. Escalated to the Coordinator; boat or air drop required if the road does not reopen.`, checks });
    }
    void trigger;
  }
}

/** Supply agent: reservations can never exceed what a depot actually holds. */
function validateReservations(s: OperationState) {
  for (const depot of s.depots) {
    for (const item of Object.keys(depot.stock) as Item[]) {
      let over = reservedAt(s, depot.id, item) - depot.stock[item];
      if (over <= 0) continue;
      const list = s.reservations
        .filter(r => r.depotId === depot.id && r.item === item)
        .sort((a, b) => priorityScore(s, s.requests.find(x => x.id === a.requestId)!) - priorityScore(s, s.requests.find(x => x.id === b.requestId)!));
      for (const res of list) {
        if (over <= 0) break;
        const cut = Math.min(res.quantity, over);
        res.quantity -= cut;
        over -= cut;
        const req = s.requests.find(x => x.id === res.requestId)!;
        log(s, { agent: 'Supply', kind: 'decision', severity: 'warning', title: `Reservation cut at ${depot.id}`, detail: `${fmtQty(item, cut)} for ${req.shelter} no longer exists in stock. Demand returned to the queue for re-sourcing.`, checks: [{ label: 'Reserved ≤ on-hand stock', pass: true, detail: `${depot.stock[item]} ${ITEMS[item].unit} on hand` }] });
      }
      s.reservations = s.reservations.filter(r => r.quantity > 0);
    }
  }
}

function idleVehicles(s: OperationState, depotId: string) {
  return s.vehicles.filter(v => v.status === 'available' && v.depotId === depotId).sort((a, b) => a.capacityKg - b.capacityKg);
}

function pickVehicle(s: OperationState, depotId: string, loadKg: number) {
  const idle = idleVehicles(s, depotId);
  return idle.find(v => v.capacityKg >= loadKg) ?? idle[idle.length - 1];
}

/** Dispatch agent: turn queued reservations into deliveries as vehicles free up. */
function dispatchReservations(s: OperationState, ctx: Ctx) {
  const queue = [...s.reservations].sort((a, b) => priorityScore(s, s.requests.find(x => x.id === b.requestId)!) - priorityScore(s, s.requests.find(x => x.id === a.requestId)!));
  for (const res of queue) {
    const depot = s.depots.find(d => d.id === res.depotId)!;
    const req = s.requests.find(r => r.id === res.requestId)!;
    while (res.quantity > 0) {
      const vehicle = pickVehicle(s, depot.id, res.quantity * ITEMS[res.item].kg);
      if (!vehicle) break;
      const route = routeBetween(s, ctx, depot.coordinate, req.coordinate);
      if (!route) break;
      const qty = Math.min(res.quantity, Math.floor(vehicle.capacityKg / ITEMS[res.item].kg));
      // The reservation's stock is handed to this delivery; commit checks account for it.
      if (!commitDelivery(s, ctx, req, depot, vehicle, route, qty, `Queued reservation released: ${vehicle.id} free at ${depot.id}`, qty)) break;
      res.quantity -= qty;
    }
  }
  s.reservations = s.reservations.filter(r => r.quantity > 0);
}

function allocate(s: OperationState, ctx: Ctx, r: ReliefRequest) {
  const item = r.item;
  const kg = ITEMS[item].kg;
  let remaining = needOf(s, r);
  const routes = new Map<string, Route | null>();
  for (let attempt = 0; remaining > 0 && attempt < 6; attempt++) {
    // Ignore token remnants (a 1-litre trip wastes a vehicle) unless that remnant covers the whole need.
    const worthwhile = Math.min(remaining, Math.max(1, Math.ceil(r.quantity * 0.05)));
    const stocked = s.depots.filter(d => available(s, d, item) >= worthwhile);
    if (stocked.length === 0) {
      r.unmet = remaining; r.unmetReason = `no ${ITEMS[item].label.toLowerCase()} left in any depot`;
      log(s, { agent: 'Supply', kind: 'alert', severity: 'critical', title: `Shortfall for ${r.shelter}`, detail: `${fmtQty(item, remaining)} cannot be sourced: every depot is out. Escalate for external resupply.` });
      return;
    }
    const options = stocked.map(d => {
      if (!routes.has(d.id)) routes.set(d.id, routeBetween(s, ctx, d.coordinate, r.coordinate));
      const route = routes.get(d.id)!;
      const vehicle = pickVehicle(s, d.id, remaining * kg);
      // Earliest time a vehicle from this depot is back: returning now, or after finishing its delivery.
      const back = s.vehicles.filter(v => v.depotId === d.id && v.route && (v.status === 'returning' || v.status === 'en_route'))
        .map(v => v.route!.minutes * (1 - v.progress) + (v.status === 'en_route' ? v.route!.minutes : 0));
      const wait = vehicle ? 0 : back.length ? Math.min(...back) + 5 : 90;
      return { depot: d, route, vehicle, wait, score: route ? route.minutes + wait : Infinity };
    });
    const reachable = options.filter(o => o.route);
    if (reachable.length === 0) {
      const unsafe = s.zones.find(z => z.kind === 'unsafe' && distanceKm(z.center, r.coordinate) < z.floodRadiusKm);
      if (unsafe) {
        r.unmet = remaining; r.unmetReason = 'inside an unsafe area: awaiting a humanitarian corridor';
        log(s, { agent: 'Routing', kind: 'alert', severity: 'critical', title: `${r.shelter} inside unsafe area`, detail: `No convoy is sent into reported hostilities. ${fmtQty(item, remaining)} held; request a negotiated humanitarian corridor or a pause in fighting, then re-plan.` });
        return;
      }
      r.unmet = remaining; r.unmetReason = 'no safe road route from any depot';
      log(s, { agent: 'Routing', kind: 'alert', severity: 'critical', title: `${r.shelter} unreachable by road`, detail: `All depot routes cross closures or flooded roads. ${fmtQty(item, remaining)} unmet; recommend boat team or air drop.` });
      return;
    }
    reachable.sort((a, b) => a.score - b.score);
    const best = reachable[0];
    const route = best.route!;
    if (attempt === 0) {
      log(s, {
        agent: 'Supply', kind: 'proposal', severity: 'info', title: `Sourcing for ${r.shelter}`,
        detail: options.map(o => `${o.depot.id}: ${available(s, o.depot, item)} ${ITEMS[item].unit}${o.route ? `, ${mins(o.route.minutes)}${o.wait ? ` + ${mins(o.wait)} wait` : ''}` : ', no safe route'}`).join(' · ') + `. Chosen ${best.depot.id}.`,
      });
    }
    let qty = Math.min(remaining, available(s, best.depot, item));
    if (best.vehicle) {
      qty = Math.min(qty, Math.floor(best.vehicle.capacityKg / kg));
      if (!commitDelivery(s, ctx, r, best.depot, best.vehicle, route, qty, `Fastest safe source for ${r.priority} need`, 0)) return;
    } else {
      s.reservations.push({ id: `RS-${++s.seq}`, requestId: r.id, depotId: best.depot.id, item, quantity: qty, createdAt: s.clock });
      log(s, { agent: 'Supply', kind: 'decision', severity: 'info', title: `Reserved at ${best.depot.id}`, detail: `${fmtQty(item, qty)} held for ${r.shelter}. No idle vehicle at ${best.depot.id}; dispatch in about ${mins(best.wait)}.`, checks: [{ label: 'Reservation ≤ available stock', pass: true }] });
    }
    remaining -= qty;
  }
  if (remaining > 0) { r.unmet = remaining; r.unmetReason = 'allocation limit reached this cycle'; }
}

/** Constraint gate. Nothing reaches state unless every check passes. */
function commitDelivery(s: OperationState, ctx: Ctx, r: ReliefRequest, depot: Depot, v: Vehicle, route: Route, qty: number, reason: string, fromReservation: number) {
  const g = ctx.graph;
  const blocked = blockedRoads(s);
  const hazard = hazardFor(g, s.zones);
  const kg = ITEMS[r.item].kg;
  const c = committed(s, r.id);
  const checks: Check[] = [
    { label: 'Stock on hand', pass: depot.stock[r.item] - (reservedAt(s, depot.id, r.item) - fromReservation) >= qty, detail: `${depot.stock[r.item]} ${ITEMS[r.item].unit} at ${depot.id}` },
    { label: 'Vehicle capacity', pass: qty * kg <= v.capacityKg, detail: `${Math.round(qty * kg)} / ${v.capacityKg} kg` },
    { label: 'Vehicle idle at depot', pass: v.status === 'available' && v.depotId === depot.id },
    { label: 'Route avoids closures', pass: !route.roads.some(x => blocked.has(x)) },
    { label: 'Route avoids flooded roads', pass: !route.edges.some(e => hazard[e] === Infinity) },
    { label: 'No over-commitment', pass: r.delivered + c.inTransit + c.reserved - fromReservation + qty <= r.quantity, detail: `${r.delivered + c.inTransit + c.reserved - fromReservation + qty} / ${r.quantity}` },
    { label: 'Positive quantity', pass: qty > 0 },
  ];
  if (!checks.every(x => x.pass)) {
    log(s, { agent: 'Coordinator', kind: 'check', severity: 'critical', title: `Dispatch rejected for ${r.shelter}`, detail: 'A proposed assignment failed a hard constraint and was not committed.', checks });
    return false;
  }
  depot.stock[r.item] -= qty;
  const d: Delivery = {
    id: `DL-${++s.seq}`, requestId: r.id, depotId: depot.id, vehicleId: v.id, item: r.item, quantity: qty,
    status: 'en_route', createdAt: s.clock, eta: s.clock + route.minutes, originalEta: s.clock + route.minutes, revisions: 0, reason,
  };
  s.deliveries.push(d);
  Object.assign(v, { status: 'en_route', route, progress: 0, deliveryId: d.id, previousRoute: null, coordinate: [...depot.coordinate] });
  log(s, {
    agent: 'Dispatch', kind: 'decision', severity: 'success',
    title: `${v.id} dispatched to ${r.shelter}`,
    detail: `${fmtQty(r.item, qty)} from ${depot.id} · ${route.distanceKm.toFixed(1)} km · ETA ${mins(route.minutes)}${route.riskKm > 0.05 ? ` · ${route.riskKm.toFixed(1)} km slow-driving in risk zones` : ''}. ${reason}.`,
    checks,
  });
  return true;
}

// ───────────────────────── selectors ─────────────────────────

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
