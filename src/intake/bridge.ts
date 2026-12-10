// Local bridge between the citizen page, the coordinator console and the driver
// page. It uses BroadcastChannel plus localStorage, so the three views talk to
// each other across tabs on one device with no server and no account. In a
// field deployment this is the seam where an SMS gateway or a sync API plugs in.
// Every read is validated: storage can hold anything.
import type { CitizenIntake, Coordinate, Item, Priority } from '../engine/types';

const CHANNEL = 'relay-bridge-v1';
const KEY = { outbox: 'relay.outbox.v1', status: 'relay.status.v1', theatre: 'relay.theatre.v1', jobs: 'relay.jobs.v1' } as const;
const OUTBOX_TTL_MS = 12 * 3600_000;
const MAX_OUTBOX = 60;

export interface OutboxEntry extends CitizenIntake { createdAt: number; lang: string; theatreId: string }

export type StepStatus = 'fulfilled' | 'en_route' | 'queued' | 'partial' | 'unmet' | 'open';
export interface ItemStatus { item: Item; quantity: number; delivered: number; status: StepStatus; vehicle?: string; etaMin?: number; reason?: string }
export interface TrackingStatus { tracking: string; updatedAt: number; theatre: string; clockMin: number; started: boolean; priority?: Priority; items: ItemStatus[]; rejected?: string }

export interface TheatreInfo { id: string; name: string; region: string; bounds: [[number, number], [number, number]]; places: Array<{ name: string; coordinate: Coordinate }>; updatedAt: number }

export interface JobInfo { delivery: string; vehicle: string; driver: string; sms: string; shelter: string; updatedAt: number }

export type BridgeMessage =
  | { kind: 'intake'; entry: OutboxEntry }
  | { kind: 'status' }
  | { kind: 'theatre' }
  | { kind: 'jobs' }
  | { kind: 'reply'; sms: string; at: number };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function read<T>(key: string, check: (v: unknown) => v is T, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v: unknown = JSON.parse(raw);
    return check(v) ? v : fallback;
  } catch { return fallback; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked: the channel still delivers */ }
}

let channel: BroadcastChannel | null = null;
function ch() {
  if (!channel && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL);
  return channel;
}
export function post(msg: BridgeMessage) { try { ch()?.postMessage(msg); } catch { /* closed */ } }

/** Subscribe to bridge messages from other tabs (and storage changes as a fallback). Returns an unsubscribe function. */
export function listen(fn: (msg: BridgeMessage) => void) {
  const c = ch();
  const onMsg = (e: MessageEvent) => { if (isObj(e.data) && typeof e.data.kind === 'string') fn(e.data as BridgeMessage); };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY.status) fn({ kind: 'status' });
    else if (e.key === KEY.theatre) fn({ kind: 'theatre' });
    else if (e.key === KEY.jobs) fn({ kind: 'jobs' });
  };
  c?.addEventListener('message', onMsg);
  window.addEventListener('storage', onStorage);
  return () => { c?.removeEventListener('message', onMsg); window.removeEventListener('storage', onStorage); };
}

// ── outbox: citizen → console ────────────────────────────────────────────────

const isEntry = (v: unknown): v is OutboxEntry => isObj(v) && typeof v.tracking === 'string' && Array.isArray(v.coordinate) && Array.isArray(v.items) && typeof v.createdAt === 'number';

export function readOutbox(): OutboxEntry[] {
  const all = read(KEY.outbox, (v): v is unknown[] => Array.isArray(v), []);
  const now = Date.now();
  return all.filter(isEntry).filter(e => now - e.createdAt < OUTBOX_TTL_MS);
}
export function submitIntake(entry: OutboxEntry) {
  const list = readOutbox().filter(e => e.tracking !== entry.tracking);
  list.push(entry);
  write(KEY.outbox, list.slice(-MAX_OUTBOX));
  post({ kind: 'intake', entry });
}
export const findEntry = (tracking: string) => readOutbox().find(e => e.tracking === tracking) ?? null;

// ── status: console → citizen ────────────────────────────────────────────────

export function readStatus(tracking: string): TrackingStatus | null {
  const map = read(KEY.status, isObj, {});
  const v = map[tracking];
  return isObj(v) && Array.isArray(v.items) && typeof v.updatedAt === 'number' ? (v as unknown as TrackingStatus) : null;
}
export function publishStatus(list: TrackingStatus[]) {
  write(KEY.status, Object.fromEntries(list.map(s => [s.tracking, s])));
  post({ kind: 'status' });
}

// ── theatre: console → citizen (where help can reach) ───────────────────────

const isTheatre = (v: unknown): v is TheatreInfo => isObj(v) && typeof v.id === 'string' && typeof v.name === 'string' && Array.isArray(v.bounds) && Array.isArray(v.places);
export const readTheatre = () => read<TheatreInfo | null>(KEY.theatre, (v): v is TheatreInfo | null => isTheatre(v), null);
export function publishTheatre(t: TheatreInfo) {
  const prev = readTheatre();
  if (prev && prev.id === t.id && prev.places.length === t.places.length) return;
  write(KEY.theatre, t);
  post({ kind: 'theatre' });
}

// ── jobs: console → driver ───────────────────────────────────────────────────

const isJob = (v: unknown): v is JobInfo => isObj(v) && typeof v.delivery === 'string' && typeof v.sms === 'string';
export const readJobs = (): JobInfo[] => read(KEY.jobs, (v): v is unknown[] => Array.isArray(v), []).filter(isJob);
export function publishJobs(jobs: JobInfo[]) {
  const prev = readJobs();
  if (prev.length === jobs.length && prev.every((j, i) => j.sms === jobs[i].sms)) return;
  write(KEY.jobs, jobs);
  post({ kind: 'jobs' });
}

// ── tracking codes ───────────────────────────────────────────────────────────

/** Unambiguous alphabet: no 0/O, 1/I/L, so a code read out over a phone survives. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newTrackingCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = [...bytes].map(b => ALPHABET[b % ALPHABET.length]);
  return `RLY-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}
