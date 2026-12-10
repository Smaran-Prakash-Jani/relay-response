// Supply agent: sources each need from the best depot and keeps reservations within real stock.
import { fmtQty, log, mins, type Ctx } from '../core';
import { distanceKm } from '../graph';
import { available, needOf, reservedAt } from '../ledger';
import { ITEMS, type Item, type OperationState, type ReliefRequest, type Route } from '../types';
import { priorityScore } from './demand';
import { commitDelivery, pickVehicle } from './dispatch';
import { routeBetween } from './routing';

/** Reservations can never exceed what a depot holds: cut the least urgent ones back to real stock. */
export function validateReservations(s: OperationState) {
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

/** Disruption: 70% of the most-committed depot's stock is written off after its storage floods. */
export function depotShortage(s: OperationState) {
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

/**
 * Source one need: compare depots by safe route time plus the wait for a vehicle, dispatch now
 * through the constraint gate, or reserve stock until a vehicle returns. Large needs split across depots.
 */
export function allocate(s: OperationState, ctx: Ctx, r: ReliefRequest) {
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
