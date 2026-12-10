import { Map as MLMap, Marker, NavigationControl, Popup, ScaleControl, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Construction, Crosshair } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { requestStatus } from '../engine/engine';
import { ITEMS, type Coordinate, type FloodZone, type OperationState } from '../engine/types';

// MapLibre resolves its worker relative to its own module; bundlers move that file, so point at it explicitly.
setWorkerUrl(new URL(workerUrl, location.href).href);

const BOUNDS: [[number, number], [number, number]] = [[77.6, 12.885], [77.77, 13.015]];
const PRIORITY_COLOR = { critical: '#FF8389', high: '#F4B860', normal: '#A2A9B0' } as const;
type FC = GeoJSON.FeatureCollection;

function circle(center: Coordinate, km: number): Coordinate[] {
  const pts: Coordinate[] = [];
  const dLat = km / 110.57;
  const dLon = km / (111.32 * Math.cos((center[1] * Math.PI) / 180));
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    pts.push([center[0] + Math.cos(a) * dLon, center[1] + Math.sin(a) * dLat]);
  }
  return pts;
}

function zonesFC(zones: FloodZone[]): FC {
  const features: GeoJSON.Feature[] = [];
  for (const z of zones) {
    features.push({ type: 'Feature', properties: { kind: 'risk', name: z.name }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.riskRadiusKm)] } });
    if (z.floodRadiusKm > 0) features.push({ type: 'Feature', properties: { kind: 'flood', name: z.name }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.floodRadiusKm)] } });
  }
  return { type: 'FeatureCollection', features };
}

const empty: FC = { type: 'FeatureCollection', features: [] };

