// Public relief request and tracking. No account, no personal data beyond what
// the person types; the message is understood on the device and every inference
// is shown so the person can correct it before sending.
import {
  ArrowRight, Check, CircleAlert, ClipboardCopy, Crosshair, Droplets, HeartPulse, LoaderCircle, MapPin, Mic, MicOff,
  PackageCheck, Send, Shirt, Sparkles, Truck, Users, UtensilsCrossed,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BENGALURU, DEPOTS, REQUESTS } from '../engine/scenario';
import { ITEMS, ITEM_KEYS, type Coordinate, type Item, type Priority } from '../engine/types';
import { findEntry, listen, newTrackingCode, readStatus, readTheatre, submitIntake, type ItemStatus, type OutboxEntry, type TheatreInfo, type TrackingStatus } from '../intake/bridge';
import { EXAMPLES, LANGS, suggestQuantity, understand, type Lang } from '../intake/triage';
import { encodeIntake, SMS_LIMIT } from '../sms/codec';
import { PinMap } from './PinMap';
import { Shell } from './Shell';

const ITEM_ICON: Record<Item, typeof Droplets> = { water: Droplets, food: UtensilsCrossed, medical: HeartPulse, blankets: Shirt };
const PRIORITY_TEXT: Record<Priority, string> = { critical: 'Life at risk', high: 'Urgent', normal: 'Needs supplies' };
const MAX_TEXT = 2000;

const FALLBACK: TheatreInfo = {
  id: BENGALURU.id, name: BENGALURU.name, region: BENGALURU.region, bounds: BENGALURU.bounds, updatedAt: 0,
  places: [...REQUESTS, ...DEPOTS].filter((p, i, a) => a.findIndex(q => q.area === p.area) === i).slice(0, 10).map(p => ({ name: p.area, coordinate: p.coordinate })),
};

const inside = (t: TheatreInfo, c: Coordinate | null) => !!c && c[0] >= t.bounds[0][0] && c[0] <= t.bounds[1][0] && c[1] >= t.bounds[0][1] && c[1] <= t.bounds[1][1];

function useTheatre() {
  const [t, setT] = useState<TheatreInfo>(() => readTheatre() ?? FALLBACK);
  useEffect(() => listen(m => { if (m.kind === 'theatre') setT(readTheatre() ?? FALLBACK); }), []);
  return t;
}

export default function Citizen({ hash }: { hash: string }) {
  const track = /^#\/track\/(RLY-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(hash)?.[1];
  return (
    <Shell active="citizen" title={track ? `Tracking ${track} · RELAY` : 'Request flood relief · RELAY'}>
      {track ? <Track code={track} /> : <RequestForm />}
    </Shell>
  );
}

// ── request form ─────────────────────────────────────────────────────────────

interface SpeechResultEvent { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }
interface Recognizer extends EventTarget { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void }
type RecognizerCtor = new () => Recognizer;
const speechCtor = (): RecognizerCtor | undefined => (window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: RecognizerCtor }).webkitSpeechRecognition;

