// Road graph built from OpenStreetMap (see public/data/SOURCE.txt).
// Binary layout is produced by scripts/build_data.py.
import type { Coordinate, Route } from './types';

export interface GraphMeta { names: string[]; classes: string[] }

export interface Graph {
  nodeCount: number;
  edgeCount: number;
  lon: Float64Array;
  lat: Float64Array;
  from: Uint32Array;
  to: Uint32Array;
  lenKm: Float32Array;
  road: Uint32Array;
  shapeStart: Uint32Array;
  shapeLen: Uint32Array;
  shapeLon: Int32Array;
  shapeLat: Int32Array;
  roadName: Uint32Array;
  roadClass: Uint8Array;
  names: string[];
  classes: string[];
  outStart: Uint32Array;
  outEdges: Uint32Array;
  roadEdgesStart: Uint32Array;
  roadEdges: Uint32Array;
  midLon: Float32Array;
  midLat: Float32Array;
  nodeGrid: Map<number, number[]>;
  edgeGrid: Map<number, number[]>;
}

// Flood-condition speeds in km/h for loaded relief vehicles, by road class index.
export const CLASS_SPEED = [40, 34, 28, 24, 21, 18, 16, 10, 12];
const MAX_SPEED = 40;
const CONNECTOR_SPEED = 12;
const CELL = 0.004; // ~440 m grid cells

const cellKey = (lon: number, lat: number) => Math.floor(lon / CELL) * 100000 + Math.floor(lat / CELL);

export function distanceKm(a: Coordinate, b: Coordinate) {
  const lat = ((a[1] + b[1]) * Math.PI) / 360;
  return Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(lat), (a[1] - b[1]) * 110.57);
}

export function parseGraph(buffer: ArrayBuffer, meta: GraphMeta): Graph {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'RLY1') throw new Error('Unrecognised road graph file');
  const N = view.getUint32(4, true);
  const E = view.getUint32(8, true);
  const S = view.getUint32(12, true);
  const R = view.getUint32(16, true);
  let offset = 20;
  const take = <T>(Ctor: { new (b: ArrayBuffer, o: number, l: number): T; BYTES_PER_ELEMENT: number }, length: number): T => {
    const arr = new Ctor(buffer, offset, length);
    offset += length * Ctor.BYTES_PER_ELEMENT;
    return arr;
  };
  const nLon = take(Int32Array, N);
  const nLat = take(Int32Array, N);
  const from = take(Uint32Array, E);
  const to = take(Uint32Array, E);
  const lenKm = take(Float32Array, E);
  const road = take(Uint32Array, E);
  const shapeStart = take(Uint32Array, E);
  const shapeLen = take(Uint32Array, E);
  const shapeLon = take(Int32Array, S);
  const shapeLat = take(Int32Array, S);
  const roadName = take(Uint32Array, R);
  const roadClass = take(Uint8Array, R);

  return assembleGraph({ nLon, nLat, from, to, lenKm, road, shapeStart, shapeLen, shapeLon, shapeLat, roadName, roadClass }, meta);
}

export interface RawGraph {
  nLon: Int32Array; nLat: Int32Array;
  from: Uint32Array; to: Uint32Array; lenKm: Float32Array; road: Uint32Array;
  shapeStart: Uint32Array; shapeLen: Uint32Array; shapeLon: Int32Array; shapeLat: Int32Array;
  roadName: Uint32Array; roadClass: Uint8Array;
}

