// Routing agent: safe road routes, road closures, and re-planning of every active trip.
import { fmtQty, log, mins, type Ctx } from '../core';
import {
  distanceKm, edgeCoords, findRoute, nearestEdge, remainingCoordinates, remainingEdges, remainingRoads, roadLabel,
} from '../graph';
import type { Check, Coordinate, Delivery, OperationState, Route, RouteRevision, Vehicle } from '../types';
import { comparePriority } from './demand';
import { floodedZoneFor, hazardFor } from './weather';

/** Every road id under an active closure. */
export function blockedRoads(s: OperationState) {
  const set = new Set<number>();
  for (const c of s.closures) for (const r of c.roads) set.add(r);
  return set;
}

/** Shared gate for every new route, regardless of which agent requested it. */
export function routeSafetyChecks(s: OperationState, ctx: Ctx, route: Route): Check[] {
  const g = ctx.graph;
  const blocked = blockedRoads(s);
  const hazard = hazardFor(g, s.zones);
  const validEdges = route.edges.every(e => Number.isInteger(e) && e >= 0 && e < g.edgeCount);
  return [
    { label: 'Route avoids closures', pass: validEdges && route.edges.every(e => !blocked.has(g.road[e])) },
    { label: 'Route avoids flooded roads', pass: validEdges && route.edges.every(e => Number.isFinite(hazard[e])) },
    { label: 'Follows the OSM road graph', pass: validEdges && route.edges.every((e, i) => i === 0 || g.from[e] === g.to[route.edges[i - 1]]) && (route.edges.length > 0 || route.distanceKm < 0.05) },
    { label: 'Route has finite travel time', pass: Number.isFinite(route.minutes) && route.minutes > 0 },
  ];
}

/** Fastest road route that avoids closures and flooded edges, slowed through risk zones. Null if none exists. */
export function routeBetween(s: OperationState, ctx: Ctx, from: Coordinate, to: Coordinate) {
  // An unverified off-road connector must not be used to escape or enter a core.
  if (s.zones.some(z => z.floodRadiusKm > 0 &&
      (distanceKm(from, z.center) < z.floodRadiusKm || distanceKm(to, z.center) < z.floodRadiusKm))) return null;
  const route = findRoute(ctx.graph, from, to, { blockedRoads: blockedRoads(s), hazard: hazardFor(ctx.graph, s.zones) });
  return route && routeSafetyChecks(s, ctx, route).every(c => c.pass) ? route : null;
}

function closureFor(s: OperationState, roads: number[]) {
  const set = new Set(roads);
  return s.closures.find(c => c.roads.some(r => set.has(r)));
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

/** Close the named road stretch (both carriageways) around a point. Returns false if nothing new closed. */
export function closeRoadAt(s: OperationState, ctx: Ctx, at: Coordinate, radiusKm: number, label: string, reason: string) {
  const g = ctx.graph;
  const e = nearestEdge(g, at, 0.15);
  if (e < 0) return false;
  const name = g.names[g.roadName[g.road[e]]];
  const roads = new Set<number>([g.road[e]]);
  if (name) {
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

/** Disruption: the busiest major road ahead of the highest-priority loaded vehicle closes. */
export function bridgeClosure(s: OperationState, ctx: Ctx) {
  const g = ctx.graph;
  const active = s.vehicles
    .filter(v => v.status === 'en_route' && v.route)
    .map(v => ({ v, r: s.requests.find(r => r.id === s.deliveries.find(d => d.id === v.deliveryId)?.requestId)! }))
    .filter(x => x.r)
    .sort((a, b) => comparePriority(s, a.r, b.r));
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

export function reopen(s: OperationState, closureId: string) {
  const c = s.closures.find(x => x.id === closureId);
  if (!c) return;
  s.closures = s.closures.filter(x => x.id !== closureId);
  log(s, { agent: 'Routing', kind: 'decision', severity: 'success', title: `Reopened: ${c.label}`, detail: 'Field team cleared the road. Held vehicles will be re-routed.' });
  s.cycleRequested = `Reopened ${c.label}`;
}

/** Every remaining route must avoid closures and flooded roads: re-route with evidence, or hold and escalate. */
export function validateTrips(s: OperationState, ctx: Ctx) {
  const g = ctx.graph;
  const blocked = blockedRoads(s);
  const hazard = hazardFor(g, s.zones);
  for (const v of s.vehicles) {
    if (v.status === 'available') continue;
    const { to, label, delivery } = destinationOf(s, v);
    let cause = '';
    if (v.status === 'held') cause = 'Retrying held vehicle';
    else if (s.zones.some(z => z.floodRadiusKm > 0 && (distanceKm(v.coordinate, z.center) < z.floodRadiusKm || distanceKm(to, z.center) < z.floodRadiusKm))) cause = 'Vehicle or destination inside an impassable zone';
    else if (v.route) {
      const roads = remainingRoads(v.route, v.progress);
      const edges = remainingEdges(v.route, v.progress);
      const closure = roads.some(r => blocked.has(r)) ? closureFor(s, roads) : undefined;
      const zone = edges.some(e => !Number.isFinite(hazard[e])) ? floodedZoneFor(s, g, edges) : null;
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
      ...routeSafetyChecks(s, ctx, next),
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
  }
}