function RequestForm() {
  const theatre = useTheatre();
  const [lang, setLang] = useState<Lang>('en');
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Item[] | null>(null);
  const [qty, setQty] = useState<Partial<Record<Item, number>>>({});
  const [peopleIn, setPeopleIn] = useState<number | null>(null);
  const [prio, setPrio] = useState<Priority | null>(null);
  const [place, setPlace] = useState('');
  const [pin, setPin] = useState<{ c: Coordinate; source: string } | null>(null);
  const [gps, setGps] = useState<'idle' | 'busy' | string>('idle');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [tried, setTried] = useState(false);
  const rec = useRef<Recognizer | null>(null);

  const u = useMemo(() => understand(text), [text]);
  const items = picked ?? u.items;
  const people = peopleIn ?? u.people ?? 1;
  const priority = prio ?? u.priority;
  const amount = (i: Item) => qty[i] ?? suggestQuantity(i, people);
  const pinInside = inside(theatre, pin?.c ?? null);
  const canVoice = !!speechCtor();

  const problems = [
    !items.length && 'Choose at least one thing you need.',
    !pin && 'Set your location: pick an area, use GPS or tap the map.',
    pin && !pinInside && `Your pin is outside the area RELAY is serving (${theatre.name}). Move it inside the dashed line.`,
  ].filter(Boolean) as string[];

  const toggleItem = (i: Item) => setPicked(items.includes(i) ? items.filter(x => x !== i) : [...items, i]);

  const voice = () => {
    const Ctor = speechCtor();
    if (!Ctor) return;
    if (listening) { rec.current?.stop(); return; }
    const r = new Ctor();
    r.lang = LANGS.find(l => l.id === lang)!.speech;
    r.interimResults = false;
    r.continuous = false;
    const before = text;
    r.addEventListener('result', ev => {
      const e = ev as unknown as SpeechResultEvent;
      let said = '';
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      setText(`${before}${before && !before.endsWith(' ') ? ' ' : ''}${said}`.slice(0, MAX_TEXT));
    });
    r.addEventListener('error', ev => {
      const code = (ev as unknown as { error: string }).error;
      setVoiceError(code === 'not-allowed' ? 'Microphone permission was refused.' : `Voice input stopped (${code}).`);
    });
    r.addEventListener('end', () => setListening(false));
    setVoiceError('');
    rec.current = r;
    setListening(true);
    r.start();
  };

  const locate = () => {
    if (!navigator.geolocation) { setGps('This device cannot share its location.'); return; }
    setGps('busy');
    navigator.geolocation.getCurrentPosition(
      p => { setGps('idle'); setPin({ c: [+p.coords.longitude.toFixed(5), +p.coords.latitude.toFixed(5)], source: `GPS ±${Math.round(p.coords.accuracy)} m` }); },
      e => setGps(e.code === 1 ? 'Location permission was refused. Pick an area or tap the map instead.' : 'Could not get a GPS fix. Pick an area or tap the map instead.'),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 },
    );
  };

  const submit = () => {
    setTried(true);
    if (problems.length || !pin) return;
    const tracking = newTrackingCode();
    const entry: OutboxEntry = {
      tracking, createdAt: Date.now(), lang, theatreId: theatre.id,
      place: place.trim() || pin.source, coordinate: pin.c,
      items: items.map(i => ({ item: i, quantity: Math.max(1, Math.min(5000, Math.round(amount(i)))) })),
      people: Math.max(1, Math.min(50_000, Math.round(people))), priority, note: text.trim().slice(0, 280),
    };
    submitIntake(entry);
    location.hash = `/track/${tracking}`;
  };

  return (
    <div className="p-grid">
      <section className="p-col">
        <div className="p-hero">
          <span className="p-kicker"><span className="live-dot" />{theatre.name} · {theatre.region}</span>
          <h1>Request flood relief</h1>
          <p>Tell us what happened in your own words, in any of five languages. RELAY reads it on your phone, shows you what it understood, and sends it straight to the relief swarm. No account, no phone number.</p>
        </div>

        <Step n={1} title="What happened?">
          <div className="p-row p-wrap">
            <div className="seg" role="group" aria-label="Language">
              {LANGS.map(l => <button key={l.id} type="button" aria-pressed={lang === l.id} onClick={() => setLang(l.id)}>{l.label}</button>)}
            </div>
            {canVoice && (
              <button type="button" className={`btn ${listening ? 'pilot-on' : ''}`} onClick={voice} aria-pressed={listening}>
                {listening ? <MicOff size={15} /> : <Mic size={15} />}{listening ? 'Stop' : 'Speak'}
              </button>
            )}
          </div>
          <label className="sr-only" htmlFor="what">Describe your situation</label>
          <textarea id="what" className="p-text" rows={5} maxLength={MAX_TEXT} value={text} onChange={e => setText(e.target.value)}
            placeholder="e.g. Water is waist deep. 6 of us on the first floor, my father needs insulin, no drinking water since morning." />
          <div className="p-row p-between">
            <div className="p-examples">
              <span>Try:</span>
              {EXAMPLES.map(x => <button key={x.label} type="button" className="p-chip ghost" onClick={() => { setLang(x.lang); setText(x.text); setPicked(null); setQty({}); setPeopleIn(null); setPrio(null); }}>{x.label}</button>)}
            </div>
            <span className="p-count mono">{text.length}/{MAX_TEXT}</span>
          </div>
          {voiceError && <p className="p-err">{voiceError}</p>}
        </Step>

        <Step n={2} title="What do you need?">
          <div className="p-items">
            {ITEM_KEYS.map(i => {
              const Icon = ITEM_ICON[i];
              const on = items.includes(i);
              return (
                <div key={i} className={`p-item ${on ? 'on' : ''}`}>
                  <button type="button" className="p-item-btn" aria-pressed={on} onClick={() => toggleItem(i)}>
                    <Icon size={20} aria-hidden /><span>{ITEMS[i].label}</span>{on && <Check size={15} className="p-tick" aria-hidden />}
                  </button>
                  {on && (
                    <label className="p-qty">
                      <input type="number" min={1} max={5000} inputMode="numeric" value={amount(i)} onChange={e => setQty({ ...qty, [i]: Math.max(1, Math.min(5000, Number(e.target.value) || 1)) })} />
                      <span>{ITEMS[i].unit}</span>
                    </label>
                  )}
                  {!picked && u.itemHits[i].length > 0 && <small className="p-why">heard “{u.itemHits[i][0]}”</small>}
                </div>
              );
            })}
          </div>
          <div className="p-row p-wrap p-gap">
            <label className="p-field">
              <span><Users size={14} aria-hidden /> People with you</span>
              <input type="number" min={1} max={50000} inputMode="numeric" value={people} onChange={e => setPeopleIn(Math.max(1, Math.min(50000, Number(e.target.value) || 1)))} />
            </label>
            <div className="p-field">
              <span><CircleAlert size={14} aria-hidden /> How urgent</span>
              <div className="seg" role="group" aria-label="Urgency">
                {(['critical', 'high', 'normal'] as Priority[]).map(p => <button key={p} type="button" aria-pressed={priority === p} className={`prio-${p}`} onClick={() => setPrio(p)}>{PRIORITY_TEXT[p]}</button>)}
              </div>
            </div>
          </div>
        </Step>

        <Step n={3} title="Where are you?">
          <div className="p-chips">
            {theatre.places.map(p => (
              <button key={p.name} type="button" className={`p-chip ${pin?.source === p.name ? 'on' : ''}`} onClick={() => { setPin({ c: p.coordinate, source: p.name }); if (!place) setPlace(p.name); }}>
                <MapPin size={13} aria-hidden />{p.name}
              </button>
            ))}
          </div>
          <div className="p-row p-wrap p-gap">
            <label className="p-field grow">
              <span>Landmark, street or building</span>
              <input value={place} maxLength={60} onChange={e => setPlace(e.target.value)} placeholder="Near the temple tank, 3rd cross" />
            </label>
            <button type="button" className="btn" onClick={locate} disabled={gps === 'busy'}>
              {gps === 'busy' ? <LoaderCircle size={15} className="spin" /> : <Crosshair size={15} />}Use my GPS
            </button>
          </div>
          {gps !== 'idle' && gps !== 'busy' && <p className="p-err">{gps}</p>}
          <PinMap bounds={theatre.bounds} pin={pin?.c ?? null} places={theatre.places} onPick={c => setPin({ c, source: 'Pinned on map' })} />
          <p className={`p-pinline ${pin && !pinInside ? 'bad' : ''}`}>
            {pin ? <><MapPin size={13} aria-hidden /> {pin.source} · <span className="mono">{pin.c[1].toFixed(4)}, {pin.c[0].toFixed(4)}</span> · {pinInside ? 'inside the relief area' : 'outside the relief area'}</> : 'No location yet.'}
          </p>
        </Step>
      </section>

      <aside className="p-col p-side">
        <div className="p-card p-understood" aria-live="polite">
          <h2><Sparkles size={16} aria-hidden /> What RELAY understood</h2>
          {!text.trim() ? <p className="p-muted">Start typing or speaking. Your words are read on this device; nothing is sent until you press Send.</p> : (
            <ul className="p-facts">
              <li><span>Needs</span><b>{u.items.length ? u.items.map(i => ITEMS[i].label).join(', ') : 'not clear yet, choose below'}</b></li>
              <li><span>People</span><b>{u.people ?? 'not mentioned, assuming 1'}</b></li>
              <li><span>Urgency</span><b className={`prio-text-${u.priority}`}>{PRIORITY_TEXT[u.priority]}</b></li>
              {u.reasons.length > 0 && <li className="p-reasons"><span>Because</span><b>{u.reasons.join('; ')}</b></li>}
            </ul>
          )}
          <p className="p-small">You can change any of this. A coordinator sees your words, and code checks every quantity and road before a vehicle moves.</p>
        </div>

        <div className="p-card p-summary">
          <h2><PackageCheck size={16} aria-hidden /> Your request</h2>
          <ul className="p-facts">
            <li><span>Supplies</span><b>{items.length ? items.map(i => `${amount(i).toLocaleString('en-IN')} ${ITEMS[i].unit} ${ITEMS[i].label.toLowerCase()}`).join(' · ') : '—'}</b></li>
            <li><span>For</span><b>{people.toLocaleString('en-IN')} {people === 1 ? 'person' : 'people'}</b></li>
            <li><span>Priority</span><b className={`prio-text-${priority}`}>{PRIORITY_TEXT[priority]}</b></li>
            <li><span>Where</span><b>{pin ? (place.trim() || pin.source) : '—'}</b></li>
          </ul>
          {tried && problems.length > 0 && <ul className="p-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
          <button type="button" className="btn primary p-send" onClick={submit}><Send size={16} />Send relief request</button>
          <p className="p-small">You get a private tracking code. Keep this tab or the link to follow your delivery.</p>
        </div>

        <div className="p-card">
          <h2>What happens next</h2>
          <ol className="p-next">
            <li><b>Checked by the Demand agent.</b> Location inside the relief area, a drivable road within 1.5 km, quantities within limits.</li>
            <li><b>Ranked with everyone else.</b> Life-at-risk requests always go first; the AI may reorder within a level, never across.</li>
            <li><b>Routed around floods.</b> A vehicle is sent only on a road that avoids closures and flooded segments.</li>
            <li><b>Tracked live.</b> Your page shows the vehicle and its ETA, or exactly what could not be sent and why.</li>
          </ol>
        </div>
      </aside>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="p-card p-step" aria-labelledby={`step-${n}`}>
      <h2 id={`step-${n}`}><span className="p-num">{n}</span>{title}</h2>
      {children}
    </section>
  );
}

