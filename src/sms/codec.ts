// Offline SMS codec for drivers and citizens without data.
// Every message is plain ASCII (GSM-7 safe), fits one 160-character SMS and
// ends with a CRC-16/CCITT-FALSE checksum, so a truncated or garbled message
// is rejected instead of sending a truck to the wrong place.
import type { Coordinate, Item, Priority } from '../engine/types';

export const SMS_LIMIT = 160;
const ITEM_CODE: Record<Item, string> = { water: 'W', food: 'F', medical: 'M', blankets: 'B' };
const CODE_ITEM: Record<string, Item> = { W: 'water', F: 'food', M: 'medical', B: 'blankets' };
const PRIORITY_CODE: Record<Priority, string> = { critical: 'C', high: 'H', normal: 'N' };
const CODE_PRIORITY: Record<string, Priority> = { C: 'critical', H: 'high', N: 'normal' };

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). Check value for "123456789" is 29B1. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= (text.charCodeAt(i) & 0xff) << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Reduce free text to SMS-safe ASCII: no field separators, no non-GSM characters. */
export function smsSafe(text: string, max: number): string {
  const ascii = text.normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/[|#;]/g, ' ').replace(/\s+/g, ' ').trim();
  return ascii.length > max ? `${ascii.slice(0, Math.max(0, max - 1)).trimEnd()}~` : ascii;
}

const seal = (body: string) => `${body}#${crc16(body)}`;

function unseal(raw: string): { body: string } | { error: string } {
  const text = raw.trim().replace(/\s*\n\s*/g, ' ');
  if (!text.startsWith('RLY1|')) return { error: 'Not a RELAY message. It should start with RLY1|' };
  const hash = text.lastIndexOf('#');
  if (hash < 0 || !/^[0-9A-F]{4}$/i.test(text.slice(hash + 1))) return { error: 'Checksum missing. The message may have been cut off.' };
  const body = text.slice(0, hash);
  if (crc16(body) !== text.slice(hash + 1).toUpperCase()) return { error: 'Checksum mismatch. The message was damaged in transit. Ask the console to resend.' };
  return { body };
}

const fields = (body: string) => {
  const out = new Map<string, string>();
  for (const part of body.split('|').slice(1)) {
    const i = part.indexOf(':');
    if (i > 0) out.set(part.slice(0, i), part.slice(i + 1));
  }
  return out;
};

const coord = (c: Coordinate) => `${c[1].toFixed(4)},${c[0].toFixed(4)}`;
function parseCoord(text: string | undefined): Coordinate | null {
  const m = /^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/.exec(text ?? '');
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

// ── Dispatch job: console → driver ──────────────────────────────────────────

export interface DriverJob {
  delivery: string;
  vehicle: string;
  item: Item;
  quantity: number;
  to: string;
  at: Coordinate;
  via: string[];
  etaMin: number;
}

/** Encode a job. Road names are dropped from the end until the message fits one SMS. */
export function encodeJob(job: DriverJob): string {
  const head = [
    'RLY1', `J:${smsSafe(job.delivery, 12)}`, `V:${smsSafe(job.vehicle, 12)}`,
    `Q:${Math.round(job.quantity)}${ITEM_CODE[job.item]}`, `TO:${smsSafe(job.to, 26)}`, `@:${coord(job.at)}`, `ETA:${Math.max(0, Math.round(job.etaMin))}`,
  ].join('|');
  const roads = job.via.map(r => smsSafe(r, 22)).filter(Boolean);
  for (let n = roads.length; n >= 0; n--) {
    const via = n ? `|VIA:${roads.slice(0, n).join('>')}${n < roads.length ? '>+' : ''}` : '';
    const sms = seal(head + via);
    if (sms.length <= SMS_LIMIT) return sms;
  }
  return seal(head).slice(0, SMS_LIMIT);
}

export function decodeJob(raw: string): DriverJob | { error: string } {
  const sealed = unseal(raw);
  if ('error' in sealed) return sealed;
  const f = fields(sealed.body);
  const q = /^(\d{1,6})([WFMB])$/.exec(f.get('Q') ?? '');
  const at = parseCoord(f.get('@'));
  const eta = Number(f.get('ETA'));
  if (!f.get('J') || !f.get('V') || !q || !at || !f.get('TO') || !Number.isFinite(eta)) return { error: 'This RELAY message is not a dispatch job.' };
  const via = (f.get('VIA') ?? '').split('>').filter(Boolean);
  return { delivery: f.get('J')!, vehicle: f.get('V')!, quantity: Number(q[1]), item: CODE_ITEM[q[2]], to: f.get('TO')!, at, via, etaMin: eta };
}

// ── Driver reply: driver → console ──────────────────────────────────────────

export type ReplyCode = 'ACK' | 'DLV' | 'BLK' | 'HELP';
export interface DriverReply { delivery: string; code: ReplyCode; road?: string }

export function encodeReply(r: DriverReply): string {
  const parts = ['RLY1', `R:${smsSafe(r.delivery, 12)}`, `S:${r.code}`];
  if (r.code === 'BLK' && r.road) parts.push(`AT:${smsSafe(r.road, 40)}`);
  return seal(parts.join('|'));
}

export function decodeReply(raw: string): DriverReply | { error: string } {
  const sealed = unseal(raw);
  if ('error' in sealed) return sealed;
  const f = fields(sealed.body);
  const code = f.get('S') as ReplyCode | undefined;
  if (!f.get('R') || !code || !['ACK', 'DLV', 'BLK', 'HELP'].includes(code)) return { error: 'This RELAY message is not a driver reply.' };
  return { delivery: f.get('R')!, code, road: f.get('AT') || undefined };
}

// ── Citizen SOS over SMS: citizen → console, for phones without data ───────

export interface IntakeSms {
  tracking: string;
  items: Array<{ item: Item; quantity: number }>;
  people: number;
  priority: Priority;
  at: Coordinate | null;
  place: string;
}

export function encodeIntake(x: IntakeSms): string {
  const needs = x.items.map(i => `${Math.round(i.quantity)}${ITEM_CODE[i.item]}`).join('+');
  const parts = ['RLY1', `T:${x.tracking}`, `N:${needs}`, `P:${Math.round(x.people)}${PRIORITY_CODE[x.priority]}`];
  if (x.at) parts.push(`@:${coord(x.at)}`);
  const body = parts.join('|');
  const room = SMS_LIMIT - body.length - '|L:'.length - 5;
  return seal(room > 3 && x.place ? `${body}|L:${smsSafe(x.place, room)}` : body);
}

export function decodeIntake(raw: string): IntakeSms | { error: string } {
  const sealed = unseal(raw);
  if ('error' in sealed) return sealed;
  const f = fields(sealed.body);
  const p = /^(\d{1,6})([CHN])$/.exec(f.get('P') ?? '');
  const items = (f.get('N') ?? '').split('+').map(s => /^(\d{1,6})([WFMB])$/.exec(s)).filter((m): m is RegExpExecArray => !!m)
    .map(m => ({ item: CODE_ITEM[m[2]], quantity: Number(m[1]) }));
  if (!f.get('T') || !p || !items.length) return { error: 'This RELAY message is not a relief request.' };
  return { tracking: f.get('T')!, items, people: Number(p[1]), priority: CODE_PRIORITY[p[2]], at: parseCoord(f.get('@')), place: f.get('L') ?? '' };
}