/** Build adjacency, indexes and grids from raw arrays (binary file or live OSM). */
export function assembleGraph(raw: RawGraph, meta: GraphMeta): Graph {
  const { nLon, nLat, from, to, lenKm, road, shapeStart, shapeLen, shapeLon, shapeLat, roadName, roadClass } = raw;
  const N = nLon.length, E = from.length, R = roadName.length;
  const lon = new Float64Array(N);
  const lat = new Float64Array(N);
  for (let i = 0; i < N; i++) { lon[i] = nLon[i] / 1e6; lat[i] = nLat[i] / 1e6; }

  // CSR adjacency for outgoing edges and road -> edges.
  const outStart = new Uint32Array(N + 1);
  for (let e = 0; e < E; e++) outStart[from[e] + 1]++;
  for (let i = 0; i < N; i++) outStart[i + 1] += outStart[i];
  const fill = outStart.slice(0, N);
  const outEdges = new Uint32Array(E);
  for (let e = 0; e < E; e++) outEdges[fill[from[e]]++] = e;

  const roadEdgesStart = new Uint32Array(R + 1);
  for (let e = 0; e < E; e++) roadEdgesStart[road[e] + 1]++;
  for (let r = 0; r < R; r++) roadEdgesStart[r + 1] += roadEdgesStart[r];
  const rfill = roadEdgesStart.slice(0, R);
  const roadEdges = new Uint32Array(E);
  for (let e = 0; e < E; e++) roadEdges[rfill[road[e]]++] = e;

  const midLon = new Float32Array(E);
  const midLat = new Float32Array(E);
  const edgeGrid = new Map<number, number[]>();
  for (let e = 0; e < E; e++) {
    midLon[e] = (lon[from[e]] + lon[to[e]]) / 2;
    midLat[e] = (lat[from[e]] + lat[to[e]]) / 2;
    const key = cellKey(midLon[e], midLat[e]);
    const list = edgeGrid.get(key);
    if (list) list.push(e); else edgeGrid.set(key, [e]);
  }
  // Only snap to nodes that can be both entered and left, so one-way stubs do not trap a route.
  const inDegree = new Uint16Array(N);
  for (let e = 0; e < E; e++) inDegree[to[e]]++;
  const nodeGrid = new Map<number, number[]>();
  for (let i = 0; i < N; i++) {
    if (inDegree[i] === 0 || outStart[i + 1] === outStart[i]) continue;
    const key = cellKey(lon[i], lat[i]);
    const list = nodeGrid.get(key);
    if (list) list.push(i); else nodeGrid.set(key, [i]);
  }

  return { nodeCount: N, edgeCount: E, lon, lat, from, to, lenKm, road, shapeStart, shapeLen, shapeLon, shapeLat, roadName, roadClass, names: meta.names, classes: meta.classes, outStart, outEdges, roadEdgesStart, roadEdges, midLon, midLat, nodeGrid, edgeGrid };
}

export function nodeCoord(g: Graph, n: number): Coordinate { return [g.lon[n], g.lat[n]]; }

/** k nearest snappable nodes, searched in expanding grid rings. */
export function nearestNodes(g: Graph, c: Coordinate, k = 1): number[] {
  const cx = Math.floor(c[0] / CELL);
  const cy = Math.floor(c[1] / CELL);
  const found: Array<[number, number]> = [];
  for (let ring = 0; ring < 12; ring++) {
    for (let x = cx - ring; x <= cx + ring; x++) {
      for (let y = cy - ring; y <= cy + ring; y++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== ring) continue;
        for (const n of g.nodeGrid.get(x * 100000 + y) ?? []) found.push([distanceKm(c, [g.lon[n], g.lat[n]]), n]);
      }
    }
    if (found.length >= k && ring >= 1) break;
  }
  found.sort((a, b) => a[0] - b[0]);
  return found.slice(0, k).map(f => f[1]);
}

export function edgeCoords(g: Graph, e: number): Coordinate[] {
  const coords: Coordinate[] = [[g.lon[g.from[e]], g.lat[g.from[e]]]];
  const s = g.shapeStart[e];
  for (let i = 0; i < g.shapeLen[e]; i++) coords.push([g.shapeLon[s + i] / 1e6, g.shapeLat[s + i] / 1e6]);
  coords.push([g.lon[g.to[e]], g.lat[g.to[e]]]);
  return coords;
}

function pointSegmentKm(p: Coordinate, a: Coordinate, b: Coordinate) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const ax = (a[0] - p[0]) * k, ay = a[1] - p[1];
  const bx = (b[0] - p[0]) * k, by = b[1] - p[1];
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
  return Math.hypot(ax + t * dx, ay + t * dy) * 111;
}

/** Nearest road edge to a point (for click-to-close), or -1 beyond maxKm. */
export function nearestEdge(g: Graph, c: Coordinate, maxKm = 0.12): number {
  const cx = Math.floor(c[0] / CELL);
  const cy = Math.floor(c[1] / CELL);
  let best = -1;
  let bestD = maxKm;
  for (let x = cx - 1; x <= cx + 1; x++) {
    for (let y = cy - 1; y <= cy + 1; y++) {
      for (const e of g.edgeGrid.get(x * 100000 + y) ?? []) {
        const coords = edgeCoords(g, e);
        for (let i = 0; i < coords.length - 1; i++) {
          const d = pointSegmentKm(c, coords[i], coords[i + 1]);
          if (d < bestD) { bestD = d; best = e; }
        }
      }
    }
  }
  return best;
}

