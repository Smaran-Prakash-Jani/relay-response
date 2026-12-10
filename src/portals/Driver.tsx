// Driver view: decode a dispatch SMS offline, verify its checksum, follow the
// road list, and answer with a checksummed reply. A "road blocked" reply makes
// the console close that road and re-plan every affected vehicle.
import { ClipboardCopy, ClipboardPaste, Flag, MapPin, Navigation, RadioTower, Send, ShieldAlert, ShieldCheck, TriangleAlert, Truck, Zap } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ITEMS } from '../engine/types';
import { listen, post, readJobs, type JobInfo } from '../intake/bridge';
import { decodeJob, encodeJob, encodeReply, SMS_LIMIT, type ReplyCode } from '../sms/codec';
import { Shell } from './Shell';

const SAMPLE = encodeJob({
  delivery: 'DEL-07', vehicle: 'KA-53-RL-07', item: 'water', quantity: 700, to: 'Bellandur relief shelter', at: [77.6735, 12.9297],
  via: ['Outer Ring Road', 'Sarjapur Road', 'Bellandur Main Road'], etaMin: 24,
});

const REPLIES: Array<{ code: ReplyCode; label: string; icon: typeof Flag; tone: string }> = [
  { code: 'ACK', label: 'Got it, on my way', icon: ShieldCheck, tone: '' },
  { code: 'DLV', label: 'Delivered', icon: Flag, tone: 'primary' },
  { code: 'BLK', label: 'Road blocked', icon: TriangleAlert, tone: 'danger' },
  { code: 'HELP', label: 'Need help', icon: ShieldAlert, tone: 'warn' },
];

