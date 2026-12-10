// Small interactive map for dropping a location pin inside the operation area.
import type * as maplibregl from 'maplibre-gl';
import { Map as MLMap, Marker, NavigationControl, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Coordinate } from '../engine/types';

setWorkerUrl(new URL(workerUrl, location.href).href);

const label = ['coalesce', ['get', 'name:en'], ['get', 'name']] as maplibregl.ExpressionSpecification;

type Bounds = [[number, number], [number, number]];

export function PinMap({ bounds, pin, places, onPick }: { bounds: Bounds; pin: Coordinate | null; places: Array<{ name: string; coordinate: Coordinate }>; onPick: (c: Coordinate) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const pickRef = useRef(onPick);
  useLayoutEffect(() => { pickRef.current = onPick; });
  const key = JSON.stringify(bounds);

  useEffect(() => {
    if (!el.current) return;
    const b = JSON.parse(key) as Bounds;
    const pad = 0.04;
    const m = new MLMap({
      container: el.current,
      bounds: b, fitBoundsOptions: { padding: 12 },
      maxBounds: [[b[0][0] - pad, b[0][1] - pad], [b[1][0] + pad, b[1][1] + pad]],
      maxZoom: 17.5,
      attributionControl: { compact: true, customAttribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> · <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a>' },
      style: {
        version: 8,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: {
          ofm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          area: { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[b[0][0], b[0][1]], [b[1][0], b[0][1]], [b[1][0], b[1][1]], [b[0][0], b[1][1]], [b[0][0], b[0][1]]]] } } },
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#121619' } },
          { id: 'water', type: 'fill', source: 'ofm', 'source-layer': 'water', paint: { 'fill-color': '#15323b' } },
          { id: 'roads-minor', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 12, filter: ['match', ['get', 'class'], ['minor', 'service'], true, false], paint: { 'line-color': '#2a3135', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 16, 3] } },
          { id: 'roads', type: 'line', source: 'ofm', 'source-layer': 'transportation', filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], true, false], paint: { 'line-color': '#4f575c', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 16, 5] } },
          { id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#3DDBD9', 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } },
          { id: 'places', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 11, filter: ['match', ['get', 'class'], ['suburb', 'neighbourhood', 'quarter', 'town'], true, false], layout: { 'text-field': label, 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': '#a2a9b0', 'text-halo-color': '#121619', 'text-halo-width': 1.3 } },
        ],
      },
    });
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    m.on('click', e => pickRef.current([+e.lngLat.lng.toFixed(5), +e.lngLat.lat.toFixed(5)]));
    m.getCanvas().setAttribute('aria-label', 'Map of the operation area. Click to drop your location pin.');
    map.current = m;
    return () => { marker.current = null; m.remove(); map.current = null; };
  }, [key]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!pin) { marker.current?.remove(); marker.current = null; return; }
    if (!marker.current) {
      const dot = document.createElement('div');
      dot.className = 'p-pin';
      marker.current = new Marker({ element: dot, draggable: true }).setLngLat(pin).addTo(m);
      marker.current.on('dragend', () => { const ll = marker.current!.getLngLat(); pickRef.current([+ll.lng.toFixed(5), +ll.lat.toFixed(5)]); });
    } else marker.current.setLngLat(pin);
    m.easeTo({ center: pin, zoom: Math.max(m.getZoom(), 14), duration: 500 });
  }, [pin]);

  return (
    <div className="p-map">
      <div ref={el} className="p-map-canvas" />
      <div className="p-map-hint">{places.length ? 'Tap the map or drag the pin to where you are' : 'Tap the map to drop a pin'}</div>
    </div>
  );
}
