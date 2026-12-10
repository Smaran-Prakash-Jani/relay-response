// Live rainfall forecast for India and neighbouring areas (Open-Meteo, no key needed).
// Used by the national flood-watch view; the operation theatre keeps its own scenario rain.

export interface City { name: string; state: string; lat: number; lon: number }

// Major and flood-prone cities, plus neighbouring capitals. Coordinates are approximate city centres.
export const CITIES: City[] = [
  ['Mumbai', 'Maharashtra', 19.076, 72.878], ['Pune', 'Maharashtra', 18.52, 73.857], ['Nagpur', 'Maharashtra', 21.146, 79.088],
  ['Ratnagiri', 'Maharashtra', 16.99, 73.312], ['Kolhapur', 'Maharashtra', 16.705, 74.243], ['Nashik', 'Maharashtra', 19.998, 73.79],
  ['Delhi', 'Delhi', 28.614, 77.209], ['Kolkata', 'West Bengal', 22.573, 88.364], ['Siliguri', 'West Bengal', 26.727, 88.395],
  ['Chennai', 'Tamil Nadu', 13.083, 80.271], ['Coimbatore', 'Tamil Nadu', 11.017, 76.956], ['Madurai', 'Tamil Nadu', 9.925, 78.12],
  ['Bengaluru', 'Karnataka', 12.972, 77.594], ['Mysuru', 'Karnataka', 12.296, 76.639], ['Mangaluru', 'Karnataka', 12.914, 74.856],
  ['Belagavi', 'Karnataka', 15.85, 74.498], ['Hubballi', 'Karnataka', 15.365, 75.124],
  ['Hyderabad', 'Telangana', 17.385, 78.487], ['Warangal', 'Telangana', 17.968, 79.594],
  ['Visakhapatnam', 'Andhra Pradesh', 17.687, 83.218], ['Vijayawada', 'Andhra Pradesh', 16.506, 80.648], ['Tirupati', 'Andhra Pradesh', 13.629, 79.419], ['Nellore', 'Andhra Pradesh', 14.443, 79.987],
  ['Kochi', 'Kerala', 9.931, 76.267], ['Thiruvananthapuram', 'Kerala', 8.524, 76.936], ['Kozhikode', 'Kerala', 11.259, 75.78],
  ['Puducherry', 'Puducherry', 11.914, 79.815], ['Panaji', 'Goa', 15.491, 73.828],
  ['Ahmedabad', 'Gujarat', 23.023, 72.571], ['Surat', 'Gujarat', 21.17, 72.831], ['Vadodara', 'Gujarat', 22.307, 73.181], ['Rajkot', 'Gujarat', 22.303, 70.802],
  ['Jaipur', 'Rajasthan', 26.912, 75.787], ['Udaipur', 'Rajasthan', 24.585, 73.712], ['Jodhpur', 'Rajasthan', 26.239, 73.024],
  ['Lucknow', 'Uttar Pradesh', 26.847, 80.947], ['Kanpur', 'Uttar Pradesh', 26.449, 80.332], ['Varanasi', 'Uttar Pradesh', 25.318, 82.974],
  ['Prayagraj', 'Uttar Pradesh', 25.436, 81.846], ['Gorakhpur', 'Uttar Pradesh', 26.76, 83.373], ['Agra', 'Uttar Pradesh', 27.177, 78.008],
  ['Patna', 'Bihar', 25.594, 85.138], ['Darbhanga', 'Bihar', 26.152, 85.897], ['Muzaffarpur', 'Bihar', 26.12, 85.365],
  ['Guwahati', 'Assam', 26.144, 91.736], ['Dibrugarh', 'Assam', 27.472, 94.912], ['Silchar', 'Assam', 24.833, 92.779],
  ['Bhubaneswar', 'Odisha', 20.296, 85.825], ['Cuttack', 'Odisha', 20.462, 85.883], ['Puri', 'Odisha', 19.813, 85.831],
  ['Bhopal', 'Madhya Pradesh', 23.26, 77.413], ['Indore', 'Madhya Pradesh', 22.72, 75.858], ['Jabalpur', 'Madhya Pradesh', 23.181, 79.987],
  ['Raipur', 'Chhattisgarh', 21.251, 81.63], ['Ranchi', 'Jharkhand', 23.344, 85.31],
  ['Dehradun', 'Uttarakhand', 30.317, 78.032], ['Haridwar', 'Uttarakhand', 29.946, 78.164], ['Shimla', 'Himachal Pradesh', 31.105, 77.173],
  ['Srinagar', 'Jammu and Kashmir', 34.084, 74.797], ['Jammu', 'Jammu and Kashmir', 32.727, 74.857], ['Leh', 'Ladakh', 34.153, 77.578],
  ['Chandigarh', 'Chandigarh', 30.734, 76.779], ['Amritsar', 'Punjab', 31.634, 74.872],
  ['Imphal', 'Manipur', 24.817, 93.937], ['Shillong', 'Meghalaya', 25.578, 91.893], ['Agartala', 'Tripura', 23.831, 91.287],
  ['Aizawl', 'Mizoram', 23.727, 92.718], ['Gangtok', 'Sikkim', 27.339, 88.607], ['Itanagar', 'Arunachal Pradesh', 27.084, 93.605],
  ['Kohima', 'Nagaland', 25.674, 94.11], ['Port Blair', 'Andaman and Nicobar', 11.623, 92.726],
  ['Kathmandu', 'Nepal', 27.717, 85.324], ['Dhaka', 'Bangladesh', 23.81, 90.413], ['Colombo', 'Sri Lanka', 6.927, 79.861], ['Thimphu', 'Bhutan', 27.472, 89.639],
].map(([name, state, lat, lon]) => ({ name, state, lat, lon }) as City);

