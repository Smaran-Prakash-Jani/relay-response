// Demand agent: scores and ranks open shelter needs, and takes in new SOS requests.
import { fmtQty, log, type Ctx } from '../core';
import { distanceKm, nearestNodes } from '../graph';
import { needOf } from '../ledger';
import { PRIORITY_WEIGHT } from '../scenario';
import { ITEMS, type CitizenIntake, type Coordinate, type Item, type OperationState, type Priority, type ReliefRequest } from '../types';

/** Score within a priority band; use comparePriority for ordering across bands. */
export function priorityScore(s: OperationState, r: ReliefRequest) {
  return PRIORITY_WEIGHT[r.priority] * 100 + r.people / 10 + ITEMS[r.item].urgency + (s.clock - r.createdAt) * 0.2;
}

/** Sort critical before high before normal, regardless of size or waiting time. */
export function comparePriority(s: OperationState, a: ReliefRequest, b: ReliefRequest) {
  return PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
    || priorityScore(s, b) - priorityScore(s, a);
}

/** Every request that still needs supplies, most urgent first. */
export function triage(s: OperationState) {
  return s.requests.filter(r => needOf(s, r) > 0).sort((a, b) => comparePriority(s, a, b));
}

/** Disruption: the theatre's hospital sends an SOS. Registered once, then triaged like any other need. */
export function sosRequest(s: OperationState) {
  const sos = s.theatre.sos;
  if (s.requests.some(r => r.shelter === sos.shelter)) return;
  const id = `REQ-${1041 + s.requests.length}`;
  s.requests.push({ ...sos, coordinate: [...sos.coordinate] as Coordinate, id, delivered: 0, createdAt: s.clock, unmet: 0, unmetReason: '' });
  s.disruptions.sos = true;
  log(s, { agent: 'Demand', kind: 'alert', severity: 'critical', title: `New SOS: ${sos.shelter}`, detail: `${id} · ${fmtQty(sos.item, sos.quantity)} for ${sos.people} people. ${sos.note}` });
  s.cycleRequested = `SOS from ${sos.area}`;
}

export const TRACKING_RE = /^RLY-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
export const ITEM_SUFFIX: Record<Item, string> = { water: 'W', food: 'F', medical: 'M', blankets: 'B' };
const PRIORITIES: Priority[] = ['critical', 'high', 'normal'];
const MAX_QTY = 5000;
const MAX_PEOPLE = 50_000;
/** A citizen must be within this distance of a drivable road in the theatre graph. */
const MAX_ROAD_KM = 1.5;

/** Engine request id for one item of a citizen request. */
export const intakeRequestId = (tracking: string, item: Item) => `${tracking}-${ITEM_SUFFIX[item]}`;

/**
 * A citizen request from the public intake page. Untrusted input: every field is
 * validated here, inside the engine, whatever the page already checked.
 * Accepted needs are triaged like any shelter request; refusals are recorded
 * so the citizen's tracking page can say why.
 */
export function intakeRequest(s: OperationState, ctx: Ctx, x: CitizenIntake) {
  const reject = (reason: string) => {
    if (TRACKING_RE.test(String(x?.tracking))) s.intakeRejected[x.tracking] = reason;
    log(s, { agent: 'Demand', kind: 'check', severity: 'warning', title: 'Citizen request refused', detail: `${TRACKING_RE.test(String(x?.tracking)) ? x.tracking : 'Unknown code'}: ${reason}.` });
  };
  if (!x || typeof x !== 'object' || !TRACKING_RE.test(String(x.tracking))) return reject('malformed tracking code');
  if (s.requests.some(r => r.id.startsWith(`${x.tracking}-`))) return;
  const c = x.coordinate;
  if (!Array.isArray(c) || c.length !== 2 || !c.every(Number.isFinite)) return reject('no usable location');
  const [[w, so], [e, n]] = s.theatre.bounds;
  if (c[0] < w || c[0] > e || c[1] < so || c[1] > n) return reject(`location is outside the current operation area (${s.theatre.name})`);
  const node = nearestNodes(ctx.graph, c as Coordinate, 1)[0];
  if (node === undefined || distanceKm(c as Coordinate, [ctx.graph.lon[node], ctx.graph.lat[node]]) > MAX_ROAD_KM) return reject('no drivable road within 1.5 km; escalated for boat or air drop');
  if (!PRIORITIES.includes(x.priority)) return reject('unknown priority');
  const people = Number(x.people);
  if (!Number.isSafeInteger(people) || people < 1 || people > MAX_PEOPLE) return reject('number of people must be between 1 and 50,000');
  const items = Array.isArray(x.items) ? x.items : [];
  const seen = new Set<Item>();
  for (const it of items) {
    if (!it || !(it.item in ITEMS) || seen.has(it.item)) return reject('unknown or repeated supply item');
    if (!Number.isSafeInteger(it.quantity) || it.quantity < 1 || it.quantity > MAX_QTY) return reject(`quantity must be a whole number from 1 to ${MAX_QTY.toLocaleString('en-IN')}`);
    seen.add(it.item);
  }
  if (!seen.size) return reject('no supplies requested');

  const place = String(x.place ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'pinned location';
  const note = String(x.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 280);
  delete s.intakeRejected[x.tracking];
  for (const it of items) {
    s.requests.push({
      id: intakeRequestId(x.tracking, it.item), shelter: `Citizen · ${place}`, area: place,
      coordinate: [c[0], c[1]], item: it.item, quantity: it.quantity, delivered: 0, people, priority: x.priority,
      createdAt: s.clock, note: note || 'Citizen request via RELAY intake.', unmet: 0, unmetReason: '',
    });
  }
  log(s, {
    agent: 'Demand', kind: 'alert', severity: x.priority === 'critical' ? 'critical' : 'warning',
    title: `Citizen request ${x.tracking}`,
    detail: `${place} · ${people} people · ${items.map(it => fmtQty(it.item, it.quantity)).join(', ')} · ${x.priority}.`,
    checks: [
      { label: 'Inside operation area', pass: true },
      { label: 'Road within 1.5 km', pass: true },
      { label: 'Quantities within limits', pass: true },
    ],
  });
  s.cycleRequested = `Citizen request from ${place}`;
}
