// RELAY scenario engine. Six agents propose; the constraint gate decides.
// Every state change goes through apply(), which is pure: it returns a new state.
//
//   agents/weather.ts      rainfall → flood zones and per-road hazard
//   agents/demand.ts       priority scoring, triage, SOS intake
//   agents/supply.ts       depot sourcing, reservations kept within real stock
//   agents/routing.ts      safe routes, closures, re-planning of active trips
//   agents/dispatch.ts     vehicle assignment, fleet movement, the commitDelivery() gate
//   agents/coordinator.ts  the coordination cycle, the AI ranking guardrail, unsafe areas
import { coordinate, unsafeArea, type AiPlan } from './agents/coordinator';
import { intakeRequest, sosRequest } from './agents/demand';
import { tick } from './agents/dispatch';
import { bridgeClosure, closeRoadAt, reopen, validateTrips } from './agents/routing';
import { depotShortage, validateReservations } from './agents/supply';
import { rainSurge } from './agents/weather';
import type { Ctx } from './core';
import type { CitizenIntake, Coordinate, OperationState } from './types';

export type { AiPlan } from './agents/coordinator';
export type { Ctx } from './core';
export { intakeRequestId, priorityScore, TRACKING_RE } from './agents/demand';
export { blockedRoads } from './agents/routing';
export { hazardFor } from './agents/weather';
export { fmtQty } from './core';
export { available, committed, needOf, reservedAt } from './ledger';
export { aiSnapshot, autonomyLedger, metrics, requestStatus } from './selectors';

/** Scenario disruptions a person (or the Autopilot) can inject. */
export type Disruption = 'bridgeClosure' | 'depotShortage' | 'rainSurge' | 'sosRequest' | 'unsafeArea';

export type Command =
  | { type: 'coordinate'; id: string; trigger: string; ai?: AiPlan | { error: string } }
  | { type: 'tick'; minutes: number }
  | { type: 'closeRoadAt'; id: string; coordinate: Coordinate }
  | { type: 'reopen'; id: string; closureId: string }
  | { type: 'intake'; id: string; intake: CitizenIntake }
  | { type: Disruption; id: string };

/** Apply one command. Commands with an id are idempotent: a repeated id returns the state unchanged. */
export function apply(state: OperationState, cmd: Command, ctx: Ctx): OperationState {
  if ('id' in cmd && state.applied.includes(cmd.id)) return state;
  const s = structuredClone(state);
  if ('id' in cmd) {
    s.applied.push(cmd.id);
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
    case 'intake': intakeRequest(s, ctx, cmd.intake); break;
  }
  // Safety and stock invariants must hold before another simulation tick, even
  // when the UI is awaiting an advisory model response.
  if (cmd.type === 'closeRoadAt' || cmd.type === 'bridgeClosure' ||
      cmd.type === 'rainSurge' || cmd.type === 'unsafeArea' || cmd.type === 'reopen') {
    validateTrips(s, ctx);
  }
  if (cmd.type === 'depotShortage') validateReservations(s);
  s.revision++;
  return s;
}