export interface Forecast {
  /** ISO hour labels (IST), shared by every point. */
  times: string[];
  grid: Array<{ lat: number; lon: number; hourly: number[] }>;
  cities: Array<City & { hourly: number[] }>;
  fetchedAt: number;
  source?: 'live' | 'snapshot';
}

/** IMD 24-hour rainfall categories (mm/day). */
export function imdCategory(mmPerDay: number) {
  if (mmPerDay >= 204.5) return { label: 'Extremely heavy', level: 4 };
  if (mmPerDay >= 115.6) return { label: 'Very heavy', level: 3 };
  if (mmPerDay >= 64.5) return { label: 'Heavy', level: 2 };
  if (mmPerDay >= 15.6) return { label: 'Moderate', level: 1 };
  if (mmPerDay >= 2.5) return { label: 'Light', level: 0 };
  return { label: 'Dry', level: -1 };
}

const GRID_STEP = 2.5;
function gridPoints() {
  const pts: Array<{ lat: number; lon: number }> = [];
  for (let lat = 6.5; lat <= 37; lat += GRID_STEP) for (let lon = 68; lon <= 97.5; lon += GRID_STEP) pts.push({ lat: +lat.toFixed(2), lon: +lon.toFixed(2) });
  return pts;
}

async function fetchBatch(points: Array<{ lat: number; lon: number }>, signal: AbortSignal) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', points.map(p => p.lat).join(','));
  url.searchParams.set('longitude', points.map(p => p.lon).join(','));
  url.searchParams.set('hourly', 'precipitation');
  url.searchParams.set('forecast_days', '2');
  url.searchParams.set('timezone', 'Asia/Kolkata');
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const json = await res.json();
  const list = (Array.isArray(json) ? json : [json]) as Array<{ hourly?: { time: string[]; precipitation: Array<number | null> } }>;
  return list.map(r => ({ time: r.hourly?.time ?? [], values: (r.hourly?.precipitation ?? []).map(v => v ?? 0) }));
}

const CACHE_KEY = 'relay-india-forecast-v2';
let inflight: Promise<Forecast> | null = null;

/** Live forecast (cached 45 min, one request set per page) with a bundled snapshot as fallback. */
export function loadForecast(): Promise<Forecast> {
  inflight ??= loadLive().catch(async err => {
    const res = await fetch('/data/forecast-snapshot.json');
    if (!res.ok) throw err;
    return { ...(await res.json() as Forecast), source: 'snapshot' as const };
  });
  return inflight;
}

