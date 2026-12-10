import type * as maplibregl from 'maplibre-gl';
import { Map as MLMap, Marker, NavigationControl, Popup, ScaleControl, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Construction, Crosshair } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { requestStatus } from '../engine/engine';
import { ITEMS, type Coordinate, type FloodZone, type OperationState } from '../engine/types';
import { cycloneCentre, rainValue, type Forecast, type Hotspot, type RainScenario } from '../weather/india';

// MapLibre resolves its worker relative to its own module; bundlers move that file, so point at it explicitly.
setWorkerUrl(new URL(workerUrl, location.href).href);

const INDIA: [[number, number], [number, number]] = [[67.5, 6], [98, 36.5]];
export type MapMode = 'theatre' | 'india';
const CAT_COLOR = ['match', ['get', 'level'], 4, '#FF5C66', 3, '#FF8389', 2, '#F4B860', 1, '#3DDBD9', '#A2A9B0'] as maplibregl.ExpressionSpecification;
const label = ['coalesce', ['get', 'name:en'], ['get', 'name']] as maplibregl.ExpressionSpecification;

/** Dark basemap from OpenFreeMap vector tiles (OpenMapTiles schema, © OpenStreetMap contributors). */
function basemapLayers(): maplibregl.LayerSpecification[] {
  const minorRoad = ['match', ['get', 'class'], ['minor', 'service', 'track'], true, false];
  return [
    { id: 'bg', type: 'background', paint: { 'background-color': '#121619' } },
    { id: 'landuse-urban', type: 'fill', source: 'ofm', 'source-layer': 'landuse', filter: ['match', ['get', 'class'], ['residential', 'commercial', 'industrial'], true, false], paint: { 'fill-color': '#171d20' } },
    { id: 'ofm-water', type: 'fill', source: 'ofm', 'source-layer': 'water', paint: { 'fill-color': '#15323b' } },
    { id: 'ofm-river', type: 'line', source: 'ofm', 'source-layer': 'waterway', filter: ['match', ['get', 'class'], ['river', 'canal'], true, false], paint: { 'line-color': '#1f4b57', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 1.6, 15, 4] } },
    { id: 'ofm-minor', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 12, filter: minorRoad as maplibregl.FilterSpecification, paint: { 'line-color': '#2a3135', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.4, 15, 2, 17, 4] } },
    { id: 'ofm-mid', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 9, filter: ['match', ['get', 'class'], ['secondary', 'tertiary'], true, false], paint: { 'line-color': '#3b4347', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 2.2, 17, 6] } },
    { id: 'ofm-major', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 5, filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false], paint: { 'line-color': '#4f575c', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.2, 14, 3.4, 17, 9] } },
    { id: 'ofm-district', type: 'line', source: 'ofm', 'source-layer': 'boundary', minzoom: 7, filter: ['all', ['==', ['get', 'admin_level'], 5], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#3b4347', 'line-width': 0.7, 'line-dasharray': [3, 2] } },
    { id: 'ofm-state', type: 'line', source: 'ofm', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#6b7378', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 1.4], 'line-dasharray': [4, 2] } },
    { id: 'ofm-country', type: 'line', source: 'ofm', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['!=', ['get', 'disputed'], 1]], paint: { 'line-color': '#8d939b', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.8, 10, 2] } },
  ] as maplibregl.LayerSpecification[];
}

