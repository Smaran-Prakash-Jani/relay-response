// Load a new operation theatre for any place from OpenStreetMap data, decoded from the
// OpenFreeMap vector tiles the map already uses (no Overpass dependency):
// drivable roads become the routing graph, named schools / community buildings become
// shelters, a hospital becomes the SOS request, and lakes and rivers become flood zones.
// Everything except the road network is simulated scenario data built on real places.
import { assembleGraph, distanceKm, findRoute, nearestNodes, type Graph } from '../engine/graph';
import { hazardFor } from '../engine/engine';
import { zonesFor } from '../engine/scenario';
import type { TheatreSeed } from '../engine/scenario';
import type { Coordinate, Depot, Item, Lake, Priority, RequestSeed } from '../engine/types';

const CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service'];
const CLASS_OF: Record<string, number> = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, minor: 6, service: 8 };
const Z = 14;

export interface TheatreTarget { name: string; state: string; lat: number; lon: number }
export interface Place { name: string; kind: string; c: Coordinate }
export interface WaterBody { name: string; center: Coordinate; areaKm2: number }
export interface River { name: string; coords: Coordinate[] }
export interface TileData { lines: Array<{ coords: Coordinate[]; cls: number; oneway: number; name: string }>; places: Place[]; water: WaterBody[]; rivers: River[] }

export function theatreBounds(t: TheatreTarget, halfKm = 3.6): [[number, number], [number, number]] {
  const dLat = halfKm / 110.57;
  const dLon = halfKm / (111.32 * Math.cos((t.lat * Math.PI) / 180));
  return [[+(t.lon - dLon).toFixed(5), +(t.lat - dLat).toFixed(5)], [+(t.lon + dLon).toFixed(5), +(t.lat + dLat).toFixed(5)]];
}

const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const tileY = (lat: number) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z); };
const key = (c: Coordinate) => `${Math.round(c[0] * 1e5)},${Math.round(c[1] * 1e5)}`;

function ringArea(ring: Coordinate[]) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const cross = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    a += cross; cx += (ring[i][0] + ring[i + 1][0]) * cross; cy += (ring[i][1] + ring[i + 1][1]) * cross;
  }
  if (Math.abs(a) < 1e-14) return null;
  return { center: [cx / (3 * a), cy / (3 * a)] as Coordinate, areaKm2: Math.abs(a / 2) * 111.32 * 110.57 * Math.cos((ring[0][1] * Math.PI) / 180) };
}