export function MapView({ state, ready, onCloseRoad, onSelectVehicle }: {
  state: OperationState;
  ready: boolean;
  onCloseRoad: (c: Coordinate) => void;
  onSelectVehicle?: (id: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(closing);
  closingRef.current = closing;
  const closeRef = useRef(onCloseRoad);
  closeRef.current = onCloseRoad;
  const markers = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());

  useEffect(() => {
    if (!container.current) return;
    const m = new MLMap({
      container: container.current,
      bounds: BOUNDS,
      fitBoundsOptions: { padding: 16 },
      maxBounds: [[77.53, 12.84], [77.84, 13.06]],
      minZoom: 11,
      maxZoom: 17.5,
      attributionControl: { compact: false, customAttribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> (ODbL) · simulation geometry' },
      style: {
        version: 8,
        sources: {
          water: { type: 'geojson', data: '/data/water.geojson' },
          roads: { type: 'geojson', data: '/data/roads.geojson' },
          zones: { type: 'geojson', data: empty },
          closures: { type: 'geojson', data: empty },
          ghost: { type: 'geojson', data: empty },
          routes: { type: 'geojson', data: empty },
          vehicles: { type: 'geojson', data: empty },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#121619' } },
          { id: 'water', type: 'fill', source: 'water', paint: { 'fill-color': '#15323b', 'fill-outline-color': '#1f4b57' } },
          { id: 'roads-minor', type: 'line', source: 'roads', filter: ['>=', ['get', 'c'], 6], paint: { 'line-color': '#2a3135', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 14, 1.4, 17, 4] } },
          { id: 'roads-mid', type: 'line', source: 'roads', filter: ['all', ['>=', ['get', 'c'], 4], ['<', ['get', 'c'], 6]], paint: { 'line-color': '#3b4347', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 14, 2.2, 17, 6] } },
          { id: 'roads-major', type: 'line', source: 'roads', filter: ['<', ['get', 'c'], 4], paint: { 'line-color': '#545c61', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 14, 3.4, 17, 9] } },
          { id: 'zone-risk', type: 'fill', source: 'zones', filter: ['==', ['get', 'kind'], 'risk'], paint: { 'fill-color': '#F4B860', 'fill-opacity': 0.08 } },
          { id: 'zone-risk-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'risk'], paint: { 'line-color': '#F4B860', 'line-opacity': 0.45, 'line-width': 1, 'line-dasharray': [3, 3] } },
          { id: 'zone-flood', type: 'fill', source: 'zones', filter: ['==', ['get', 'kind'], 'flood'], paint: { 'fill-color': '#FF8389', 'fill-opacity': 0.2 } },
          { id: 'zone-flood-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'flood'], paint: { 'line-color': '#FF8389', 'line-width': 1.5 } },
          { id: 'ghost', type: 'line', source: 'ghost', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#A2A9B0', 'line-width': 2.5, 'line-opacity': 0.55, 'line-dasharray': [1.5, 2] } },
          { id: 'routes-glow', type: 'line', source: 'routes', filter: ['==', ['get', 'leg'], 'delivery'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3DDBD9', 'line-width': 9, 'line-opacity': 0.14, 'line-blur': 4 } },
          { id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'leg'], 'held', '#FF8389', 'return', '#6f8f8f', '#3DDBD9'], 'line-width': ['match', ['get', 'leg'], 'return', 2, 3.5], 'line-opacity': ['match', ['get', 'leg'], 'return', 0.6, 0.95] } },
          { id: 'routes-flow', type: 'line', source: 'routes', filter: ['==', ['get', 'leg'], 'delivery'], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#E8FFFE', 'line-width': 1.6, 'line-opacity': 0.75, 'line-dasharray': [0, 4, 3] } },
          { id: 'closures-casing', type: 'line', source: 'closures', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#121619', 'line-width': 9 } },
          { id: 'closures', type: 'line', source: 'closures', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#FF8389', 'line-width': 5.5, 'line-dasharray': [1, 0.8] } },
          { id: 'vehicles-halo', type: 'circle', source: 'vehicles', paint: { 'circle-radius': 13, 'circle-color': ['match', ['get', 'status'], 'held', '#FF8389', 'returning', '#A2A9B0', '#3DDBD9'], 'circle-opacity': 0.18 } },
          { id: 'vehicles', type: 'circle', source: 'vehicles', paint: { 'circle-radius': 6, 'circle-color': ['match', ['get', 'status'], 'held', '#FF8389', 'returning', '#A2A9B0', '#3DDBD9'], 'circle-stroke-color': '#F2F4F8', 'circle-stroke-width': 2 } },
        ],
      },
    });
    m.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
    m.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-right');
    const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 12 });
    m.on('mouseenter', 'vehicles', e => {
      m.getCanvas().style.cursor = 'pointer';
      const f = e.features?.[0];
      if (!f) return;
      const p = f.properties as Record<string, string>;
      popup.setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number])
        .setHTML(`<b class="mono">${p.id}</b><br>${p.label}`)
        .addTo(m);
    });
    m.on('mouseleave', 'vehicles', () => { m.getCanvas().style.cursor = ''; popup.remove(); });
    m.on('click', 'vehicles', e => { const id = e.features?.[0]?.properties?.id; if (id && onSelectVehicle) onSelectVehicle(String(id)); });
    m.on('click', e => {
      if (!closingRef.current) return;
      closeRef.current([e.lngLat.lng, e.lngLat.lat]);
      setClosing(false);
    });
    m.on('load', () => setLoaded(true));
    map.current = m;
    return () => { m.remove(); map.current = null; markers.current.clear(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!closing) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setClosing(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closing]);

  // Animated flow along delivery routes (skipped with reduced motion).
  useEffect(() => {
    if (!loaded || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const steps = [[0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0], [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5]];
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % steps.length;
      map.current?.setPaintProperty('routes-flow', 'line-dasharray', steps[i]);
    }, 70);
    return () => window.clearInterval(id);
  }, [loaded]);

  const routeKey = useMemo(() => state.vehicles.map(v => `${v.id}:${v.status}:${v.route?.coordinates.length ?? 0}:${v.route?.minutes.toFixed(2) ?? ''}`).join('|'), [state.vehicles]);
  const ghostKey = useMemo(() => state.vehicles.map(v => v.previousRoute?.length ?? 0).join('|'), [state.vehicles]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const features: GeoJSON.Feature[] = state.vehicles.filter(v => v.route && v.status !== 'available').map(v => ({
      type: 'Feature', properties: { id: v.id, leg: v.status === 'held' ? 'held' : v.status === 'returning' ? 'return' : 'delivery' },
      geometry: { type: 'LineString', coordinates: v.route!.coordinates },
    }));
    (m.getSource('routes') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, routeKey]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const features: GeoJSON.Feature[] = state.vehicles.filter(v => v.previousRoute && v.status === 'en_route').map(v => ({
      type: 'Feature', properties: { id: v.id }, geometry: { type: 'LineString', coordinates: v.previousRoute! },
    }));
    (m.getSource('ghost') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, ghostKey]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    (m.getSource('zones') as GeoJSONSource).setData(zonesFC(state.zones));
  }, [loaded, state.zones]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const features: GeoJSON.Feature[] = state.closures.flatMap(c => c.coordinates.map(line => ({ type: 'Feature' as const, properties: { id: c.id }, geometry: { type: 'LineString' as const, coordinates: line } })));
    (m.getSource('closures') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [loaded, state.closures]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const features: GeoJSON.Feature[] = state.vehicles.map(v => {
      const d = state.deliveries.find(x => x.id === v.deliveryId);
      const r = d && state.requests.find(x => x.id === d.requestId);
      const label = v.status === 'available' ? `${v.type} · idle at ${v.depotId}` : v.status === 'returning' ? `Returning to ${v.depotId}` : `${d ? `${d.quantity} ${ITEMS[d.item].unit} ${ITEMS[d.item].label.toLowerCase()}` : ''} → ${r?.shelter ?? ''}${v.status === 'held' ? ' (holding)' : ''}`;
      return { type: 'Feature', properties: { id: v.id, status: v.status, label }, geometry: { type: 'Point', coordinates: v.coordinate } };
    });
    (m.getSource('vehicles') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [loaded, state.vehicles, state.deliveries, state.requests]);

  // HTML markers for depots and shelters.
  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const seen = new Set<string>();
    for (const d of state.depots) {
      seen.add(d.id);
      if (!markers.current.has(d.id)) {
        const el = document.createElement('div');
        el.className = 'marker-depot';
        el.innerHTML = `<span class="sq"></span><span class="marker-tag">${d.id} · ${d.area}</span>`;
        el.title = d.name;
        markers.current.set(d.id, { el, marker: new Marker({ element: el, anchor: 'left', offset: [-8, 0] }).setLngLat(d.coordinate).addTo(m) });
      }
    }
    for (const r of state.requests) {
      seen.add(r.id);
      let entry = markers.current.get(r.id);
      if (!entry) {
        const el = document.createElement('div');
        el.innerHTML = `<span class="dot"></span><span class="marker-tag"></span>`;
        entry = { el, marker: new Marker({ element: el, anchor: 'left', offset: [-7, 0] }).setLngLat(r.coordinate).addTo(m) };
        markers.current.set(r.id, entry);
      }
      const st = requestStatus(state, r);
      entry.el.className = `marker-shelter ${st === 'fulfilled' ? 'done' : ''} ${st === 'unmet' ? 'unmet' : ''}`;
      entry.el.style.color = PRIORITY_COLOR[r.priority];
      entry.el.title = `${r.shelter} · ${r.quantity} ${ITEMS[r.item].unit} ${ITEMS[r.item].label.toLowerCase()} · ${st.replace('_', ' ')}`;
      (entry.el.querySelector('.marker-tag') as HTMLElement).textContent = `${r.area}${st === 'fulfilled' ? ' ✓' : ''}`;
    }
    for (const [id, entry] of markers.current) if (!seen.has(id)) { entry.marker.remove(); markers.current.delete(id); }
  }, [loaded, state]);

  return (
    <div className={`map-wrap ${closing ? 'closing' : ''}`}>
      <div ref={container} className="map" role="application" aria-label="Operations map of southeast Bengaluru showing shelters, depots, vehicles, routes, flood zones and closures" />
      {!ready && <div className="map-toast" style={{ color: 'var(--muted)', borderColor: 'var(--line)' }}>Loading road graph…</div>}
      {closing && <div className="map-toast" role="status">Click a road to close it · Esc to cancel</div>}
      <div className="map-tools">
        <button
          className={`btn ${closing ? 'danger' : ''}`}
          aria-pressed={closing}
          disabled={!ready}
          onClick={() => setClosing(c => !c)}
          onKeyDown={e => { if (e.key === 'Escape') setClosing(false); }}
          title="Close a road by clicking it on the map"
        >
          {closing ? <Crosshair size={15} /> : <Construction size={15} />} {closing ? 'Pick a road' : 'Close a road'}
        </button>
      </div>
      <div className="map-legend" aria-hidden>
        <span><i style={{ background: '#3DDBD9' }} />Delivery route</span>
        <span><i style={{ background: 'repeating-linear-gradient(90deg,#A2A9B0 0 4px,transparent 4px 8px)' }} />Route before revision</span>
        <span><i style={{ background: '#FF8389', height: 5 }} />Road closure</span>
        <span><i style={{ background: '#F4B86040', height: 9, border: '1px dashed #F4B860' }} />Flood risk (slow)</span>
        <span><i style={{ background: '#FF838955', height: 9, border: '1px solid #FF8389' }} />Flooded (impassable)</span>
      </div>
    </div>
  );
}