// ── tracking ─────────────────────────────────────────────────────────────────

function Track({ code }: { code: string }) {
  const [entry, setEntry] = useState(() => findEntry(code));
  const [status, setStatus] = useState<TrackingStatus | null>(() => readStatus(code));
  const [copied, setCopied] = useState('');
  useEffect(() => {
    const refresh = () => { setEntry(findEntry(code)); setStatus(readStatus(code)); };
    const off = listen(m => { if (m.kind === 'status') refresh(); });
    const id = window.setInterval(refresh, 2000);
    return () => { off(); window.clearInterval(id); };
  }, [code]);

  const copy = (what: string, value: string) => { void navigator.clipboard?.writeText(value).then(() => { setCopied(what); window.setTimeout(() => setCopied(''), 1500); }); };
  const link = `${location.origin}${location.pathname}#/track/${code}`;
  const sms = entry ? encodeIntake({ tracking: code, items: entry.items, people: entry.people, priority: entry.priority, at: entry.coordinate, place: entry.place }) : '';

  if (!entry && !status) {
    return (
      <div className="p-narrow">
        <div className="p-card">
          <h1 className="p-h1">Tracking code <span className="mono">{code}</span></h1>
          <p className="p-muted">No request with this code is stored on this device yet. In this demo, requests and their status live in this browser. Open the link on the device the request was sent from, or <a href="#/request">send a new request</a>.</p>
        </div>
      </div>
    );
  }

  const items: ItemStatus[] = status?.items ?? entry!.items.map(i => ({ ...i, delivered: 0, status: 'open' as const }));
  const reviewed = !!status && !status.rejected && !!status.priority;
  const assigned = items.some(i => i.status !== 'open' && i.status !== 'unmet');
  const moving = items.some(i => i.status === 'en_route');
  const done = items.every(i => i.status === 'fulfilled');
  const steps = [
    { label: 'Received', sub: 'Saved with your private code', ok: true },
    { label: 'Checked & ranked', sub: status?.rejected ? 'Could not be accepted' : reviewed ? `${PRIORITY_TEXT[status!.priority!]} · in the ${status!.theatre} queue` : status?.started === false ? 'Waiting for the relief console' : 'Waiting for the Demand agent', ok: reviewed, bad: !!status?.rejected },
    { label: 'Assigned', sub: assigned ? 'Supplies reserved at a depot' : 'Waiting for stock and a vehicle', ok: assigned || done },
    { label: 'On the way', sub: moving ? `ETA ${Math.min(...items.filter(i => i.etaMin !== undefined).map(i => i.etaMin!))} min (simulated)` : 'Not yet dispatched', ok: moving || done },
    { label: 'Delivered', sub: done ? 'Everything you asked for has arrived' : `${items.filter(i => i.status === 'fulfilled').length} of ${items.length} items delivered`, ok: done },
  ];
  const current = steps.findIndex(s => !s.ok);

  return (
    <div className="p-grid">
      <section className="p-col">
        <div className="p-hero">
          <span className="p-kicker"><span className="live-dot" />Live status · updates on its own</span>
          <h1>Request <span className="mono accent">{code}</span></h1>
          <p>{entry ? `${entry.place} · ${entry.people} ${entry.people === 1 ? 'person' : 'people'}` : status?.theatre}</p>
        </div>

        {status?.rejected && (
          <div className="p-card p-reject" role="alert">
            <h2><CircleAlert size={16} aria-hidden /> We could not accept this request</h2>
            <p>Reason: {status.rejected}.</p>
            <p>If anyone is in danger, call <a href="tel:112">112</a> now. Otherwise <a href="#/request">send a new request</a> with a location inside the relief area.</p>
          </div>
        )}

        <ol className="p-steps">
          {steps.map((s, i) => (
            <li key={s.label} className={s.bad ? 'bad' : s.ok ? 'ok' : i === current ? 'now' : ''}>
              <span className="p-dot">{s.ok ? <Check size={14} /> : s.bad ? <CircleAlert size={14} /> : i + 1}</span>
              <div><b>{s.label}</b><small>{s.sub}</small></div>
            </li>
          ))}
        </ol>

        <div className="p-card">
          <h2><Truck size={16} aria-hidden /> Your supplies</h2>
          <ul className="p-track-items">
            {items.map(it => {
              const Icon = ITEM_ICON[it.item];
              const pct = Math.min(100, Math.round((it.delivered / it.quantity) * 100));
              return (
                <li key={it.item}>
                  <Icon size={18} aria-hidden />
                  <div className="grow">
                    <div className="p-row p-between"><b>{it.quantity.toLocaleString('en-IN')} {ITEMS[it.item].unit} {ITEMS[it.item].label.toLowerCase()}</b><span className={`pill ${it.status}`}>{it.status.replace('_', ' ')}</span></div>
                    <div className="bar"><span className="delivered" style={{ width: `${pct}%` }} /></div>
                    <small className="p-muted">
                      {it.delivered.toLocaleString('en-IN')} delivered
                      {it.vehicle ? ` · vehicle ${it.vehicle}, about ${it.etaMin} min away` : ''}
                      {it.reason ? ` · not yet available: ${it.reason}` : ''}
                    </small>
                  </div>
                </li>
              );
            })}
          </ul>
          {status && <p className="p-small">Updated {new Date(status.updatedAt).toLocaleTimeString('en-IN')} · operation clock {status.clockMin} min{status.started ? '' : ' · the coordinator has not started the operation yet'}</p>}
          {!status && <p className="p-small">The relief console is not open on this device. <a href="#overview" target="_blank" rel="noopener">Open the console</a> and press Start operation to see your request dispatched.</p>}
        </div>
      </section>

      <aside className="p-col p-side">
        <div className="p-card">
          <h2>Keep this code</h2>
          <p className="p-code mono">{code}</p>
          <div className="p-row p-wrap p-gap">
            <button type="button" className="btn" onClick={() => copy('link', link)}><ClipboardCopy size={15} />{copied === 'link' ? 'Link copied' : 'Copy tracking link'}</button>
            <a className="btn" href="#/request"><ArrowRight size={15} />New request</a>
          </div>
          <p className="p-small">The code avoids look-alike characters (no 0/O or 1/I/L), so it can be read out over a phone call.</p>
        </div>
        {sms && (
          <div className="p-card">
            <h2>No data? Send it by SMS</h2>
            <p className="p-muted">The same request fits one text message, with a checksum so a garbled message is rejected rather than misread.</p>
            <pre className="p-sms mono">{sms}</pre>
            <div className="p-row p-wrap p-gap">
              <span className="p-count mono">{sms.length}/{SMS_LIMIT}</span>
              <button type="button" className="btn" onClick={() => copy('sms', sms)}><ClipboardCopy size={15} />{copied === 'sms' ? 'Copied' : 'Copy SMS'}</button>
              <a className="btn" href={`sms:?&body=${encodeURIComponent(sms)}`}><Send size={15} />Open messages</a>
            </div>
            <p className="p-small">In a deployment this goes to the control room's SMS number.</p>
          </div>
        )}
      </aside>
    </div>
  );
}
