// Simulated Bengaluru flood-relief scenario. Every value here is scenario data,
// not live operational information. Road and lake geometry come from OpenStreetMap.
import type { Coordinate, Depot, FloodZone, Item, OperationState, Priority, ReliefRequest, Vehicle, Weather } from './types';

const stock = (water: number, food: number, medical: number, blankets: number): Record<Item, number> => ({ water, food, medical, blankets });

export const DEPOTS: Depot[] = [
  { id: 'DEP-A', name: 'HSR central warehouse', area: 'HSR Layout', coordinate: [77.6325, 12.9166], stock: stock(1400, 600, 60, 200) },
  { id: 'DEP-B', name: 'Marathahalli east depot', area: 'Marathahalli', coordinate: [77.6952, 12.9562], stock: stock(1600, 300, 150, 300) },
  { id: 'DEP-C', name: 'Whitefield supply hub', area: 'Whitefield', coordinate: [77.7412, 12.9755], stock: stock(900, 400, 90, 250) },
];

type RequestSeed = Pick<ReliefRequest, 'shelter' | 'area' | 'coordinate' | 'item' | 'quantity' | 'people' | 'priority' | 'note'>;

export const REQUESTS: RequestSeed[] = [
  { shelter: 'Bellandur relief shelter', area: 'Bellandur', coordinate: [77.6735, 12.9297], item: 'water', quantity: 700, people: 320, priority: 'critical', note: 'Drinking water below two hours of demand.' },
  { shelter: 'HSR community hall', area: 'HSR Layout', coordinate: [77.6442, 12.9121], item: 'food', quantity: 240, people: 240, priority: 'high', note: 'Hot meals for newly arrived families.' },
  { shelter: 'Whitefield relief point', area: 'Whitefield', coordinate: [77.7480, 12.9684], item: 'medical', quantity: 80, people: 180, priority: 'critical', note: 'First-aid kits requested by the on-site medical team.' },
  { shelter: 'Kadubeesanahalli school', area: 'Kadubeesanahalli', coordinate: [77.6998, 12.9398], item: 'blankets', quantity: 220, people: 220, priority: 'high', note: 'Overnight shelter for displaced residents.' },
  { shelter: 'HAL community centre', area: 'HAL', coordinate: [77.6580, 12.9632], item: 'water', quantity: 450, people: 160, priority: 'high', note: 'Piped supply cut by local flooding.' },
  { shelter: 'Varthur relief camp', area: 'Varthur', coordinate: [77.7468, 12.9418], item: 'food', quantity: 180, people: 180, priority: 'critical', note: 'Evening food for 180 residents.' },
  { shelter: 'Doddanekundi shelter', area: 'Doddanekundi', coordinate: [77.6951, 12.9776], item: 'blankets', quantity: 120, people: 120, priority: 'normal', note: 'Extra bedding for incoming families.' },
  { shelter: 'Sarjapur Road relief point', area: 'Sarjapur Road', coordinate: [77.6925, 12.9112], item: 'water', quantity: 600, people: 260, priority: 'high', note: 'Roadside point serving nearby settlements.' },
  { shelter: 'Koramangala block hall', area: 'Koramangala', coordinate: [77.6270, 12.9330], item: 'food', quantity: 150, people: 150, priority: 'normal', note: 'Dry rations for the night.' },
  { shelter: 'Mahadevapura govt school', area: 'Mahadevapura', coordinate: [77.6960, 12.9900], item: 'medical', quantity: 40, people: 90, priority: 'high', note: 'Elderly residents need medication kits.' },
];

export const SOS_REQUEST: RequestSeed = {
  shelter: 'Kundalahalli hospital annex', area: 'Kundalahalli', coordinate: [77.7140, 12.9600], item: 'medical', quantity: 150, people: 90,
  priority: 'critical', note: 'Overflow ward opened for injured residents. Needs trauma kits.',
};

