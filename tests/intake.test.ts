import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGraph } from '../src/engine/graph';
import { apply, committed, intakeRequestId, type Command } from '../src/engine/engine';
import { createScenario } from '../src/engine/scenario';
import type { CitizenIntake, OperationState } from '../src/engine/types';
import { detectPeople, understand } from '../src/intake/triage';
import { crc16, decodeIntake, decodeJob, decodeReply, encodeIntake, encodeJob, encodeReply, SMS_LIMIT } from '../src/sms/codec';

const buf = readFileSync(new URL('../public/data/graph.bin', import.meta.url));
const meta = JSON.parse(readFileSync(new URL('../public/data/graph-names.json', import.meta.url), 'utf8'));
const graph = parseGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), meta);
const ctx = { graph };
let n = 0;
type NoId<C> = C extends unknown ? Omit<C, 'id'> : never;
const run = (s: OperationState, c: NoId<Command>) => apply(s, { id: `i-${++n}`, ...c } as Command, ctx);

const citizen = (over: Partial<CitizenIntake> = {}): CitizenIntake => ({
  tracking: 'RLY-7KQ2-M4XD', place: 'Bellandur 2nd cross', coordinate: [77.668, 12.927],
  items: [{ item: 'water', quantity: 40 }, { item: 'medical', quantity: 3 }], people: 8, priority: 'critical', note: 'Insulin needed', ...over,
});

// ── SMS codec ────────────────────────────────────────────────────────────────

test('CRC-16/CCITT-FALSE matches the standard check value', () => {
  assert.equal(crc16('123456789'), '29B1');
});

test('dispatch job round-trips, fits one SMS, and drops roads rather than overflow', () => {
  const via = Array.from({ length: 12 }, (_, i) => `Very Long Arterial Road Number ${i}`);
  const sms = encodeJob({ delivery: 'DEL-12', vehicle: 'KA-53-RL-07', item: 'medical', quantity: 150, to: 'Kundalahalli hospital annex', at: [77.714, 12.96], via, etaMin: 31.6 });
  assert.ok(sms.length <= SMS_LIMIT, `${sms.length} chars`);
  assert.ok(/^[\x20-\x7E]+$/.test(sms), 'ASCII only');
  const job = decodeJob(sms);
  assert.ok(!('error' in job), JSON.stringify(job));
  assert.equal(job.delivery, 'DEL-12');
  assert.equal(job.item, 'medical');
  assert.equal(job.quantity, 150);
  assert.equal(job.etaMin, 32);
  assert.deepEqual(job.at, [77.714, 12.96]);
  assert.equal(job.via.at(-1), '+', 'truncated road list is marked');
});

test('a single damaged character is caught by the checksum', () => {
  const sms = encodeJob({ delivery: 'DEL-1', vehicle: 'V1', item: 'water', quantity: 700, to: 'Bellandur relief shelter', at: [77.6735, 12.9297], via: ['Outer Ring Road'], etaMin: 20 });
  const i = sms.indexOf('Q:7') + 2;
  const bad = `${sms.slice(0, i)}9${sms.slice(i + 1)}`;
  const out = decodeJob(bad);
  assert.ok('error' in out && /Checksum mismatch/.test(out.error));
  assert.ok('error' in decodeJob(sms.slice(0, -3)), 'truncated message rejected');
  assert.ok('error' in decodeJob('hello'), 'foreign text rejected');
});