/** Fetch and decode the OpenFreeMap (OpenMapTiles schema) z14 tiles covering the bounds. */
export async function fetchTiles(bounds: [[number, number], [number, number]], signal: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<TileData> {
  const [{ VectorTile }, { PbfReader }] = await Promise.all([import('@mapbox/vector-tile'), import('pbf')]);
  const meta = await (await fetch('https://tiles.openfreemap.org/planet', { signal })).json() as { tiles: string[] };
  const template = meta.tiles[0];
  const xs = [tileX(bounds[0][0]), tileX(bounds[1][0])];
  const ys = [tileY(bounds[1][1]), tileY(bounds[0][1])];
  const jobs: Array<Promise<{ x: number; y: number; buf: ArrayBuffer }>> = [];
  const total = (xs[1] - xs[0] + 1) * (ys[1] - ys[0] + 1);
  let done = 0;
  onProgress?.(0, total);
  for (let x = xs[0]; x <= xs[1]; x++) for (let y = ys[0]; y <= ys[1]; y++) {
    const url = template.replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y));
    jobs.push(fetch(url, { signal }).then(async r => {
      if (!r.ok) throw new Error(`Tile HTTP ${r.status}`);
      const buf = await r.arrayBuffer();
      onProgress?.(++done, total);
      return { x, y, buf };
    }));
  }
  const tiles = await Promise.all(jobs);
  const out: TileData = { lines: [], places: [], water: [], rivers: [] };
  const names = new Map<string, string>();
  const waterNames: Array<{ name: string; c: Coordinate }> = [];
  const areaNames: Array<{ name: string; c: Coordinate }> = [];
  for (const { x, y, buf } of tiles) {
    const vt = new VectorTile(new PbfReader(new Uint8Array(buf)));
    const each = (layer: string, fn: (f: GeoJSON.Feature) => void) => {
      const l = vt.layers[layer];
      if (!l) return;
      for (let i = 0; i < l.length; i++) fn(l.feature(i).toGeoJSON(x, y, Z) as GeoJSON.Feature);
    };
    const lines = (g: GeoJSON.Geometry): Coordinate[][] => g.type === 'LineString' ? [g.coordinates as Coordinate[]] : g.type === 'MultiLineString' ? g.coordinates as Coordinate[][] : [];
    each('transportation_name', f => {
      const n = (f.properties?.['name:en'] ?? f.properties?.name) as string | undefined;
      if (n) for (const ln of lines(f.geometry)) for (const c of ln) names.set(key(c), n);
    });
    each('transportation', f => {
      const cls = CLASS_OF[String(f.properties?.class)];
      if (cls === undefined) return;
      for (const ln of lines(f.geometry)) if (ln.length >= 2) out.lines.push({ coords: ln, cls, oneway: Number(f.properties?.oneway ?? 0), name: '' });
    });
    each('poi', f => {
      const p = f.properties ?? {};
      const name = (p['name:en'] ?? p.name) as string | undefined;
      const kind = String(p.class ?? '');
      if (!name || !['school', 'college', 'hospital', 'place_of_worship', 'town_hall', 'community_centre'].includes(kind)) return;
      if (f.geometry.type === 'Point') out.places.push({ name, kind, c: f.geometry.coordinates as Coordinate });
    });
    each('place', f => {
      const n = (f.properties?.['name:en'] ?? f.properties?.name) as string | undefined;
      if (n && f.geometry.type === 'Point' && ['suburb', 'neighbourhood', 'quarter', 'village', 'hamlet'].includes(String(f.properties?.class))) areaNames.push({ name: n, c: f.geometry.coordinates as Coordinate });
    });
    each('water', f => {
      // Inland standing water only: the sea and riverbank polygons are not lake flood zones.
      if (!['lake', 'pond', 'reservoir', 'basin'].includes(String(f.properties?.class ?? 'lake'))) return;
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
      for (const poly of polys) { const st = ringArea(poly[0] as Coordinate[]); if (st && st.areaKm2 > 0.02) out.water.push({ name: '', ...st }); }
    });
    each('water_name', f => {
      const n = (f.properties?.['name:en'] ?? f.properties?.name) as string | undefined;
      if (n && f.geometry.type === 'Point') waterNames.push({ name: n, c: f.geometry.coordinates as Coordinate });
    });
    each('waterway', f => {
      if (f.properties?.class !== 'river') return;
      for (const ln of lines(f.geometry)) out.rivers.push({ name: String(f.properties?.['name:en'] ?? f.properties?.name ?? 'River'), coords: ln });
    });
  }
  for (const l of out.lines) l.name = l.coords.map(c => names.get(key(c))).find(Boolean) ?? '';
  const nearest = (list: Array<{ name: string; c: Coordinate }>, c: Coordinate, km: number) =>
    list.filter(n => distanceKm(n.c, c) < km).sort((a, b) => distanceKm(a.c, c) - distanceKm(b.c, c))[0]?.name;
  for (const w of out.water) {
    const area = nearest(areaNames, w.center, 2.5);
    w.name = nearest(waterNames, w.center, 1.2) ?? (area ? `${area} water body` : 'Water body');
  }
  // De-duplicate POIs repeated across tile buffers.
  const seenPoi = new Set<string>();
  out.places = out.places.filter(p => { const k = `${p.name}|${key(p.c)}`; if (seenPoi.has(k)) return false; seenPoi.add(k); return true; });
  return out;
}