function labelLayers(): maplibregl.LayerSpecification[] {
  return [
    { id: 'lbl-state', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 4, maxzoom: 8, filter: ['==', ['get', 'class'], 'state'], layout: { 'text-field': label, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-transform': 'uppercase', 'text-letter-spacing': 0.15 }, paint: { 'text-color': '#7d848b', 'text-halo-color': '#121619', 'text-halo-width': 1.4 } },
    { id: 'lbl-city', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 5, filter: ['==', ['get', 'class'], 'city'], layout: { 'text-field': label, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10, 10, 14] }, paint: { 'text-color': '#c1c7cd', 'text-halo-color': '#121619', 'text-halo-width': 1.4 } },
    { id: 'lbl-town', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 8, filter: ['match', ['get', 'class'], ['town', 'suburb'], true, false], layout: { 'text-field': label, 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': '#8d939b', 'text-halo-color': '#121619', 'text-halo-width': 1.2 } },
    { id: 'lbl-neighbourhood', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 12.5, filter: ['match', ['get', 'class'], ['neighbourhood', 'village', 'quarter'], true, false], layout: { 'text-field': label, 'text-font': ['Noto Sans Regular'], 'text-size': 10 }, paint: { 'text-color': '#697077', 'text-halo-color': '#121619', 'text-halo-width': 1.2 } },
  ] as maplibregl.LayerSpecification[];
}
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
    if (z.kind === 'unsafe') {
      features.push({ type: 'Feature', properties: { kind: 'caution', name: z.name }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.riskRadiusKm)] } });
      features.push({ type: 'Feature', properties: { kind: 'unsafe', name: 'UNSAFE AREA' }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.floodRadiusKm)] } });
      continue;
    }
    features.push({ type: 'Feature', properties: { kind: 'risk', name: z.name }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.riskRadiusKm)] } });
    if (z.floodRadiusKm > 0) features.push({ type: 'Feature', properties: { kind: 'flood', name: z.name }, geometry: { type: 'Polygon', coordinates: [circle(z.center, z.floodRadiusKm)] } });
  }
  return { type: 'FeatureCollection', features };
}

const empty: FC = { type: 'FeatureCollection', features: [] };