export function roadLabel(g: Graph, road: number) {
  return g.names[g.roadName[road]] || `Unnamed ${g.classes[g.roadClass[road]].replace('_', ' ')} road`;
}

export function edgeMinutes(g: Graph, e: number) {
  return (g.lenKm[e] / CLASS_SPEED[g.roadClass[g.road[e]]]) * 60;
}

export interface RouteOptions {
  blockedRoads?: Set<number>;
  /** Per-edge multiplier: 1 clear, >1 flood risk, Infinity impassable. */
  hazard?: Float32Array;
  /** Ignore hazard multipliers entirely (used to show the rejected unsafe alternative). */
  ignoreHazard?: boolean;
}

function astar(g: Graph, origin: number, target: number, opts: RouteOptions): number[] | null {
  const blocked = opts.blockedRoads;
  const hazard = opts.ignoreHazard ? undefined : opts.hazard;
  const originTrapped = hazard ? escapeOnly(g, origin, hazard) : false;
  // A vehicle already on a closed stretch may back out of it slowly; nobody may enter one.
  const exiting = new Set<number>();
  if (blocked) for (let i = g.outStart[origin]; i < g.outStart[origin + 1]; i++) if (blocked.has(g.road[g.outEdges[i]])) { exiting.add(origin); break; }
  const cost = new Map<number, number>([[origin, 0]]);
  const prevEdge = new Map<number, number>();
  const closed = new Set<number>();
  const heap = new MinHeap();
  const tLon = g.lon[target], tLat = g.lat[target];
  const h = (n: number) => (distanceKm([g.lon[n], g.lat[n]], [tLon, tLat]) / MAX_SPEED) * 60;
  heap.push(origin, h(origin));
  let expanded = 0;
  while (heap.size > 0) {
    const node = heap.pop();
    if (closed.has(node)) continue;
    if (node === target) break;
    closed.add(node);
    if (++expanded > 200000) return null;
    const base = cost.get(node)!;
    for (let i = g.outStart[node]; i < g.outStart[node + 1]; i++) {
      const e = g.outEdges[i];
      const closedEdge = !!blocked?.has(g.road[e]);
      if (closedEdge && !exiting.has(node)) continue;
      let mult = hazard ? hazard[e] : 1;
      if (closedEdge) mult = Math.max(mult, 6);
      if (mult === Infinity) {
        // A vehicle already inside a flooded area may drive out slowly, never through.
        if (!originTrapped) continue;
        mult = 6;
      }
      const next = g.to[e];
      const candidate = base + edgeMinutes(g, e) * mult;
      if (candidate < (cost.get(next) ?? Infinity)) {
        cost.set(next, candidate);
        prevEdge.set(next, e);
        if (closedEdge) exiting.add(next); else exiting.delete(next);
        heap.push(next, candidate + h(next));
      }
    }
  }
  if (!prevEdge.has(target) && origin !== target) return null;
  const path: number[] = [];
  let cursor = target;
  while (cursor !== origin) {
    const e = prevEdge.get(cursor);
    if (e === undefined) return null;
    path.push(e);
    cursor = g.from[e];
  }
  return path.reverse();
}

function escapeOnly(g: Graph, node: number, hazard: Float32Array) {
  for (let i = g.outStart[node]; i < g.outStart[node + 1]; i++) if (hazard[g.outEdges[i]] !== Infinity) return false;
  return g.outStart[node + 1] > g.outStart[node];
}

