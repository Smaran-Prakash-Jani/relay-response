"""Compact the OpenStreetMap assets in ../relay-map-assets for the browser.

Writes public/data/graph.bin (routing graph, largest connected component),
public/data/graph-names.json, public/data/roads.geojson and water.geojson.
Run: python3 -I scripts/build_data.py <assets-dir> <out-dir>
"""
import json, struct, sys
from array import array
from pathlib import Path

src = Path(sys.argv[1])
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service']
def cls(h):
    h = (h or 'residential').replace('_link', '')
    return CLASSES.index(h) if h in CLASSES else CLASSES.index('residential')

g = json.loads((src / 'graph.json').read_text())
nodes = {n['id']: n['coordinate'] for n in g['nodes']}

# Largest weakly connected component.
adj = {}
for e in g['edges']:
    adj.setdefault(e['from'], []).append(e['to'])
    adj.setdefault(e['to'], []).append(e['from'])
seen, best = set(), []
for nid in nodes:
    if nid in seen: continue
    comp = [nid]; seen.add(nid); i = 0
    while i < len(comp):
        for nx in adj.get(comp[i], []):
            if nx not in seen: seen.add(nx); comp.append(nx)
        i += 1
    if len(comp) > len(best): best = comp
keep = set(best)
index = {nid: i for i, nid in enumerate(best)}

road_index, road_name, road_class, names, name_index = {}, array('I'), array('B'), [], {}
e_from, e_to, e_len, e_road, e_ss, e_sl = (array('I'), array('I'), array('f'), array('I'), array('I'), array('I'))
s_lon, s_lat = array('i'), array('i')
for e in g['edges']:
    if e['from'] not in keep or e['to'] not in keep: continue
    rid = e['roadId']
    if rid not in road_index:
        road_index[rid] = len(road_index)
        nm = e.get('name') or ''
        if nm not in name_index: name_index[nm] = len(names); names.append(nm)
        road_name.append(name_index[nm]); road_class.append(cls(e.get('highway')))
    e_from.append(index[e['from']]); e_to.append(index[e['to']]); e_len.append(e['distanceKm'])
    e_road.append(road_index[rid]); e_ss.append(len(s_lon))
    inner = e['coordinates'][1:-1]
    e_sl.append(len(inner))
    for lon, lat in inner:
        s_lon.append(round(lon * 1e6)); s_lat.append(round(lat * 1e6))

n_lon = array('i', (round(nodes[n][0] * 1e6) for n in best))
n_lat = array('i', (round(nodes[n][1] * 1e6) for n in best))
while len(road_class) % 4: road_class.append(0)

with open(out / 'graph.bin', 'wb') as f:
    f.write(b'RLY1')
    f.write(struct.pack('<IIII', len(best), len(e_from), len(s_lon), len(road_name)))
    for arr in (n_lon, n_lat, e_from, e_to, e_len, e_road, e_ss, e_sl, s_lon, s_lat, road_name, road_class):
        f.write(arr.tobytes())
(out / 'graph-names.json').write_text(json.dumps({'names': names, 'classes': CLASSES, 'attribution': '© OpenStreetMap contributors (ODbL 1.0)'}, separators=(',', ':')))

def rnd(c):
    return [round(c[0], 5), round(c[1], 5)] if isinstance(c[0], (int, float)) else [rnd(x) for x in c]

roads = json.loads((src / 'roads.geojson').read_text())
feats = [{'type': 'Feature', 'properties': {'c': cls(f['properties'].get('highway'))}, 'geometry': {'type': f['geometry']['type'], 'coordinates': rnd(f['geometry']['coordinates'])}} for f in roads['features']]
(out / 'roads.geojson').write_text(json.dumps({'type': 'FeatureCollection', 'features': feats}, separators=(',', ':')))
water = json.loads((src / 'water.geojson').read_text())
wf = [{'type': 'Feature', 'properties': {'n': f['properties'].get('name') or ''}, 'geometry': {'type': f['geometry']['type'], 'coordinates': rnd(f['geometry']['coordinates'])}} for f in water['features']]
(out / 'water.geojson').write_text(json.dumps({'type': 'FeatureCollection', 'features': wf}, separators=(',', ':')))
print('nodes', len(best), 'edges', len(e_from), 'shape', len(s_lon), 'roads', len(road_name), 'names', len(names))
