// Offline tests for the deploy-anywhere theatre builder, using synthetic vector-tile data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraphFromTiles, seedFromTiles, theatreBounds, type TileData } from '../src/theatre/osm';
import { findRoute } from '../src/engine/graph';
import { apply, metrics } from '../src/engine/engine';
import { createScenario } from '../src/engine/scenario';
import type { Coordinate } from '../src/engine/types';

const target = { name: 'Testpur', state: 'Test State', lat: 20, lon: 80 };
const bounds = theatreBounds(target);
const [[w, s], [e, n]] = bounds;
const STEPS = 14;
const at = (i: number, j: number): Coordinate => [+(w + ((e - w) * i) / STEPS).toFixed(5), +(s + ((n - s) * j) / STEPS).toFixed(5)];

function grid(): TileData {
  const lines: TileData['lines'] = [];
  for (let j = 0; j <= STEPS; j++) lines.push({ coords: Array.from({ length: STEPS + 1 }, (_, i) => at(i, j)), cls: j % 4 === 0 ? 2 : 6, oneway: 0, name: `Street ${j}` });
  for (let i = 0; i <= STEPS; i++) lines.push({ coords: Array.from({ length: STEPS + 1 }, (_, j) => at(i, j)), cls: i % 4 === 0 ? 3 : 6, oneway: 0, name: `Avenue ${i}` });
  // A one-way spur that leads out of the network and never comes back.
  lines.push({ coords: [at(7, 7), [at(7, 7)[0] + 0.001, at(7, 7)[1] + 0.0013]], cls: 6, oneway: 1, name: 'Dead end' });
  const places = [];
  for (let k = 0; k < 16; k++) places.push({ name: `School ${k}`, kind: 'school', c: at(1 + ((k * 5) % 12), 1 + ((k * 7) % 12)) });
  places.push({ name: 'City Hospital', kind: 'hospital', c: at(6, 6) });
  return { lines, places, water: [{ name: 'Big Tank', center: at(11, 11), areaKm2: 0.3 }], rivers: [] };
}

test('tile roads become a strongly connected graph (one-way dead ends pruned)', () => {
  const g = buildGraphFromTiles(grid(), bounds);
  assert.equal(g.nodeCount, (STEPS + 1) ** 2, 'the one-way spur end node is removed');
  const r = findRoute(g, at(0, 0), at(STEPS, STEPS), {});
  assert.ok(r && r.distanceKm > 9, 'corner-to-corner route exists');
  assert.ok(findRoute(g, at(STEPS, STEPS), at(0, 0), {}), 'and the reverse');
});

test('generated scenario uses real places and runs through the agent cycle', () => {
  const g = buildGraphFromTiles(grid(), bounds);
  const seed = seedFromTiles(target, grid(), g, 48);
  assert.equal(seed.theatre.source, 'live-osm');
  assert.ok(seed.requests.length >= 4 && seed.requests.length <= 10);
  assert.ok(seed.requests.every(r => r.shelter.startsWith('School')), 'shelters come from named places');
  assert.equal(seed.theatre.sos.shelter, 'City Hospital');
  assert.equal(seed.theatre.lakes[0].name, 'Big Tank');
  assert.equal(new Set(seed.depots.map(d => d.coordinate.join())).size, 3, 'three distinct depots');
  let st = createScenario(seed);
  assert.match(st.events[0].detail, /Testpur/);
  st = apply(st, { id: 'c1', type: 'coordinate', trigger: 'start' }, { graph: g });
  assert.ok(st.deliveries.length > 0, 'vehicles dispatched');
  for (let i = 0; i < 300; i++) st = apply(st, { type: 'tick', minutes: 1 }, { graph: g });
  assert.ok(metrics(st).fulfilled > 0, 'deliveries complete on the generated network');
});

test('the same place always produces the same scenario', () => {
  const g = buildGraphFromTiles(grid(), bounds);
  const a = seedFromTiles(target, grid(), g, 48), b = seedFromTiles(target, grid(), g, 48);
  assert.deepEqual(a.requests, b.requests);
});
