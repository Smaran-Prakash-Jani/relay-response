// Shared plumbing for the agents: the engine context, the audit log and formatting helpers.
import type { Graph } from './graph';
import { ITEMS, type ActivityEvent, type Item, type OperationState } from './types';

/** Everything an agent needs besides the state: the road graph of the current theatre. */
export interface Ctx { graph: Graph }

const MAX_EVENTS = 400;

/** Append to the audit log. A standing alert (same title and detail as a recent one) is not repeated every cycle. */
export function log(s: OperationState, ev: Omit<ActivityEvent, 'id' | 't' | 'cycle'>) {
  if (ev.kind === 'alert' && s.events.slice(-60).some(e => e.title === ev.title && e.detail === ev.detail)) return;
  s.events.push({ ...ev, id: `EV-${++s.seq}`, t: s.clock, cycle: s.cycle });
  if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
}

export const fmtQty = (item: Item, q: number) => `${Math.round(q).toLocaleString('en-IN')} ${ITEMS[item].noun}`;
export const mins = (m: number) => `${Math.round(m)} min`;