/** Snap tile line vertices (~1 m) into a directed road graph; keep the largest connected component. */
export function buildGraphFromTiles(data: TileData, bounds: [[number, number], [number, number]]): Graph {
  const inBox = (c: Coordinate) => c[0] >= bounds[0][0] && c[0] <= bounds[1][0] && c[1] >= bounds[0][1] && c[1] <= bounds[1][1];
  const nodeOf = new Map<string, number>();
  const coords: Coordinate[] = [];
  const node = (c: Coordinate) => {
    const k = key(c);
    let id = nodeOf.get(k);
    if (id === undefined) { id = coords.length; nodeOf.set(k, id); coords.push([Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5]); }
    return id;
  };
  const edges = new Map<string, { a: number; b: number; road: number }>();
  const roadName: number[] = [];
  const roadClass: number[] = [];
  const names: string[] = [''];
  const nameIdx = new Map<string, number>([['', 0]]);
  for (const line of data.lines) {
    const pts = line.coords.filter(inBox);
    if (pts.length < 2) continue;
    if (!nameIdx.has(line.name)) { nameIdx.set(line.name, names.length); names.push(line.name); }
    const road = roadName.length;
    roadName.push(nameIdx.get(line.name)!);
    roadClass.push(line.cls);
    for (let i = 1; i < pts.length; i++) {
      const a = node(pts[i - 1]), b = node(pts[i]);
      if (a === b) continue;
      if (line.oneway >= 0 && !edges.has(`${a}>${b}`)) edges.set(`${a}>${b}`, { a, b, road });
      if (line.oneway <= 0 && !edges.has(`${b}>${a}`)) edges.set(`${b}>${a}`, { a: b, b: a, road });
    }
  }
  const adj: number[][] = coords.map(() => []);
  for (const e of edges.values()) { adj[e.a].push(e.b); adj[e.b].push(e.a); }
  const comp = new Int32Array(coords.length).fill(-1);
  let bestId = -1, bestSize = 0;
  for (let s = 0; s < coords.length; s++) {
    if (comp[s] !== -1 || adj[s].length === 0) continue;
    const stack = [s]; comp[s] = s; let size = 0;
    while (stack.length) { const n = stack.pop()!; size++; for (const m of adj[n]) if (comp[m] === -1) { comp[m] = s; stack.push(m); } }
    if (size > bestSize) { bestSize = size; bestId = s; }
  }
  if (bestSize < 200) throw new Error('Too few connected roads in this area');
  // Keep the strongly connected core so every kept node can reach every other one (one-way streets).
  const fwd: number[][] = coords.map(() => []);
  const rev: number[][] = coords.map(() => []);
  for (const e of edges.values()) { fwd[e.a].push(e.b); rev[e.b].push(e.a); }
  let root = bestId;
  for (let n = 0; n < coords.length; n++) if (comp[n] === bestId && fwd[n].length + rev[n].length > fwd[root].length + rev[root].length) root = n;
  const reach = (next: number[][]) => {
    const seen = new Uint8Array(coords.length); seen[root] = 1;
    const stack = [root];
    while (stack.length) { const n = stack.pop()!; for (const m of next[n]) if (!seen[m]) { seen[m] = 1; stack.push(m); } }
    return seen;
  };
  const out = reach(fwd), back = reach(rev);
  const index = new Int32Array(coords.length).fill(-1);
  const keep: number[] = [];
  for (let n = 0; n < coords.length; n++) if (out[n] && back[n]) { index[n] = keep.length; keep.push(n); }
  if (keep.length < 200) throw new Error('Too few connected roads in this area');
  const list = [...edges.values()].filter(e => index[e.a] >= 0 && index[e.b] >= 0);
  return assembleGraph({
    nLon: new Int32Array(keep.map(n => Math.round(coords[n][0] * 1e6))),
    nLat: new Int32Array(keep.map(n => Math.round(coords[n][1] * 1e6))),
    from: new Uint32Array(list.map(e => index[e.a])), to: new Uint32Array(list.map(e => index[e.b])),
    lenKm: new Float32Array(list.map(e => distanceKm(coords[e.a], coords[e.b]))), road: new Uint32Array(list.map(e => e.road)),
    shapeStart: new Uint32Array(list.length), shapeLen: new Uint32Array(list.length), shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
    roadName: new Uint32Array(roadName), roadClass: new Uint8Array(roadClass),
  }, { names, classes: CLASSES });
}