export function buildRoute(g: Graph, from: Coordinate, to: Coordinate, edges: number[], hazard?: Float32Array): Route {
  const coordinates: Coordinate[] = [from];
  const edgeEndKm: number[] = [];
  let km = 0;
  let minutes = 0;
  let riskKm = 0;
  const push = (c: Coordinate) => {
    const last = coordinates[coordinates.length - 1];
    km += distanceKm(last, c);
    coordinates.push(c);
  };
  if (edges.length > 0) {
    const start = nodeCoord(g, g.from[edges[0]]);
    minutes += (distanceKm(from, start) / CONNECTOR_SPEED) * 60;
    push(start);
  }
  for (const e of edges) {
    const pts = edgeCoords(g, e);
    for (let i = 1; i < pts.length; i++) push(pts[i]);
    edgeEndKm.push(km);
    const mult = hazard ? hazard[e] : 1;
    if (mult > 1) riskKm += g.lenKm[e];
    minutes += edgeMinutes(g, e) * (mult === Infinity ? 6 : mult);
  }
  minutes += (distanceKm(coordinates[coordinates.length - 1], to) / CONNECTOR_SPEED) * 60;
  push(to);
  const cum = [0];
  for (let i = 1; i < coordinates.length; i++) cum.push(cum[i - 1] + distanceKm(coordinates[i - 1], coordinates[i]));
  return {
    coordinates,
    cum,
    edges,
    roads: edges.map(e => g.road[e]),
    edgeEndKm,
    distanceKm: km,
    minutes: Math.max(2, minutes + 3), // +3 min loading / handover
    riskKm,
  };
}

/** Fastest safe road route. Tries a few nearby snap nodes so dead ends cannot fake unreachability. */
export function findRoute(g: Graph, from: Coordinate, to: Coordinate, opts: RouteOptions = {}): Route | null {
  const origins = nearestNodes(g, from, 3);
  const targets = nearestNodes(g, to, 3);
  for (const o of origins) {
    for (const t of targets) {
      const path = astar(g, o, t, opts);
      if (path) return buildRoute(g, from, to, path, opts.ignoreHazard ? undefined : opts.hazard);
    }
  }
  return null;
}

export function positionAlong(route: Route, progress: number): Coordinate {
  const total = route.cum[route.cum.length - 1];
  const target = total * Math.min(1, Math.max(0, progress));
  let lo = 0, hi = route.cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (route.cum[mid] <= target) lo = mid; else hi = mid;
  }
  const a = route.coordinates[lo], b = route.coordinates[hi];
  const seg = route.cum[hi] - route.cum[lo];
  const t = seg === 0 ? 0 : (target - route.cum[lo]) / seg;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Coordinates still ahead of the vehicle. */
export function remainingCoordinates(route: Route, progress: number): Coordinate[] {
  const total = route.cum[route.cum.length - 1];
  const target = total * Math.min(1, Math.max(0, progress));
  const out: Coordinate[] = [positionAlong(route, progress)];
  for (let i = 0; i < route.coordinates.length; i++) if (route.cum[i] > target) out.push(route.coordinates[i]);
  return out;
}

/** Road indices of edges the vehicle has not finished yet. */
export function remainingRoads(route: Route, progress: number): number[] {
  const km = route.cum[route.cum.length - 1] * progress;
  const out: number[] = [];
  for (let i = 0; i < route.edges.length; i++) if (route.edgeEndKm[i] > km) out.push(route.roads[i]);
  return out;
}

/** Roads still ahead once a vehicle has left any closed stretch it started on. */
export function roadsAhead(roads: number[], blocked: Set<number>): number[] {
  const open = roads.findIndex(r => !blocked.has(r));
  return open < 0 ? [] : roads.slice(open);
}

export function remainingEdges(route: Route, progress: number): number[] {
  const km = route.cum[route.cum.length - 1] * progress;
  const out: number[] = [];
  for (let i = 0; i < route.edges.length; i++) if (route.edgeEndKm[i] > km) out.push(route.edges[i]);
  return out;
}

class MinHeap {
  private nodes: number[] = [];
  private keys: number[] = [];
  get size() { return this.nodes.length; }
  push(node: number, key: number) {
    let i = this.nodes.length;
    this.nodes.push(node); this.keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.nodes[i] = this.nodes[p]; this.keys[i] = this.keys[p];
      i = p;
    }
    this.nodes[i] = node; this.keys[i] = key;
  }
  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes.pop()!;
    const lastKey = this.keys.pop()!;
    if (this.nodes.length > 0) {
      let i = 0;
      const n = this.nodes.length;
      while (true) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1] < this.keys[c]) c++;
        if (this.keys[c] >= lastKey) break;
        this.nodes[i] = this.nodes[c]; this.keys[i] = this.keys[c];
        i = c;
      }
      this.nodes[i] = lastNode; this.keys[i] = lastKey;
    }
    return top;
  }
}