const FLEET: Array<[string, string, 'Truck' | 'Van', string]> = [
  ['KA-01-RL-04', 'Arjun R.', 'Truck', 'DEP-A'],
  ['KA-01-RL-05', 'Meera K.', 'Van', 'DEP-A'],
  ['KA-01-RL-06', 'Irfan S.', 'Van', 'DEP-A'],
  ['KA-53-RL-07', 'Kavya N.', 'Truck', 'DEP-B'],
  ['KA-53-RL-08', 'Ravi M.', 'Van', 'DEP-B'],
  ['KA-53-RL-09', 'Asha P.', 'Van', 'DEP-B'],
  ['KA-53-RL-10', 'Dev S.', 'Truck', 'DEP-C'],
  ['KA-53-RL-11', 'Nisha V.', 'Van', 'DEP-C'],
];

/** Lakes from the OSM water layer (centroid, equivalent radius km). */
export const LAKES: Array<{ name: string; center: Coordinate; radiusKm: number; floodsAt: number }> = [
  { name: 'Bellandur Lake', center: [77.6617, 12.9343], radiusKm: 1.0, floodsAt: 70 },
  { name: 'Varthur Lake', center: [77.7334, 12.9473], radiusKm: 0.7, floodsAt: 70 },
  { name: 'Madiwala Lake', center: [77.6156, 12.9053], radiusKm: 0.52, floodsAt: 95 },
  { name: 'Doddanekundi Lake', center: [77.6879, 12.9751], radiusKm: 0.35, floodsAt: 95 },
  { name: 'Agara Lake', center: [77.6406, 12.9194], radiusKm: 0.3, floodsAt: 95 },
  { name: 'Kaikondrahalli Lake', center: [77.6734, 12.9136], radiusKm: 0.23, floodsAt: 95 },
];

export function weatherFor(rainMm: number): Weather {
  if (rainMm >= 70) return { rainMm, windKph: 34, condition: 'Extreme rainfall · lakes overflowing', level: 'severe' };
  if (rainMm >= 50) return { rainMm, windKph: 26, condition: 'Very heavy rainfall', level: 'warning' };
  return { rainMm, windKph: 18, condition: 'Heavy rainfall', level: 'watch' };
}

/** Weather agent model: risk grows with rainfall; lake cores flood past a threshold. */
export function zonesFor(rainMm: number): FloodZone[] {
  return LAKES.map((lake, i) => ({
    id: `FZ-${i + 1}`,
    name: lake.name,
    center: lake.center,
    riskRadiusKm: +(lake.radiusKm * (1 + rainMm / 55)).toFixed(2),
    floodRadiusKm: rainMm >= lake.floodsAt ? +(lake.radiusKm * 1.25).toFixed(2) : 0,
  }));
}

export const PRIORITY_WEIGHT: Record<Priority, number> = { critical: 3, high: 2, normal: 1 };

export function createScenario(): OperationState {
  const requests: ReliefRequest[] = REQUESTS.map((r, i) => ({ ...r, id: `REQ-${1041 + i}`, delivered: 0, createdAt: 0, unmet: 0, unmetReason: '' }));
  const depots = DEPOTS.map(d => ({ ...d, coordinate: [...d.coordinate] as Coordinate, stock: { ...d.stock } }));
  const vehicles: Vehicle[] = FLEET.map(([id, driver, type, depotId], i) => ({
    id, driver, type, depotId,
    name: `${type} ${i + 1}`,
    capacityKg: type === 'Truck' ? 1800 : 750,
    coordinate: [...depots.find(d => d.id === depotId)!.coordinate] as Coordinate,
    status: 'available', route: null, progress: 0, deliveryId: null, previousRoute: null,
  }));
  const rain = 42;
  return {
    revision: 0, clock: 0, cycle: 0, seq: 1, // EV-0 and EV-1 below are seed events
    requests, depots, vehicles,
    reservations: [], deliveries: [], closures: [], revisions: [],
    zones: zonesFor(rain), weather: weatherFor(rain),
    applied: [], cycleRequested: null,
    disruptions: { bridge: false, shortage: false, surge: false, sos: false },
    events: [
      { id: 'EV-0', t: 0, agent: 'Coordinator', kind: 'alert', severity: 'info', title: 'Operation initialised', detail: 'Simulated Bengaluru East flood response · 10 shelter requests · 3 depots · 8 vehicles.' },
      { id: 'EV-1', t: 0, agent: 'Weather', kind: 'alert', severity: 'warning', title: 'Heavy rainfall watch', detail: 'Scenario rainfall 42 mm/h. Low roads around Bellandur and Varthur lakes carry flood risk and are routed around where possible.' },
    ],
  };
}
