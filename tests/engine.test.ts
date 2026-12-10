import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGraph, findRoute, distanceKm, remainingEdges } from '../src/engine/graph';
import { apply, autonomyLedger, blockedRoads, hazardFor, committed, metrics, type Command } from '../src/engine/engine';
import { createScenario } from '../src/engine/scenario';
import { triage } from '../src/engine/agents/demand';
import { ITEMS, type OperationState } from '../src/engine/types';

const buf = readFileSync(new URL('../public/data/graph.bin', import.meta.url));
const meta = JSON.parse(readFileSync(new URL('../public/data/graph-names.json', import.meta.url), 'utf8'));
const graph = parseGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), meta);
const ctx = { graph };
let n = 0;
const run = (s: OperationState, c: Command | Omit<Command, 'id'>) => apply(s, { id: `t-${++n}`, ...c } as Command, ctx);
const coordinate = (s: OperationState) => run(s, { type: 'coordinate', trigger: 'test' });
const tickN = (s: OperationState, minutes: number) => { for (let i = 0; i < minutes; i++) s = apply(s, { type: 'tick', minutes: 1 }, ctx); return s; };

/** Invariants that must hold after every command. */
function assertInvariants(s: OperationState) {
  for (const d of s.depots) for (const [item, q] of Object.entries(d.stock)) assert.ok(q >= 0, `${d.id} ${item} stock negative`);
  for (const r of s.requests) {
    const c = committed(s, r.id);
    assert.ok(r.delivered + c.inTransit + c.reserved <= r.quantity, `${r.id} over-committed`);
  }
  for (const d of s.depots) for (const item of Object.keys(d.stock) as Array<keyof typeof ITEMS>) {
    const reserved = s.reservations.filter(x => x.depotId === d.id && x.item === item).reduce((a, x) => a + x.quantity, 0);
    assert.ok(reserved <= d.stock[item], `${d.id} ${item} reservations exceed stock`);
  }
  const blocked = blockedRoads(s);
  const hazard = hazardFor(graph, s.zones);
  for (const v of s.vehicles) {
    if (v.status !== 'en_route' && v.status !== 'returning') continue;
    assert.ok(v.route, `${v.id} moving without a route`);
    const ahead = remainingEdges(v.route!, v.progress);
    assert.ok(ahead.every(e => !blocked.has(graph.road[e])), `${v.id} route uses a closed road`);
    assert.ok(ahead.every(e => Number.isFinite(hazard[e])), `${v.id} route uses an impassable edge`);
  }
  const busy = s.deliveries.filter(d => d.status !== 'delivered').map(d => d.vehicleId);
  assert.equal(new Set(busy).size, busy.length, 'vehicle carries two deliveries');
  for (const d of s.deliveries) assert.ok(d.quantity * ITEMS[d.item].kg <= s.vehicles.find(v => v.id === d.vehicleId)!.capacityKg, 'capacity exceeded');
}

test('graph loads and routes follow roads', () => {
  assert.ok(graph.nodeCount > 50000);
  const route = findRoute(graph, [77.6325, 12.9166], [77.6735, 12.9297]);
  assert.ok(route, 'route exists');
  assert.ok(route!.edges.length > 10);
  for (let i = 1; i < route!.edges.length; i++) assert.equal(graph.from[route!.edges[i]], graph.to[route!.edges[i - 1]], 'edges are contiguous');
  assert.ok(route!.distanceKm > 3 && route!.distanceKm < 15, `distance ${route!.distanceKm}`);
});

test('first cycle dispatches by priority without breaking constraints', () => {
  const s = coordinate(createScenario());
  assertInvariants(s);
  assert.ok(s.deliveries.length >= 7, `deliveries ${s.deliveries.length}`);
  const critical = s.requests.filter(r => r.priority === 'critical');
  for (const r of critical) assert.ok(committed(s, r.id).inTransit > 0, `${r.id} critical not dispatched`);
  assert.equal(metrics(s).unmetUnits, 0);
});

test('coordination is idempotent', () => {
  const once = coordinate(createScenario());
  const twice = coordinate(once);
  assert.equal(twice.deliveries.length, once.deliveries.length);
  assert.equal(twice.reservations.length, once.reservations.length);
  const same = apply(once, { type: 'coordinate', id: 't-dup', trigger: 'x' }, ctx);
  const again = apply(same, { type: 'coordinate', id: 't-dup', trigger: 'x' }, ctx);
  assert.equal(again, same, 'a repeated command id is ignored');
});

test('bridge closure reroutes affected vehicles around the closed roads', () => {
  let s = tickN(coordinate(createScenario()), 3);
  s = run(s, { type: 'bridgeClosure' });
  assert.equal(s.closures.length, 1);
  assertInvariants(s); // before the coordinator or model is allowed to run
  assertInvariants(tickN(s, 1));
  s = coordinate(s);
  assertInvariants(s);
  assert.ok(s.revisions.length >= 1, 'at least one route revision');
  const rv = s.revisions[0];
  assert.ok(rv.checks.every(c => c.pass) || rv.outcome === 'held');
});