export async function fetchLiveForecast(signal: AbortSignal): Promise<Forecast> {
  const grid = gridPoints();
  const chunks: Array<typeof grid> = [];
  for (let i = 0; i < grid.length; i += 80) chunks.push(grid.slice(i, i + 80));
  const cityRes = await fetchBatch(CITIES, signal);
  const gridRes: Array<{ time: string[]; values: number[] }> = [];
  for (const c of chunks) gridRes.push(...await fetchBatch(c, signal));
  return {
    times: cityRes[0]?.time ?? [],
    grid: grid.map((p, i) => ({ ...p, hourly: gridRes[i]?.values ?? [] })),
    cities: CITIES.map((c, i) => ({ ...c, hourly: cityRes[i]?.values ?? [] })),
    fetchedAt: Date.now(),
    source: 'live',
  };
}

async function loadLive(): Promise<Forecast> {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Forecast | null;
    if (cached && Date.now() - cached.fetchedAt < 45 * 60_000) return cached;
  } catch { /* ignore bad cache */ }
  const forecast = await fetchLiveForecast(AbortSignal.timeout(20000));
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(forecast)); } catch { /* storage full */ }
  return forecast;
}

export type RainScenario = 'forecast' | 'x3' | 'cyclone';

// Simulated Bay of Bengal cyclone (illustrative, modelled on December landfalls near Chennai).
// Hour, longitude, latitude of the centre along its track.
const TRACK: Array<[number, number, number]> = [[0, 84.6, 13.2], [12, 82.3, 13.15], [22, 80.45, 13.1], [30, 79.2, 13.0], [38, 77.9, 12.95], [47, 76.3, 12.8]];

export function cycloneCentre(hour: number): { lon: number; lat: number; intensity: number } {
  let i = 0;
  while (i < TRACK.length - 2 && hour > TRACK[i + 1][0]) i++;
  const [h0, x0, y0] = TRACK[i];
  const [h1, x1, y1] = TRACK[i + 1];
  const f = Math.min(1, Math.max(0, (hour - h0) / (h1 - h0)));
  // Peak rain rate (mm/h) holds over the sea, then decays after landfall.
  const intensity = hour <= 22 ? 34 : 34 * Math.max(0.4, 1 - (hour - 22) / 40);
  return { lon: x0 + (x1 - x0) * f, lat: y0 + (y1 - y0) * f, intensity };
}

function cycloneRain(hour: number, lat: number, lon: number) {
  const c = cycloneCentre(hour);
  const dx = (lon - c.lon) * Math.cos((lat * Math.PI) / 180);
  const dy = lat - c.lat;
  return c.intensity * Math.exp(-(dx * dx + dy * dy) / (2 * 1.05 * 1.05));
}

/** Rain rate (mm/h) at a point for a scenario: live forecast, ×3 stress test, or forecast + simulated cyclone. */
export function rainValue(hourly: number[], hour: number, lat: number, lon: number, scenario: RainScenario) {
  const base = hourly[hour] ?? 0;
  if (scenario === 'x3') return base * 3;
  if (scenario === 'cyclone') return base + cycloneRain(hour, lat, lon);
  return base;
}

export interface Hotspot extends City { next24: number; next48: number; peak: number; category: ReturnType<typeof imdCategory> }

/** Cities ranked by rain over the next 48 hours under the chosen scenario. */
export function hotspots(f: Forecast, scenario: RainScenario): Hotspot[] {
  return f.cities.map(c => {
    const series = f.times.map((_, h) => rainValue(c.hourly, h, c.lat, c.lon, scenario));
    const d1 = series.slice(0, 24).reduce((a, b) => a + b, 0);
    const d2 = series.slice(24, 48).reduce((a, b) => a + b, 0);
    return { ...c, next24: d1, next48: d1 + d2, peak: Math.max(0, ...series), category: imdCategory(Math.max(d1, d2)) };
  }).sort((a, b) => b.next48 - a.next48);
}

export function affectedStates(spots: Hotspot[]) {
  const states = new Map<string, Hotspot>();
  for (const s of spots) if (s.category.level >= 2 && !states.has(s.state)) states.set(s.state, s);
  return [...states.values()];
}
