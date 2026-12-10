// Weather agent: turns rainfall into flood-risk zones and a per-road hazard multiplier.
import { log, type Ctx } from '../core';
import { distanceKm, type Graph } from '../graph';
import { weatherFor, zonesFor } from '../scenario';
import type { Coordinate, FloodZone, OperationState } from '../types';

const hazardCache = new WeakMap<Graph, { key: string; hazard: Float32Array }>();

/** Travel-time multiplier per directed edge: 1 clear, 1.8 inside a risk zone, Infinity flooded or barred. Cached per zone set. */
export function hazardFor(g: Graph, zones: FloodZone[]): Float32Array {
  const key = zones.map(z => `${z.id}:${z.riskRadiusKm}:${z.floodRadiusKm}`).join('|');
  const cached = hazardCache.get(g);
  if (cached && cached.key === key) return cached.hazard;
  const hazard = new Float32Array(g.edgeCount).fill(1);
  for (let e = 0; e < g.edgeCount; e++) {
    const mid: Coordinate = [g.midLon[e], g.midLat[e]];
    for (const z of zones) {
      if (Math.abs(mid[1] - z.center[1]) > 0.04) continue;
      const d = distanceKm(mid, z.center);
      if (d < z.floodRadiusKm) { hazard[e] = Infinity; break; }
      if (d < z.riskRadiusKm) hazard[e] = Math.max(hazard[e], 1.8);
    }
  }
  hazardCache.set(g, { key, hazard });
  return hazard;
}

/** The zone nearest the first impassable edge on a path, or null when the path is dry. */
export function floodedZoneFor(s: OperationState, g: Graph, edges: number[]) {
  const hazard = hazardFor(g, s.zones);
  const e = edges.find(x => hazard[x] === Infinity);
  if (e === undefined) return null;
  const mid: Coordinate = [g.midLon[e], g.midLat[e]];
  return [...s.zones].sort((a, b) => distanceKm(mid, a.center) - distanceKm(mid, b.center))[0];
}

/** Disruption: rainfall surges, lakes overflow and roads inside the flood cores become impassable. */
export function rainSurge(s: OperationState, ctx: Ctx) {
  const rain = 88;
  s.weather = weatherFor(rain);
  s.zones = [...zonesFor(rain, s.theatre.lakes), ...s.zones.filter(z => z.kind === 'unsafe')];
  s.disruptions.surge = true;
  const hazard = hazardFor(ctx.graph, s.zones);
  let flooded = 0;
  for (let e = 0; e < hazard.length; e++) if (hazard[e] === Infinity) flooded++;
  const names = s.zones.filter(z => z.floodRadiusKm > 0 && z.kind !== 'unsafe').map(z => z.name);
  log(s, {
    agent: 'Weather', kind: 'alert', severity: 'critical',
    title: `Rainfall surge: ${rain} mm/h`,
    detail: `${names.length ? `${names.join(' and ')} overflowing` : 'Drains overwhelmed'}. ${Math.round(flooded / 2).toLocaleString('en-IN')} road segments inside the flood cores are now impassable; surrounding risk zones widened.`,
  });
  s.cycleRequested = 'Rainfall surge';
}
