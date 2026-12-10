// Demand agent: scores and ranks open shelter needs, and takes in new SOS requests.
import { fmtQty, log } from '../core';
import { needOf } from '../ledger';
import { PRIORITY_WEIGHT } from '../scenario';
import { ITEMS, type Coordinate, type OperationState, type ReliefRequest } from '../types';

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