export function MapView({ state, ready, onCloseRoad, onSelectVehicle, mode = 'theatre', forecast, hour = 0, scenario = 'forecast', spots = [], focus, onPickCity }: {
  state: OperationState;
  ready: boolean;
  onCloseRoad: (c: Coordinate) => void;
  onSelectVehicle?: (id: string) => void;
  mode?: MapMode;
  forecast?: Forecast | null;
  hour?: number;
  scenario?: RainScenario;
  spots?: Hotspot[];
  focus?: { lon: number; lat: number; zoom: number; key: number } | null;
  onPickCity?: (name: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(closing);
  const closeRef = useRef(onCloseRoad);
  const pickRef = useRef(onPickCity);
  // Map event handlers are bound once; they read the latest props through these refs.
  useLayoutEffect(() => { closingRef.current = closing; closeRef.current = onCloseRoad; pickRef.current = onPickCity; });
  const markers = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());

  useEffect(() => {
    if (!container.current) return;
    const m = new MLMap({
      container: container.current,
      bounds: state.theatre.bounds,
      fitBoundsOptions: { padding: 16 },
      minZoom: 3,
      maxZoom: 17.5,
      attributionControl: { compact: false, customAttribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> · <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> · rain: <a href="https://open-meteo.com" target="_blank" rel="noreferrer">Open-Meteo</a> · simulation' },
      style: {
        version: 8,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: {
          ofm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          rain: { type: 'geojson', data: empty },
          cities: { type: 'geojson', data: empty },
          storm: { type: 'geojson', data: empty },
          zones: { type: 'geojson', data: empty },
          closures: { type: 'geojson', data: empty },
          ghost: { type: 'geojson', data: empty },
          routes: { type: 'geojson', data: empty },
          vehicles: { type: 'geojson', data: empty },
        },
        layers: [
          ...basemapLayers(),
          { id: 'rain-heat', type: 'heatmap', source: 'rain', layout: { visibility: 'none' }, paint: {
            'heatmap-weight': ['interpolate', ['linear'], ['get', 'p'], 0, 0, 0.5, 0.15, 2, 0.45, 6, 0.8, 15, 1],
            'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 3, 0.9, 7, 1.6],
            'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], 3, 24, 5, 80, 7, 260],
            'heatmap-opacity': 0.72,
            'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(18,22,25,0)', 0.15, 'rgba(61,219,217,0.18)', 0.35, 'rgba(61,219,217,0.45)', 0.6, 'rgba(244,184,96,0.7)', 0.85, 'rgba(255,131,137,0.85)', 1, 'rgba(255,92,102,0.95)'],
          } },
          ...labelLayers(),
          { id: 'zone-risk', type: 'fill', source: 'zones', filter: ['==', ['get', 'kind'], 'risk'], paint: { 'fill-color': '#F4B860', 'fill-opacity': 0.08 } },
          { id: 'zone-risk-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'risk'], paint: { 'line-color': '#F4B860', 'line-opacity': 0.45, 'line-width': 1, 'line-dasharray': [3, 3] } },
          { id: 'zone-flood', type: 'fill', source: 'zones', filter: ['==', ['get', 'kind'], 'flood'], paint: { 'fill-color': '#FF8389', 'fill-opacity': 0.2 } },
          { id: 'zone-flood-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'flood'], paint: { 'line-color': '#FF8389', 'line-width': 1.5 } },
          { id: 'zone-caution-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'caution'], paint: { 'line-color': '#F2F4F8', 'line-opacity': 0.5, 'line-width': 1, 'line-dasharray': [1, 3] } },
          { id: 'zone-unsafe', type: 'fill', source: 'zones', filter: ['==', ['get', 'kind'], 'unsafe'], paint: { 'fill-color': '#FF8389', 'fill-opacity': 0.16 } },
          { id: 'zone-unsafe-line', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'unsafe'], paint: { 'line-color': '#F2F4F8', 'line-width': 2, 'line-dasharray': [2, 2] } },
          { id: 'zone-unsafe-label', type: 'symbol', source: 'zones', filter: ['==', ['get', 'kind'], 'unsafe'], layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-letter-spacing': 0.15 }, paint: { 'text-color': '#F2F4F8', 'text-halo-color': '#121619', 'text-halo-width': 1.5 } },
          { id: 'ghost', type: 'line', source: 'ghost', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#A2A9B0', 'line-width': 2.5, 'line-opacity': 0.55, 'line-dasharray': [1.5, 2] } },
          { id: 'routes-glow', type: 'line', source: 'routes', filter: ['==', ['get', 'leg'], 'delivery'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3DDBD9', 'line-width': 9, 'line-opacity': 0.14, 'line-blur': 4 } },
          { id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 'leg'], 'held', '#FF8389', 'return', '#6f8f8f', '#3DDBD9'], 'line-width': ['match', ['get', 'leg'], 'return', 2, 3.5], 'line-opacity': ['match', ['get', 'leg'], 'return', 0.6, 0.95] } },
          { id: 'routes-flow', type: 'line', source: 'routes', filter: ['==', ['get', 'leg'], 'delivery'], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': '#E8FFFE', 'line-width': 1.6, 'line-opacity': 0.75, 'line-dasharray': [0, 4, 3] } },
          { id: 'closures-casing', type: 'line', source: 'closures', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#121619', 'line-width': 9 } },
          { id: 'closures', type: 'line', source: 'closures', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#FF8389', 'line-width': 5.5, 'line-dasharray': [1, 0.8] } },
          { id: 'vehicles-halo', type: 'circle', source: 'vehicles', paint: { 'circle-radius': 13, 'circle-color': ['match', ['get', 'status'], 'held', '#FF8389', 'returning', '#A2A9B0', '#3DDBD9'], 'circle-opacity': 0.18 } },
          { id: 'vehicles', type: 'circle', source: 'vehicles', paint: { 'circle-radius': 6, 'circle-color': ['match', ['get', 'status'], 'held', '#FF8389', 'returning', '#A2A9B0', '#3DDBD9'], 'circle-stroke-color': '#F2F4F8', 'circle-stroke-width': 2 } },
          { id: 'storm-eye', type: 'circle', source: 'storm', layout: { visibility: 'none' }, paint: { 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 3, 22, 6, 160], 'circle-color': 'transparent', 'circle-stroke-color': '#FF8389', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.8 } },
          { id: 'storm-label', type: 'symbol', source: 'storm', layout: { visibility: 'none', 'text-field': 'SIMULATED CYCLONE', 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-letter-spacing': 0.15, 'text-offset': [0, -2.6] }, paint: { 'text-color': '#FF8389', 'text-halo-color': '#121619', 'text-halo-width': 1.5 } },
          { id: 'city-ring', type: 'circle', source: 'cities', layout: { visibility: 'none' }, filter: ['>=', ['get', 'level'], 2], paint: { 'circle-radius': ['+', 10, ['*', 4, ['get', 'level']]], 'circle-color': 'transparent', 'circle-stroke-color': CAT_COLOR, 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.7 } },
          { id: 'city-dot', type: 'circle', source: 'cities', layout: { visibility: 'none' }, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3, 8, 6], 'circle-color': CAT_COLOR, 'circle-stroke-color': '#121619', 'circle-stroke-width': 1.5 } },
          { id: 'city-label', type: 'symbol', source: 'cities', layout: { visibility: 'none', 'text-field': ['concat', ['get', 'name'], '  ', ['get', 'mm'], ' mm'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true }, filter: ['>=', ['get', 'level'], 1], paint: { 'text-color': '#F2F4F8', 'text-halo-color': '#121619', 'text-halo-width': 1.5 } },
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
    m.on('click', 'city-dot', e => { const name = e.features?.[0]?.properties?.name; if (name && pickRef.current) pickRef.current(String(name)); });
    m.on('mouseenter', 'city-dot', () => { m.getCanvas().style.cursor = 'pointer'; });
    m.on('mouseleave', 'city-dot', () => { m.getCanvas().style.cursor = ''; });
    m.on('load', () => setLoaded(true));
    map.current = m;
    const placed = markers.current;
    return () => { m.remove(); map.current = null; placed.clear(); };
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
      const vehicleLabel = v.status === 'available' ? `${v.type} · idle at ${v.depotId}` : v.status === 'returning' ? `Returning to ${v.depotId}` : `${d ? `${d.quantity} ${ITEMS[d.item].unit} ${ITEMS[d.item].label.toLowerCase()}` : ''} → ${r?.shelter ?? ''}${v.status === 'held' ? ' (holding)' : ''}`;
      return { type: 'Feature', properties: { id: v.id, status: v.status, label: vehicleLabel }, geometry: { type: 'Point', coordinates: v.coordinate } };
    });
    (m.getSource('vehicles') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [loaded, state.vehicles, state.deliveries, state.requests]);

  // National flood-watch mode: rain field + city hotspots.
  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const vis = mode === 'india' ? 'visible' : 'none';
    for (const id of ['rain-heat', 'storm-eye', 'storm-label', 'city-ring', 'city-dot', 'city-label']) m.setLayoutProperty(id, 'visibility', vis);
    if (mode === 'india') m.fitBounds(INDIA, { padding: 20, duration: 1600 });
    else m.fitBounds(state.theatre.bounds, { padding: 16, duration: 1600 });
  }, [loaded, mode, state.theatre]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m || !forecast) return;
    const features: GeoJSON.Feature[] = forecast.grid.map(g => ({ type: 'Feature', properties: { p: rainValue(g.hourly, hour, g.lat, g.lon, scenario) }, geometry: { type: 'Point', coordinates: [g.lon, g.lat] } }));
    for (const c of forecast.cities) features.push({ type: 'Feature', properties: { p: rainValue(c.hourly, hour, c.lat, c.lon, scenario) }, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } });
    if (scenario === 'cyclone') {
      // Dense ring of samples so the storm reads as a coherent rain band.
      const c = cycloneCentre(hour);
      for (let r = 0.4; r <= 2.4; r += 0.5) for (let a = 0; a < 360; a += 30) {
        const lon = c.lon + Math.cos((a * Math.PI) / 180) * r, lat = c.lat + Math.sin((a * Math.PI) / 180) * r;
        features.push({ type: 'Feature', properties: { p: rainValue([], hour, lat, lon, 'cyclone') }, geometry: { type: 'Point', coordinates: [lon, lat] } });
      }
    }
    (m.getSource('rain') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    (m.getSource('storm') as GeoJSONSource).setData(scenario === 'cyclone'
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [cycloneCentre(hour).lon, cycloneCentre(hour).lat] } }] }
      : empty);
  }, [loaded, forecast, hour, scenario]);

  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const features: GeoJSON.Feature[] = spots.map(s => ({ type: 'Feature', properties: { name: s.name, level: s.category.level, mm: Math.round(s.next48) }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } }));
    (m.getSource('cities') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  }, [loaded, spots]);

  useEffect(() => {
    if (!loaded || !focus) return;
    map.current?.flyTo({ center: [focus.lon, focus.lat], zoom: focus.zoom, duration: 1800, essential: true });
  }, [loaded, focus]);

  // HTML markers for depots and shelters.
  useEffect(() => {
    const m = map.current;
    if (!loaded || !m) return;
    const seen = new Set<string>();
    const tid = state.theatre.id;
    for (const d of state.depots) {
      const key = `${tid}:${d.id}`;
      seen.add(key);
      if (!markers.current.has(key)) {
        const el = document.createElement('div');
        el.className = 'marker-depot';
        el.innerHTML = `<span class="sq"></span><span class="marker-tag">${d.id} · ${d.area}</span>`;
        el.title = d.name;
        markers.current.set(key, { el, marker: new Marker({ element: el, anchor: 'left', offset: [-8, 0] }).setLngLat(d.coordinate).addTo(m) });
      }
      markers.current.get(key)!.el.style.visibility = mode === 'india' ? 'hidden' : 'visible';
    }
    for (const r of state.requests) {
      const key = `${tid}:${r.id}`;
      seen.add(key);
      let entry = markers.current.get(key);
      if (!entry) {
        const el = document.createElement('div');
        el.innerHTML = `<span class="dot"></span><span class="marker-tag"></span>`;
        entry = { el, marker: new Marker({ element: el, anchor: 'left', offset: [-7, 0] }).setLngLat(r.coordinate).addTo(m) };
        markers.current.set(key, entry);
      }
      const st = requestStatus(state, r);
      entry.el.className = `marker-shelter ${st === 'fulfilled' ? 'done' : ''} ${st === 'unmet' ? 'unmet' : ''}`;
      entry.el.style.visibility = mode === 'india' ? 'hidden' : 'visible';
      entry.el.style.color = PRIORITY_COLOR[r.priority];
      entry.el.title = `${r.shelter} · ${r.quantity} ${ITEMS[r.item].unit} ${ITEMS[r.item].label.toLowerCase()} · ${st.replace('_', ' ')}`;
      (entry.el.querySelector('.marker-tag') as HTMLElement).textContent = `${r.area}${st === 'fulfilled' ? ' ✓' : ''}`;
    }
    for (const [id, entry] of markers.current) if (!seen.has(id)) { entry.marker.remove(); markers.current.delete(id); }
  }, [loaded, state, mode]);

  return (
    <div className={`map-wrap ${closing ? 'closing' : ''}`}>
      <div ref={container} className="map" role="application" aria-label={mode === 'india' ? 'Map of India showing the rain forecast field and flood hotspots' : `Operations map of ${state.theatre.name} showing shelters, depots, vehicles, routes, flood zones and closures`} />
      {!ready && <div className="map-toast" style={{ color: 'var(--muted)', borderColor: 'var(--line)' }}>Loading road graph…</div>}
      {closing && <div className="map-toast" role="status">Click a road to close it · Esc to cancel</div>}
      {mode === 'theatre' && <div className="map-tools">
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
      </div>}
      {mode === 'theatre' && <div className="map-legend" aria-hidden>
        <span><i style={{ background: '#3DDBD9' }} />Delivery route</span>
        <span><i style={{ background: 'repeating-linear-gradient(90deg,#A2A9B0 0 4px,transparent 4px 8px)' }} />Route before revision</span>
        <span><i style={{ background: '#FF8389', height: 5 }} />Road closure</span>
        <span><i style={{ background: '#F4B86040', height: 9, border: '1px dashed #F4B860' }} />Flood risk (slow)</span>
        <span><i style={{ background: '#FF838955', height: 9, border: '1px solid #FF8389' }} />Flooded (impassable)</span>
        {state.disruptions.unsafe && <span><i style={{ background: '#FF838929', height: 9, border: '1.5px dashed #F2F4F8' }} />Unsafe area (convoys barred)</span>}
      </div>}
    </div>
  );
}
