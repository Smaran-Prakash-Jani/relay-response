// Dispatch agent: assigns vehicles, moves the fleet, and owns the constraint gate (commitDelivery).
import { fmtQty, log, mins, type Ctx } from '../core';
import { positionAlong } from '../graph';
import { committed, needOf, reservedAt } from '../ledger';
import { ITEMS, type Check, type Delivery, type Depot, type OperationState, type ReliefRequest, type Route, type Vehicle } from '../types';
import { priorityScore } from './demand';
import { blockedRoads, routeBetween } from './routing';
import { hazardFor } from './weather';

/** Advance the simulation clock: move vehicles along their routes, deliver, and return them to depot. */
export function tick(s: OperationState, ctx: Ctx, minutes: number) {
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

function idleVehicles(s: OperationState, depotId: string) {
  return s.vehicles.filter(v => v.status === 'available' && v.depotId === depotId).sort((a, b) => a.capacityKg - b.capacityKg);
}

/** The smallest idle vehicle at the depot that can carry the load, else the largest idle one. */
export function pickVehicle(s: OperationState, depotId: string, loadKg: number) {
  const idle = idleVehicles(s, depotId);
  return idle.find(v => v.capacityKg >= loadKg) ?? idle[idle.length - 1];
}

/** Turn queued reservations into deliveries as vehicles free up, most urgent first. */
export function dispatchReservations(s: OperationState, ctx: Ctx) {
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

/** Constraint gate: the only way a delivery is created. Nothing reaches state unless every check passes. */
export function commitDelivery(s: OperationState, ctx: Ctx, r: ReliefRequest, depot: Depot, v: Vehicle, route: Route, qty: number, reason: string, fromReservation: number) {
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