test('non-ASCII destination names are made SMS-safe', () => {
  const sms = encodeJob({ delivery: 'D', vehicle: 'V', item: 'food', quantity: 5, to: 'Café|#Shelter; தண்ணீர்', at: [80.2, 13.0], via: [], etaMin: 5 });
  const job = decodeJob(sms);
  assert.ok(!('error' in job));
  assert.ok(!/[|#;]/.test(job.to));
});

test('driver replies and citizen SMS requests round-trip', () => {
  const r = decodeReply(encodeReply({ delivery: 'DEL-3', code: 'BLK', road: 'Sarjapur Road' }));
  assert.deepEqual(r, { delivery: 'DEL-3', code: 'BLK', road: 'Sarjapur Road' });
  const sms = encodeIntake({ tracking: 'RLY-7KQ2-M4XD', items: [{ item: 'water', quantity: 40 }, { item: 'food', quantity: 8 }], people: 8, priority: 'critical', at: [77.668, 12.927], place: 'Near the temple tank on Bellandur main road beside the old bus depot and the school' });
  assert.ok(sms.length <= SMS_LIMIT);
  const x = decodeIntake(sms);
  assert.ok(!('error' in x));
  assert.equal(x.tracking, 'RLY-7KQ2-M4XD');
  assert.deepEqual(x.items, [{ item: 'water', quantity: 40 }, { item: 'food', quantity: 8 }]);
  assert.equal(x.priority, 'critical');
});

// ── on-device triage ─────────────────────────────────────────────────────────

test('English: needs, people and life-risk are understood with reasons', () => {
  const u = understand('Water is chest deep. 6 people on the terrace including my grandmother who needs insulin. No drinking water since yesterday.');
  assert.deepEqual(u.items.sort(), ['medical', 'water']);
  assert.equal(u.people, 6);
  assert.equal(u.priority, 'critical');
  assert.ok(u.reasons.some(r => r.includes('insulin')));
});

test('Tanglish, Tamil and Hindi messages are understood', () => {
  const tg = understand('Engal veetla 12 peru maatikittom, thanni eruthu. saapadu illa');
  assert.ok(tg.items.includes('water') && tg.items.includes('food'));
  assert.equal(tg.people, 12);
  assert.equal(tg.priority, 'critical');
  const ta = understand('எங்கள் தெருவில் 20 பேர் இருக்கிறோம். குடிநீர் இல்லை, பாட்டிக்கு மருந்து வேண்டும்.');
  assert.ok(ta.items.includes('water') && ta.items.includes('medical'));
  assert.equal(ta.people, 20);
  assert.equal(ta.priority, 'high');
  const hi = understand('हम 8 लोग हैं, कल से खाना और पानी नहीं है।');
  assert.ok(hi.items.includes('food') && hi.items.includes('water'));
  assert.equal(hi.people, 8);
});

test('people detection ignores numbers inside words and caps absurd values', () => {
  assert.equal(detectPeople('someone people here'), null);
  assert.equal(detectPeople('family of five'), 5);
  assert.equal(detectPeople('999999 people'), null);
  assert.equal(detectPeople('our family is stuck'), 4);
});

// ── engine intake ────────────────────────────────────────────────────────────

test('a valid citizen request becomes one triaged, dispatched need per item', () => {
  let s = run(createScenario(), { type: 'intake', intake: citizen() });
  const ids = ['water', 'medical'].map(i => intakeRequestId('RLY-7KQ2-M4XD', i as 'water'));
  assert.deepEqual(s.requests.filter(r => ids.includes(r.id)).map(r => r.item), ['water', 'medical']);
  assert.match(s.cycleRequested ?? '', /Citizen request/);
  s = run(s, { type: 'coordinate', trigger: 'test' });
  for (const id of ids) {
    const r = s.requests.find(x => x.id === id)!;
    const c = committed(s, id);
    assert.ok(c.inTransit + c.reserved + r.unmet > 0, `${id} was planned or reported unmet`);
  }
});

test('the same tracking code is never registered twice', () => {
  let s = run(createScenario(), { type: 'intake', intake: citizen() });
  const count = s.requests.length;
  s = run(s, { type: 'intake', intake: citizen({ items: [{ item: 'food', quantity: 999 }] }) });
  assert.equal(s.requests.length, count);
  const again = apply(s, { type: 'intake', id: 'intake:fixed', intake: citizen() }, ctx);
  assert.equal(apply(again, { type: 'intake', id: 'intake:fixed', intake: citizen() }, ctx), again);
});

test('untrusted intake is refused with a reason the citizen can read', () => {
  const cases: Array<[Partial<CitizenIntake>, RegExp]> = [
    [{ coordinate: [80.27, 13.08] }, /outside the current operation area/],
    [{ items: [{ item: 'water', quantity: 1.5 }] }, /whole number/],
    [{ items: [{ item: 'water', quantity: 999_999 }] }, /whole number/],
    [{ items: [] }, /no supplies/],
    [{ people: 0 }, /people/],
    [{ priority: 'urgent' as 'critical' }, /priority/],
    [{ coordinate: [Number.NaN, 12.9] }, /location/],
  ];
  for (const [over, reason] of cases) {
    const s = run(createScenario(), { type: 'intake', intake: citizen(over) });
    assert.ok(!s.requests.some(r => r.id.startsWith('RLY-')), JSON.stringify(over));
    assert.match(s.intakeRejected['RLY-7KQ2-M4XD'], reason);
  }
  const bad = run(createScenario(), { type: 'intake', intake: citizen({ tracking: 'RLY-0000-OOOO' }) });
  assert.ok(!bad.requests.some(r => r.id.startsWith('RLY-')));
  assert.deepEqual(bad.intakeRejected, {});
});

test('citizen notes are trimmed and cannot flood the log', () => {
  const s = run(createScenario(), { type: 'intake', intake: citizen({ note: 'x'.repeat(5000), place: 'p'.repeat(500) }) });
  const r = s.requests.find(x => x.id.startsWith('RLY-'))!;
  assert.ok(r.note.length <= 280);
  assert.ok(r.area.length <= 60);
});