test('stock loss re-sources reservations and reports shortfalls', () => {
  let s = coordinate(createScenario());
  s = run(s, { type: 'depotShortage' });
  assertInvariants(s); // stock invariants hold atomically
  s = coordinate(s);
  assertInvariants(s);
  s = run(s, { type: 'sosRequest' });
  s = coordinate(s);
  assertInvariants(s);
  const sos = s.requests.find(r => r.shelter.includes('hospital'))!;
  const c = committed(s, sos.id);
  assert.equal(c.inTransit + c.reserved + sos.unmet, sos.quantity, 'SOS need is either planned or reported unmet');
});

test('rain surge closes flooded roads and nothing drives through them', () => {
  let s = tickN(coordinate(createScenario()), 2);
  s = run(s, { type: 'rainSurge' });
  assertInvariants(s);
  assertInvariants(tickN(s, 1));
  s = coordinate(s);
  assertInvariants(s);
  const hazard = hazardFor(graph, s.zones);
  for (const v of s.vehicles) {
    if (v.status !== 'en_route' || !v.route) continue;
    const flooded = remainingEdges(v.route, v.progress).filter(e => hazard[e] === Infinity).length;
    assert.equal(flooded, 0, `${v.id} drives through flood water`);
  }
});

test('unsafe area (conflict) bars convoys from the core and survives a rain surge', () => {
  let s = tickN(coordinate(createScenario()), 3);
  s = run(s, { type: 'unsafeArea' });
  const zone = s.zones.find(z => z.kind === 'unsafe');
  assert.ok(zone, 'unsafe zone declared');
  assert.ok(s.events.some(e => e.title.startsWith('Unsafe area declared')));
  s = coordinate(s);
  assertInvariants(s);
  s = run(s, { type: 'unsafeArea' });
  assert.equal(s.zones.filter(z => z.kind === 'unsafe').length, 1, 'declaring twice is a no-op');
  s = coordinate(run(s, { type: 'rainSurge' }));
  assert.ok(s.zones.some(z => z.kind === 'unsafe'), 'rain surge keeps the unsafe area');
  const hazard = hazardFor(graph, s.zones);
  for (const v of s.vehicles) {
    if (!v.route || v.status === 'available' || v.status === 'held') continue;
    const ahead = remainingEdges(v.route, v.progress);
    const dry = ahead.findIndex(e => hazard[e] !== Infinity);
    assert.ok(dry < 0 || ahead.slice(dry).every(e => hazard[e] !== Infinity), `${v.id} plans no drive into the unsafe or flooded core`);
  }
  for (const r of s.requests) {
    if (distanceKm(r.coordinate, zone!.center) < zone!.floodRadiusKm && r.delivered < r.quantity && r.unmet > 0) assert.match(r.unmetReason, /humanitarian corridor/);
  }
  s = tickN(s, 120);
  assertInvariants(s);
});

test('full run delivers everything reachable', () => {
  let s = coordinate(createScenario());
  for (let i = 0; i < 240; i++) {
    s = apply(s, { type: 'tick', minutes: 1 }, ctx);
    if (s.cycleRequested) s = coordinate(s);
    assertInvariants(s);
  }
  const m = metrics(s);
  assert.equal(m.fulfilled, s.requests.length, `fulfilled ${m.fulfilled}/${s.requests.length}`);
});

test('autonomy ledger counts agent work from the audit log', () => {
  let s = createScenario();
  assert.deepEqual(autonomyLedger(s), { cycles: 0, decisions: 0, dispatches: 0, checksPassed: 0, checksCaught: 0, reroutes: 0, rejectedPaths: 0, aiRankings: 0, aiCorrections: 0 });
  s = tickN(coordinate(s), 3);
  s = coordinate(run(s, { type: 'bridgeClosure' }));
  const l = autonomyLedger(s);
  assert.ok(l.cycles >= 2 && l.decisions > 0 && l.checksPassed > 0);
  assert.equal(l.dispatches, s.deliveries.length);
  assert.equal(l.reroutes, s.revisions.length);
  assert.ok(l.rejectedPaths >= l.reroutes, 'every revision rejects at least the current route');
});

test('priority bands cannot be overridden by population or age', () => {
  const s = createScenario();
  const normal = s.requests.find(r => r.priority === 'normal')!;
  normal.people = 100_000;
  normal.createdAt = -10_000;
  const order = triage(s);
  assert.equal(order[0].priority, 'critical');
  assert.ok(order.slice(order.indexOf(normal)).every(r => r.priority === 'normal'));
});

test('old command IDs remain idempotent for the operation lifetime', () => {
  let s = createScenario();
  const original: Command = { type: 'reopen', id: 'old-command', closureId: 'missing' };
  s = apply(s, original, ctx);
  for (let i = 0; i < 301; i++) {
    s = apply(s, { type: 'reopen', id: `later-${i}`, closureId: 'missing' }, ctx);
  }
  assert.equal(apply(s, original, ctx), s);
});

test('event ids stay unique', () => {
  let s = coordinate(createScenario());
  s = run(s, { type: 'bridgeClosure' });
  const ids = s.events.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('AI brief grounding rejects invented numbers', async () => {
  const { unsupportedNumbers } = await import('../server/ai');
  const data = JSON.stringify({ vehicles: 8, people: 1920, rain: 42, km: 5.2 });
  assert.deepEqual(unsupportedNumbers('Situation: 8 vehicles serve 1,920 people in 42 mm/h rain.', data), []);
  assert.deepEqual(unsupportedNumbers('Actions: deploying 12 vehicles within 30 minutes.', data), ['12', '30']);
});
