// India flood watch: IMD categories, what-if scenarios and hotspot ranking (pure functions, offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { affectedStates, cycloneCentre, hotspots, imdCategory, rainValue, type Forecast } from '../src/weather/india';

test('IMD 24-hour rainfall categories use the official thresholds', () => {
  const cases: Array<[number, string]> = [[0, 'Dry'], [2.5, 'Light'], [15.6, 'Moderate'], [64.4, 'Moderate'], [64.5, 'Heavy'], [115.6, 'Very heavy'], [204.5, 'Extremely heavy']];
  for (const [mm, label] of cases) assert.equal(imdCategory(mm).label, label, `${mm} mm/day`);
});

test('×3 stress test triples the forecast; the cyclone only adds rain near its track', () => {
  const hourly = [2, 4, 6];
  assert.equal(rainValue(hourly, 1, 20, 80, 'x3'), 12);
  assert.equal(rainValue(hourly, 1, 20, 80, 'forecast'), 4);
  const c = cycloneCentre(22);
  assert.ok(rainValue([0], 22, c.lat, c.lon, 'cyclone') > 25, 'heavy rain at the eye');
  assert.ok(rainValue([0], 22, 28.6, 77.2, 'cyclone') < 0.01, 'nothing in Delhi');
  assert.ok(cycloneCentre(47).lon < cycloneCentre(0).lon, 'track moves west, inland');
  assert.ok(cycloneCentre(47).intensity < cycloneCentre(10).intensity, 'decays after landfall');
});

test('hotspots rank by 48-hour rain and affected states need heavy rain or worse', () => {
  const flat = (mmPerHour: number) => Array.from({ length: 48 }, () => mmPerHour);
  const f: Forecast = {
    times: Array.from({ length: 48 }, (_, i) => `h${i}`), grid: [], fetchedAt: 0,
    cities: [
      { name: 'Dryton', state: 'A', lat: 28, lon: 77, hourly: flat(0) },
      { name: 'Wetpur', state: 'B', lat: 26, lon: 91, hourly: flat(3) },   // 72 mm/day: Heavy
      { name: 'Damp', state: 'C', lat: 22, lon: 88, hourly: flat(1) },     // 24 mm/day: Moderate
      { name: 'Wetpur East', state: 'B', lat: 26, lon: 92, hourly: flat(5) },
    ],
  };
  const spots = hotspots(f, 'forecast');
  assert.deepEqual(spots.map(s => s.name), ['Wetpur East', 'Wetpur', 'Damp', 'Dryton']);
  assert.equal(Math.round(spots[1].next24), 72);
  assert.equal(Math.round(spots[1].next48), 144);
  assert.deepEqual(affectedStates(spots).map(s => s.state), ['B'], 'one entry per state, heavy or worse only');
  assert.deepEqual(affectedStates(hotspots(f, 'x3')).map(s => s.state).sort(), ['B', 'C']);
});