// Deterministic pseudo-random numbers so a place always gets the same scenario.
function rng(seedText: string) {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}

const PLAN: Array<[Item, Priority]> = [['water', 'critical'], ['food', 'high'], ['medical', 'critical'], ['blankets', 'high'], ['water', 'high'], ['food', 'critical'], ['blankets', 'normal'], ['water', 'high'], ['food', 'normal'], ['medical', 'high']];
const QTY: Record<Item, [number, number]> = { water: [350, 700], food: [120, 240], medical: [40, 90], blankets: [100, 220] };
const NOTES: Record<Item, string> = {
  water: 'Drinking water running out; piped supply cut by flooding.',
  food: 'Cooked meals and dry rations needed for displaced families.',
  medical: 'First-aid and medication kits requested by volunteers.',
  blankets: 'Bedding needed for an overnight stay.',
};

/** Turn OSM places into a scenario: shelters, an SOS hospital, depots and flood zones. */
export function seedFromTiles(target: TheatreTarget, data: TileData, graph: Graph, rainMm: number): TheatreSeed {
  const bounds = theatreBounds(target);
  const rand = rng(target.name);
  const centre: Coordinate = [target.lon, target.lat];
  const inner = (c: Coordinate) => c[0] > bounds[0][0] + 0.004 && c[0] < bounds[1][0] - 0.004 && c[1] > bounds[0][1] + 0.004 && c[1] < bounds[1][1] - 0.004;

  // Flood zones: the largest named water bodies, plus points sampled along rivers.
  // A surge floods the two largest lakes and one river crossing, so it cuts some roads, not the whole city.
  const zones: Lake[] = [];
  for (const wb of [...data.water].sort((a, b) => b.areaKm2 - a.areaKm2)) {
    if (zones.length >= 5) break;
    if (zones.some(z => distanceKm(z.center, wb.center) < 0.8)) continue;
    // Like the Bengaluru theatre, only the two largest lakes overflow in a surge; the rest slow traffic.
    zones.push({ name: wb.name, center: wb.center, radiusKm: Math.max(0.18, Math.min(0.9, Math.sqrt(wb.areaKm2 / Math.PI))), floodsAt: zones.length < 2 ? 70 : 999 });
  }
  let riverPoints = 0;
  for (const r of data.rivers) {
    let acc = 0;
    for (let i = 1; i < r.coords.length && zones.length < 12; i++) {
      acc += distanceKm(r.coords[i - 1], r.coords[i]);
      if (acc > 1.4 && inner(r.coords[i]) && !zones.some(z => distanceKm(z.center, r.coords[i]) < 1)) {
        zones.push({ name: `${r.name} river`, center: r.coords[i], radiusKm: 0.3, floodsAt: riverPoints++ === 0 ? 80 : 999 });
        acc = 0;
      }
    }
  }

  // Depots: three supply points on major roads, spread around the area.
  const w = bounds[1][0] - bounds[0][0], h = bounds[1][1] - bounds[0][1];
  const anchors: Coordinate[] = [[bounds[0][0] + w * 0.22, bounds[0][1] + h * 0.3], [bounds[0][0] + w * 0.78, bounds[0][1] + h * 0.35], [bounds[0][0] + w * 0.5, bounds[0][1] + h * 0.8]];
  const depots: Depot[] = anchors.map((a, i) => {
    const candidates = nearestNodes(graph, a, 400);
    // Prefer a node on a major road, well outside every flood zone's surge radius.
    const dry = candidates.filter(n => zones.every(z => distanceKm(z.center, [graph.lon[n], graph.lat[n]]) > z.radiusKm * (1 + 88 / 55) + 0.2));
    const major = dry.find(n => {
      for (let k = graph.outStart[n]; k < graph.outStart[n + 1]; k++) if (graph.roadClass[graph.road[graph.outEdges[k]]] <= 4) return true;
      return false;
    }) ?? dry[0] ?? candidates[0];
    const scale = 0.8 + rand() * 0.4;
    return {
      id: `DEP-${'ABC'[i]}`, name: `Relief depot ${'ABC'[i]}`, area: ['South-west', 'South-east', 'North'][i] + ` ${target.name}`,
      coordinate: [graph.lon[major], graph.lat[major]],
      stock: { water: Math.round(1300 * scale), food: Math.round(450 * scale), medical: Math.round(100 * scale), blankets: Math.round(260 * scale) },
    };
  });


  // A place qualifies only if some depot can still reach it after the worst rain surge (88 mm/h).
  const surge = hazardFor(graph, zonesFor(88, zones));
  const routeCache = new Map<string, boolean>();
  const reachable = (c: Coordinate): boolean => {
    const k = `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
    if (!routeCache.has(k)) {
      const n = nearestNodes(graph, c, 1)[0];
      const near = n !== undefined && distanceKm([graph.lon[n], graph.lat[n]], c) < 0.25;
      routeCache.set(k, near && depots.some(d => !!findRoute(graph, d.coordinate, c, { hazard: surge })));
    }
    return routeCache.get(k)!;
  };
  const places = data.places.filter(p => inner(p.c) && p.name.length <= 40);
  const hospitals = places.filter(p => p.kind === 'hospital').sort((a, b) => distanceKm(a.c, centre) - distanceKm(b.c, centre));
  const pool = places.filter(p => p.kind !== 'hospital' && depots.every(d => distanceKm(d.coordinate, p.c) > 0.4));

  // Farthest-point sampling spreads shelters across the area.
  const chosen: Place[] = [];
  while (chosen.length < 10 && pool.length) {
    let bi = 0, bd = -1;
    if (chosen.length === 0) { bi = Math.floor(rand() * pool.length); bd = Infinity; }
    else pool.forEach((p, i) => { const d = Math.min(...chosen.map(c => distanceKm(c.c, p.c))); if (d > bd) { bd = d; bi = i; } });
    if (bd < 0.35) break;
    const [p] = pool.splice(bi, 1);
    if (reachable(p.c)) chosen.push(p);
  }
  if (chosen.length < 4) throw new Error('Not enough reachable named schools or community buildings here for shelters');
  const requests: RequestSeed[] = chosen.map((p, i) => {
    const [item, priority] = PLAN[i % PLAN.length];
    const [lo, hi] = QTY[item];
    const quantity = Math.round((lo + rand() * (hi - lo)) / 10) * 10;
    return {
      shelter: p.name, area: p.name.length > 24 ? `${p.name.slice(0, 22).trim()}…` : p.name, coordinate: p.c, item, quantity,
      people: Math.round(item === 'water' ? quantity / 2.2 : item === 'medical' ? quantity * 2 : quantity),
      priority, note: NOTES[item],
    };
  });

  const hosp = hospitals.slice(0, 25).find(hh => !chosen.some(c => distanceKm(c.c, hh.c) < 0.3) && reachable(hh.c));
  const fallback = nearestNodes(graph, centre, 1)[0];
  const sos: RequestSeed = {
    shelter: hosp ? hosp.name : `${target.name} field hospital`, area: target.name,
    coordinate: hosp ? hosp.c : [graph.lon[fallback], graph.lat[fallback]], item: 'medical', quantity: 150, people: 90, priority: 'critical',
    note: 'Casualty ward overflowing. Needs trauma kits.',
  };

  return {
    theatre: {
      id: `osm-${target.name.toLowerCase().replace(/\s+/g, '-')}`, name: target.name, region: target.state, bounds, lakes: zones, sos,
      fallbackClosure: centre, source: 'live-osm',
    },
    depots,
    requests,
    rainMm: Math.round(Math.min(65, Math.max(30, rainMm))),
  };
}

export async function loadTheatre(target: TheatreTarget, rainMm: number, signal: AbortSignal, onProgress?: (done: number, total: number) => void) {
  const bounds = theatreBounds(target);
  const data = await fetchTiles(bounds, signal, onProgress);
  const graph = buildGraphFromTiles(data, bounds);
  const seed = seedFromTiles(target, data, graph, rainMm);
  return { graph, seed };
}