export default function Driver() {
  const [raw, setRaw] = useState('');
  const [jobs, setJobs] = useState<JobInfo[]>(() => readJobs());
  const [blockedRoad, setBlockedRoad] = useState('');
  const [reply, setReply] = useState<{ code: ReplyCode; sms: string; sent: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const off = listen(m => { if (m.kind === 'jobs') setJobs(readJobs()); });
    const id = window.setInterval(() => setJobs(readJobs()), 3000);
    return () => { off(); window.clearInterval(id); };
  }, []);

  const job = useMemo(() => (raw.trim() ? decodeJob(raw) : null), [raw]);
  const ok = job && !('error' in job) ? job : null;

  const load = (sms: string) => { setRaw(sms); setReply(null); setBlockedRoad(''); };
  const damage = () => {
    const i = raw.indexOf('|TO:') + 5;
    if (i < 5) return;
    const ch = raw[i] === 'X' ? 'Y' : 'X';
    load(raw.slice(0, i) + ch + raw.slice(i + 1));
  };
  const answer = (code: ReplyCode) => {
    if (!ok) return;
    const sms = encodeReply({ delivery: ok.delivery, code, road: code === 'BLK' ? (blockedRoad || ok.via[0] || 'current position') : undefined });
    setReply({ code, sms, sent: false });
  };
  const sendToConsole = () => {
    if (!reply) return;
    post({ kind: 'reply', sms: reply.sms, at: Date.now() });
    setReply({ ...reply, sent: true });
  };
  const paste = async () => { try { load(await navigator.clipboard.readText()); } catch { /* clipboard blocked: paste manually */ } };
  const geo = ok ? `geo:${ok.at[1]},${ok.at[0]}?q=${ok.at[1]},${ok.at[0]}` : '';
  const osm = ok ? `https://www.openstreetmap.org/?mlat=${ok.at[1]}&mlon=${ok.at[0]}#map=17/${ok.at[1]}/${ok.at[0]}` : '';

  return (
    <Shell active="driver" title="Driver SMS · RELAY">
      <div className="p-grid">
        <section className="p-col">
          <div className="p-hero">
            <span className="p-kicker"><RadioTower size={13} aria-hidden /> Works with no data connection</span>
            <h1>Driver job decoder</h1>
            <p>Every vehicle gets its job as one 160-character SMS with a CRC-16 checksum. Paste it here, or read it as plain text on any phone. A damaged message is refused, so nobody drives to the wrong place.</p>
          </div>

          <div className="p-card p-step">
            <h2><span className="p-num">1</span>Incoming SMS</h2>
            <label className="sr-only" htmlFor="sms">Dispatch SMS</label>
            <textarea id="sms" className="p-text mono" rows={4} value={raw} onChange={e => load(e.target.value)} placeholder="RLY1|J:DEL-07|V:KA-53-RL-07|Q:700W|TO:…#A1B2" />
            <div className="p-row p-wrap p-gap">
              <span className="p-count mono">{raw.trim().length}/{SMS_LIMIT}</span>
              <button type="button" className="btn" onClick={() => void paste()}><ClipboardPaste size={15} />Paste</button>
              <button type="button" className="btn" onClick={() => load(SAMPLE)}>Load sample</button>
              <button type="button" className="btn warn" onClick={damage} disabled={!ok} title="Flip one character to see the checksum catch it"><Zap size={15} />Simulate damage</button>
            </div>
            {job && 'error' in job && <p className="p-verdict bad" role="alert"><ShieldAlert size={16} aria-hidden />{job.error}</p>}
            {ok && <p className="p-verdict good"><ShieldCheck size={16} aria-hidden />Checksum verified. Message is intact.</p>}
          </div>

          {ok && (
            <div className="p-card p-job">
              <h2><span className="p-num">2</span>Your job</h2>
              <div className="p-cargo">
                <div><small>Load</small><b>{ok.quantity.toLocaleString('en-IN')} {ITEMS[ok.item].unit}</b><span>{ITEMS[ok.item].label}</span></div>
                <div><small>Deliver to</small><b>{ok.to}</b><span className="mono">{ok.at[1].toFixed(4)}, {ok.at[0].toFixed(4)}</span></div>
                <div><small>ETA</small><b>{ok.etaMin} min</b><span>{ok.vehicle} · {ok.delivery}</span></div>
              </div>
              <h3>Route the console checked as safe</h3>
              {ok.via.length ? (
                <ol className="p-via">
                  {ok.via.map(r => <li key={r}>{r === '+' ? 'then follow local roads' : r}</li>)}
                  <li className="dest"><MapPin size={14} aria-hidden /> {ok.to}</li>
                </ol>
              ) : <p className="p-muted">Short trip on local roads; follow the pin.</p>}
              <div className="p-row p-wrap p-gap">
                <a className="btn primary" href={geo}><Navigation size={15} />Open in maps app</a>
                <a className="btn" href={osm} target="_blank" rel="noreferrer"><MapPin size={15} />OpenStreetMap</a>
              </div>
              <p className="p-small">This route avoids every closure and flooded road known when it was sent. If you meet water or a barricade, do not drive through. Send “Road blocked”.</p>
            </div>
          )}

          {ok && (
            <div className="p-card p-step">
              <h2><span className="p-num">3</span>Reply to the console</h2>
              <div className="p-replies">
                {REPLIES.map(r => (
                  <button key={r.code} type="button" className={`btn ${r.tone} ${reply?.code === r.code ? 'on' : ''}`} onClick={() => answer(r.code)}><r.icon size={15} />{r.label}</button>
                ))}
              </div>
              {ok.via.length > 0 && (
                <label className="p-field">
                  <span>Blocked road (for “Road blocked”)</span>
                  <select value={blockedRoad} onChange={e => { setBlockedRoad(e.target.value); if (reply?.code === 'BLK') setReply(null); }}>
                    <option value="">{ok.via[0]} (first road)</option>
                    {ok.via.slice(1).filter(r => r !== '+').map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
              {reply && (
                <>
                  <pre className="p-sms mono">{reply.sms}</pre>
                  <div className="p-row p-wrap p-gap">
                    <button type="button" className="btn primary" onClick={sendToConsole} disabled={reply.sent}><Send size={15} />{reply.sent ? 'Sent to console' : 'Send to console (demo)'}</button>
                    <button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(reply.sms).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400); }); }}><ClipboardCopy size={15} />{copied ? 'Copied' : 'Copy SMS'}</button>
                    <a className="btn" href={`sms:?&body=${encodeURIComponent(reply.sms)}`}>Open messages</a>
                  </div>
                  {reply.sent && <p className="p-small">{reply.code === 'BLK' ? 'The console closes the road at your position and re-plans every vehicle that would use it.' : 'The console shows your reply next to this vehicle in the Fleet view.'}</p>}
                </>
              )}
            </div>
          )}
        </section>

        <aside className="p-col p-side">
          <div className="p-card">
            <h2><Truck size={16} aria-hidden /> Live jobs from the console</h2>
            {jobs.length === 0 ? (
              <p className="p-muted">No vehicle is moving yet. <a href="#overview" target="_blank" rel="noopener">Open the console</a>, press Start operation, and each dispatched vehicle's SMS appears here.</p>
            ) : (
              <ul className="p-jobs">
                {jobs.map(j => (
                  <li key={j.delivery}>
                    <button type="button" className={`p-jobbtn ${raw.trim() === j.sms ? 'on' : ''}`} onClick={() => load(j.sms)}>
                      <b className="mono">{j.vehicle}</b><span>{j.driver} → {j.shelter}</span><small className="mono">{j.sms.length} chars · {j.delivery}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="p-card">
            <h2>Message format</h2>
            <dl className="p-format mono">
              <dt>J</dt><dd>delivery id</dd><dt>V</dt><dd>vehicle</dd><dt>Q</dt><dd>quantity + item (W water, F food, M medical, B blankets)</dd>
              <dt>TO</dt><dd>destination</dd><dt>@</dt><dd>lat,lon (±11 m)</dd><dt>ETA</dt><dd>minutes</dd><dt>VIA</dt><dd>safe road sequence; extra roads dropped to fit 160 chars</dd><dt>#</dt><dd>CRC-16/CCITT checksum</dd>
            </dl>
          </div>
        </aside>
      </div>
    </Shell>
  );
}
