// Stock and commitment ledger: read-only queries over the operation state, shared by every agent.
import type { Depot, Item, OperationState, ReliefRequest } from './types';

/** Quantity of a request already on a vehicle (in transit) or held at a depot (reserved). */
export function committed(s: OperationState, requestId: string) {
  let inTransit = 0, reserved = 0;
  for (const d of s.deliveries) if (d.requestId === requestId && d.status !== 'delivered') inTransit += d.quantity;
  for (const r of s.reservations) if (r.requestId === requestId) reserved += r.quantity;
  return { inTransit, reserved };
}

/** What a request still needs after deliveries, vehicles en route and reservations. */
export function needOf(s: OperationState, r: ReliefRequest) {
  const c = committed(s, r.id);
  return Math.max(0, r.quantity - r.delivered - c.inTransit - c.reserved);
}

/** Stock at a depot already promised to queued reservations. */
export function reservedAt(s: OperationState, depotId: string, item: Item) {
  return s.reservations.filter(r => r.depotId === depotId && r.item === item).reduce((a, r) => a + r.quantity, 0);
}

/** Stock a depot can still promise: on hand minus reserved, never negative. */
export function available(s: OperationState, depot: Depot, item: Item) {
  return Math.max(0, depot.stock[item] - reservedAt(s, depot.id, item));
}
