export type Coordinate = [number, number];
export type Item = 'water' | 'food' | 'medical' | 'blankets';
export type Priority = 'critical' | 'high' | 'normal';
export type AgentName = 'Weather' | 'Demand' | 'Supply' | 'Routing' | 'Dispatch' | 'Coordinator';

export const ITEMS: Record<Item, { label: string; unit: string; noun: string; kg: number; urgency: number }> = {
  water: { label: 'Drinking water', unit: 'L', noun: 'L of drinking water', kg: 1, urgency: 12 },
  food: { label: 'Food kits', unit: 'kits', noun: 'food kits', kg: 2, urgency: 8 },
  medical: { label: 'Medical kits', unit: 'kits', noun: 'medical kits', kg: 1.2, urgency: 15 },
  blankets: { label: 'Blankets', unit: 'pcs', noun: 'blankets', kg: 1.5, urgency: 4 },
};
export const ITEM_KEYS = Object.keys(ITEMS) as Item[];

export interface Route {
  coordinates: Coordinate[];
  /** Cumulative km at each coordinate. */
  cum: number[];
  edges: number[];
  roads: number[];
  /** Cumulative km at the end of each edge. */
  edgeEndKm: number[];
  distanceKm: number;
  minutes: number;
  /** Km driven through flood-risk zones. */
  riskKm: number;
}

export interface ReliefRequest {
  id: string;
  shelter: string;
  area: string;
  coordinate: Coordinate;
  item: Item;
  quantity: number;
  delivered: number;
  people: number;
  priority: Priority;
  createdAt: number; // simulation minute
  note: string;
  /** Quantity the last coordination cycle could not plan, with the reason. */
  unmet: number;
  unmetReason: string;
}

export interface Depot {
  id: string;
  name: string;
  area: string;
  coordinate: Coordinate;
  /** On-hand stock that has not been loaded on a vehicle. */
  stock: Record<Item, number>;
}

export interface Reservation {
  id: string;
  requestId: string;
  depotId: string;
  item: Item;
  quantity: number;
  createdAt: number;
}

export type VehicleStatus = 'available' | 'en_route' | 'returning' | 'held';

export interface Vehicle {
  id: string;
  name: string;
  driver: string;
  type: 'Truck' | 'Van';
  capacityKg: number;
  depotId: string;
  coordinate: Coordinate;
  status: VehicleStatus;
  route: Route | null;
  progress: number;
  deliveryId: string | null;
  /** Route the vehicle was on before its last revision, for the map ghost line. */
  previousRoute: Coordinate[] | null;
}

export interface Delivery {
  id: string;
  requestId: string;
  depotId: string;
  vehicleId: string;
  item: Item;
  quantity: number;
  status: 'en_route' | 'held' | 'delivered';
  createdAt: number;
  eta: number;
  originalEta: number;
  revisions: number;
  reason: string;
  deliveredAt?: number;
}

export interface Check { label: string; pass: boolean; detail?: string }

export interface ActivityEvent {
  id: string;
  t: number; // simulation minute
  agent: AgentName;
  kind: 'alert' | 'proposal' | 'check' | 'decision' | 'ai';
  severity: 'info' | 'success' | 'warning' | 'critical';
  title: string;
  detail: string;
  checks?: Check[];
  cycle?: number;
}

export interface Closure {
  id: string;
  roads: number[];
  label: string;
  coordinates: Coordinate[][];
  reason: string;
  t: number;
}

export interface FloodZone {
  id: string;
  name: string;
  center: Coordinate;
  riskRadiusKm: number;
  floodRadiusKm: number;
  /** 'unsafe' = area of reported hostilities: relief convoys barred from the core. */
  kind?: 'flood' | 'unsafe';
}

export interface RouteRevision {
  id: string;
  t: number;
  deliveryId: string;
  vehicleId: string;
  shelter: string;
  trigger: string;
  beforeMinutes: number;
  beforeKm: number;
  afterMinutes: number | null;
  afterKm: number | null;
  riskKm: number;
  rejected: Array<{ label: string; minutes: number | null; reason: string }>;
  checks: Check[];
  outcome: 'rerouted' | 'held';
}

export interface Weather {
  rainMm: number;
  windKph: number;
  condition: string;
  level: 'watch' | 'warning' | 'severe';
}

export interface AiState {
  mode: 'off' | 'local' | 'hosted';
  status: 'idle' | 'thinking' | 'ok' | 'unavailable';
  model: string;
  lastNote: string;
  brief: string;
  briefAt: number | null;
}

export interface Lake { name: string; center: Coordinate; radiusKm: number; floodsAt: number }

/** A relief request submitted by a citizen through the public intake page or SMS. */
export interface CitizenIntake {
  /** Private tracking code, e.g. RLY-7KQ2-M4XD. One engine request is created per item. */
  tracking: string;
  place: string;
  coordinate: Coordinate;
  items: Array<{ item: Item; quantity: number }>;
  people: number;
  priority: Priority;
  note: string;
}

export interface RequestSeed {
  shelter: string; area: string; coordinate: Coordinate; item: Item; quantity: number; people: number; priority: Priority; note: string;
}

/** Where the operation runs: Bengaluru East by default, or any area loaded from OpenStreetMap. */
export interface Theatre {
  id: string;
  name: string;
  region: string;
  bounds: [[number, number], [number, number]];
  lakes: Lake[];
  sos: RequestSeed;
  fallbackClosure: Coordinate;
  source: 'bundled' | 'live-osm';
}

export interface OperationState {
  theatre: Theatre;
  revision: number;
  clock: number; // simulation minutes since operation start
  cycle: number;
  requests: ReliefRequest[];
  depots: Depot[];
  reservations: Reservation[];
  vehicles: Vehicle[];
  deliveries: Delivery[];
  closures: Closure[];
  zones: FloodZone[];
  weather: Weather;
  events: ActivityEvent[];
  revisions: RouteRevision[];
  /** Command ids already applied, so repeated clicks or retries cannot double-apply. */
  applied: string[];
  cycleRequested: string | null;
  /** Citizen tracking codes the Demand agent refused, with the reason shown to the citizen. */
  intakeRejected: Record<string, string>;
  disruptions: { bridge: boolean; shortage: boolean; surge: boolean; sos: boolean; unsafe: boolean };
  seq: number;
}
