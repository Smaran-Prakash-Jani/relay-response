import {
  Activity, ArrowRight, BrainCircuit, CircleCheck, CircleX, CloudRain, Network, Package, Route as RouteIcon,
  ShieldCheck, Sparkles, Truck, Users, Warehouse, Copy, MessageSquareText,
} from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useMemo, useState } from 'react';
import { autonomyLedger, available, committed, metrics, priorityScore, requestStatus, reservedAt } from '../engine/engine';
import { ITEMS, ITEM_KEYS, type ActivityEvent, type AgentName, type Check, type OperationState } from '../engine/types';
import { AnimatedItem, CountUp, SpotlightCard } from '../ui/bits';

export const clock = (m: number) => `T+${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const qty = (item: keyof typeof ITEMS, q: number) => `${Math.round(q).toLocaleString('en-IN')} ${ITEMS[item].unit}`;

export const AGENT_ICON: Record<AgentName, typeof CloudRain> = {
  Weather: CloudRain, Demand: Users, Supply: Package, Routing: RouteIcon, Dispatch: Truck, Coordinator: Network,
};
const AGENT_ROLE: Record<AgentName, string> = {
  Weather: 'Rain feed → flood zones',
  Demand: 'Triage shelter needs',
  Supply: 'Stock & reservations',
  Routing: 'Safe road routes',
  Dispatch: 'Vehicles & drops',
  Coordinator: 'Plans, checks, AI',
};

export function AutonomyLedger({ s }: { s: OperationState }) {
  const l = autonomyLedger(s);
  const items = [
    { value: l.cycles, label: 'coordination cycles' },
    { value: l.decisions, label: 'agent decisions' },
    { value: l.dispatches, label: 'dispatches, all chosen by agents' },
    { value: l.checksPassed, label: 'safety checks passed' },
    { value: l.checksCaught, label: 'caught and corrected', tone: l.checksCaught ? 'warn' : '' },
    { value: l.rejectedPaths, label: 'unsafe paths rejected' },
    { value: l.aiRankings, label: `AI rankings${l.aiCorrections ? ` · ${l.aiCorrections} corrected by code` : ''}` },
  ];
  return (
    <section className="ledger" aria-label="Autonomy ledger: counts from the audit log">
      <span className="ledger-title"><ShieldCheck size={14} />Autonomy ledger</span>
      <ul>
        {items.map(i => (
          <li key={i.label} className={i.tone}><b className="mono"><CountUp value={i.value} /></b><span>{i.label}</span></li>
        ))}
      </ul>
    </section>
  );
}

export function Kpis({ s }: { s: OperationState }) {
  const m = metrics(s);
  const tiles = [
    { label: 'Open requests', value: m.openRequests, sub: `${m.fulfilled} fulfilled of ${s.requests.length}`, tone: m.openRequests ? '' : 'good' },
    { label: 'People served', value: m.peopleServed, sub: `of ${m.peopleTotal.toLocaleString('en-IN')} in shelters`, tone: 'good' },
    { label: 'Cargo in transit', value: m.inTransitKg, suffix: ' kg', sub: `${s.reservations.length} reservations queued`, tone: '' },
    { label: 'Vehicles active', value: m.activeVehicles, sub: `of ${m.fleet} in fleet`, tone: '' },
    { label: 'Average ETA', value: m.avgEta, suffix: ' min', sub: `${s.revisions.length} route revisions`, tone: '' },
    { label: 'Unmet demand', value: m.unmetUnits, sub: m.unmetRequests ? `${m.unmetRequests} shelter${m.unmetRequests > 1 ? 's' : ''} short` : m.held ? `${m.held} vehicle held` : 'all demand planned', tone: m.unmetUnits || m.held ? 'alert' : '' },
  ];
  return (
    <div className="kpis" role="list" aria-label="Operational totals">
      {tiles.map(t => (
        <SpotlightCard key={t.label} as="div" className={`kpi ${t.tone}`}>
          <div role="listitem">
            <div className="k-label">{t.label}</div>
            <div className="k-value"><CountUp value={t.value} suffix={t.suffix} /></div>
            <div className="k-sub">{t.sub}</div>
          </div>
        </SpotlightCard>
      ))}
    </div>
  );
}

export function AgentStrip({ s, thinking }: { s: OperationState; thinking: boolean }) {
  const agents = Object.keys(AGENT_ICON) as AgentName[];
  return (
    <div className="agents" aria-label="Specialist agents">
      {agents.map(a => {
        const Icon = AGENT_ICON[a];
        const last = [...s.events].reverse().find(e => e.agent === a);
        const busy = (a === 'Coordinator' && thinking) || (!!last && last.cycle === s.cycle && s.clock - last.t < 3 && s.cycle > 0);
        return (
          <SpotlightCard key={a} as="div" className={`agent ${busy ? 'busy' : ''}`}>
            <span className="agent-icon"><Icon size={17} /></span>
            <span className="agent-name">{a}</span>
            <span className="agent-last" title={last?.title}>{a === 'Coordinator' && thinking ? 'Consulting language model…' : last?.title ?? AGENT_ROLE[a]}</span>
          </SpotlightCard>
        );
      })}
    </div>
  );
}

function Checks({ checks }: { checks?: Check[] }) {
  if (!checks?.length) return null;
  return (
    <div className="checks">
      {checks.map(c => (
        <span key={c.label} className={`check ${c.pass ? 'pass' : 'fail'}`} title={c.detail}>
          {c.pass ? <CircleCheck size={12} /> : <CircleX size={12} />}{c.label}{c.detail && !c.pass ? ` · ${c.detail}` : ''}
        </span>
      ))}
    </div>
  );
}

function EventRow({ e, index, showChecks }: { e: ActivityEvent; index: number; showChecks: boolean }) {
  return (
    <AnimatedItem className={`ev ${e.severity}`} index={index}>
      <div className="ev-top">
        <span className="ev-agent">{e.agent}</span>
        <span className={`ev-kind ${e.kind === 'ai' ? 'ai' : ''}`}>{e.kind === 'ai' ? 'AI' : e.kind}</span>
        <span className="ev-time">{clock(e.t)}</span>
      </div>
      <div className="ev-title">{e.title}</div>
      <div className="ev-detail">{e.detail}</div>
      {showChecks && <Checks checks={e.checks} />}
    </AnimatedItem>
  );
}

export function Timeline({ s, limit = 60, height }: { s: OperationState; limit?: number; height?: number }) {
  const events = s.events.slice(-limit).reverse();
  return (
    <SpotlightCard className="span-4" label="Coordination activity">
      <div className="card-head">
        <h2 className="card-title"><Activity size={16} />Agent activity</h2>
        <span className="card-meta mono">cycle {s.cycle}</span>
      </div>
      <ul className="list timeline" style={height ? { height } : undefined} aria-live="polite" aria-relevant="additions">
        <AnimatePresence initial={false}>
          {events.map((e, i) => <EventRow key={e.id} e={e} index={i} showChecks={false} />)}
        </AnimatePresence>
      </ul>
    </SpotlightCard>
  );
}

export function PriorityRequests({ s, limit = 6 }: { s: OperationState; limit?: number }) {
  const sorted = [...s.requests].filter(r => r.delivered < r.quantity).sort((a, b) => priorityScore(s, b) - priorityScore(s, a)).slice(0, limit);
  return (
    <SpotlightCard className="span-4" label="Priority shelter requests">
      <div className="card-head">
        <h2 className="card-title"><Users size={16} />Priority shelters</h2>
        <span className="card-meta">{s.requests.filter(r => r.delivered < r.quantity).length} open</span>
      </div>
      <div className="card-body">
        {sorted.length === 0 && <div className="empty">Every shelter request is fulfilled.</div>}
        <ul className="list">
          {sorted.map(r => {
            const c = committed(s, r.id);
            const st = requestStatus(s, r);
            const pct = (n: number) => `${(n / r.quantity) * 100}%`;
            return (
              <li key={r.id} className="req">
                <div>
                  <div className="req-name">{r.shelter}</div>
                  <div className="req-sub"><span className="mono">{r.id}</span> · {qty(r.item, r.quantity)} {ITEMS[r.item].label.toLowerCase()} · {r.people} people</div>
                  {r.unmet > 0 && <div className="req-sub" style={{ color: 'var(--coral)' }}>Short {qty(r.item, r.unmet)}: {r.unmetReason}</div>}
                </div>
                <div style={{ display: 'grid', justifyItems: 'end', gap: 4 }}>
                  <span className={`pill ${r.priority}`}>{r.priority}</span>
                  <span className={`pill ${st}`}>{st.replace('_', ' ')}</span>
                </div>
                <div className="bar" aria-label={`${r.delivered} delivered, ${c.inTransit} in transit, ${c.reserved} reserved of ${r.quantity}`}>
                  <span className="delivered" style={{ width: pct(r.delivered) }} />
                  <span className="transit" style={{ width: pct(c.inTransit) }} />
                  <span className="reserved" style={{ width: pct(c.reserved) }} />
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </SpotlightCard>
  );
}

export function RevisionCard({ s }: { s: OperationState }) {
  const rv = s.revisions[s.revisions.length - 1];
  return (
    <SpotlightCard className="span-4" label="Route revision">
      <div className="card-head">
        <h2 className="card-title"><RouteIcon size={16} />Route revision</h2>
        <span className="card-meta">{s.revisions.length ? `${s.revisions.length} total` : 'none yet'}</span>
      </div>
      <div className="card-body">
        {!rv && <div className="empty">When a closure or flood blocks an active route, the Routing agent's evidence appears here.</div>}
        {rv && (
          <>
            <div className="rev-route"><span className="mono">{rv.vehicleId}</span> <ArrowRight size={13} style={{ verticalAlign: -2 }} /> {rv.shelter}</div>
            <div className="rev-trigger">{rv.trigger} · {clock(rv.t)}</div>
            <div className="eta-compare">
              <div className="before"><div className="lbl">Before</div><div className="num">{Math.round(rv.beforeMinutes)}<small style={{ fontSize: 16 }}> min</small></div><div className="lbl">{rv.beforeKm.toFixed(1)} km left</div></div>
              <ArrowRight size={18} color="var(--dim)" />
              <div className="after">
                <div className="lbl">{rv.outcome === 'held' ? 'Outcome' : 'After'}</div>
                {rv.afterMinutes !== null
                  ? <><div className="num">{Math.round(rv.afterMinutes)}<small style={{ fontSize: 16 }}> min</small></div><div className="lbl">{rv.afterKm!.toFixed(1)} km detour</div></>
                  : <div className="num" style={{ color: 'var(--coral)', fontSize: 28 }}>HELD</div>}
              </div>
            </div>
            {rv.rejected.length > 0 && (
              <div className="rejected">
                {rv.rejected.map(x => <div key={x.label}><CircleX size={13} color="var(--coral)" style={{ flex: 'none', marginTop: 2 }} /><span><b>{x.label}</b>{x.minutes !== null ? ` (${x.minutes} min)` : ''} rejected: {x.reason}</span></div>)}
              </div>
            )}
            <Checks checks={rv.checks} />
          </>
        )}
      </div>
    </SpotlightCard>
  );
}

export function BriefCard({ text, source, busy, onRefresh, aiAvailable }: { text: string; source: string; busy: boolean; onRefresh: () => void; aiAvailable: boolean }) {
  return (
    <SpotlightCard className="span-4" label="Coordinator brief">
      <div className="card-head">
        <h2 className="card-title"><BrainCircuit size={16} />Coordinator brief</h2>
        <button className="btn" style={{ height: 30 }} onClick={onRefresh} disabled={busy}>
          <Sparkles size={14} />{busy ? 'Writing…' : aiAvailable ? 'AI brief' : 'Refresh'}
        </button>
      </div>
      <div className="card-body">
        <div className="brief">{text}</div>
        <div className="brief-src">{source}</div>
      </div>
    </SpotlightCard>
  );
}

export function DeliveriesTable({ s, all = false }: { s: OperationState; all?: boolean }) {
  const rows = s.deliveries.filter(d => all || d.status !== 'delivered').slice().reverse();
  return (
    <SpotlightCard className="span-12" label="Deliveries">
      <div className="card-head">
        <h2 className="card-title"><Truck size={16} />{all ? 'All deliveries' : 'Active deliveries'}</h2>
        <span className="card-meta">{rows.length} {all ? 'total' : 'active'}</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Vehicle</th><th>Cargo</th><th>Route</th><th>Status</th><th>Progress</th><th className="num">ETA</th><th className="num">Revisions</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7}><div className="empty">No deliveries yet. Start the operation to let the agents plan.</div></td></tr>}
            {rows.map(d => {
              const v = s.vehicles.find(x => x.id === d.vehicleId)!;
              const r = s.requests.find(x => x.id === d.requestId)!;
              const delta = Math.round(d.eta - d.originalEta);
              const progress = d.status === 'delivered' ? 1 : v.deliveryId === d.id ? v.progress : 0;
              return (
                <tr key={d.id}>
                  <td><span className="mono">{v.id}</span><div className="req-sub">{v.type} · {v.driver}</div></td>
                  <td>{qty(d.item, d.quantity)} {ITEMS[d.item].label.toLowerCase()}</td>
                  <td>{d.depotId} <ArrowRight size={12} style={{ verticalAlign: -1 }} /> {r.shelter}</td>
                  <td><span className={`pill ${d.status}`}>{d.status.replace('_', ' ')}</span></td>
                  <td><div className="progress" aria-label={`${Math.round(progress * 100)}% complete`}><span style={{ width: `${progress * 100}%` }} /></div></td>
                  <td className="num mono">
                    {d.status === 'delivered' ? clock(d.deliveredAt ?? d.eta) : `${Math.max(0, Math.round(d.eta - s.clock))} min`}
                    {delta !== 0 && <span className={delta > 0 ? 'delta-up' : 'delta-down'}>{delta > 0 ? '+' : ''}{delta}</span>}
                  </td>
                  <td className="num mono">{d.revisions}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </SpotlightCard>
  );
}

export function RequestsView({ s }: { s: OperationState }) {
  const rows = [...s.requests].sort((a, b) => priorityScore(s, b) - priorityScore(s, a));
  return (
    <div className="grid">
      <SpotlightCard className="span-12" label="All shelter requests">
        <div className="card-head"><h2 className="card-title"><Users size={16} />Shelter requests</h2><span className="card-meta">ranked by the Demand agent's priority score</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Request</th><th>Shelter</th><th>Need</th><th>Priority</th><th className="num">Score</th><th className="num">Delivered</th><th className="num">In transit</th><th className="num">Reserved</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map(r => {
                const c = committed(s, r.id);
                const st = requestStatus(s, r);
                return (
                  <tr key={r.id}>
                    <td className="mono">{r.id}</td>
                    <td><b>{r.shelter}</b><div className="req-sub">{r.note}</div></td>
                    <td>{qty(r.item, r.quantity)} {ITEMS[r.item].label.toLowerCase()}<div className="req-sub">{r.people} people</div></td>
                    <td><span className={`pill ${r.priority}`}>{r.priority}</span></td>
                    <td className="num mono">{priorityScore(s, r).toFixed(0)}</td>
                    <td className="num mono">{r.delivered}</td>
                    <td className="num mono">{c.inTransit}</td>
                    <td className="num mono">{c.reserved}</td>
                    <td><span className={`pill ${st}`}>{st.replace('_', ' ')}</span>{r.unmet > 0 && <div className="req-sub" style={{ color: 'var(--coral)' }}>{qty(r.item, r.unmet)} short: {r.unmetReason}</div>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SpotlightCard>
    </div>
  );
}

export function SupplyView({ s }: { s: OperationState }) {
  return (
    <div className="grid">
      {s.depots.map(d => (
        <SpotlightCard key={d.id} className="span-4" label={d.name}>
          <div className="card-head"><h2 className="card-title"><Warehouse size={16} />{d.id} · {d.area}</h2><span className="card-meta">{d.name}</span></div>
          <div className="card-body depot-stock">
            {ITEM_KEYS.map(item => {
              const res = reservedAt(s, d.id, item);
              const free = available(s, d, item);
              const max = Math.max(1, d.stock[item], ...s.depots.map(x => x.stock[item]));
              return (
                <div key={item} className="stock-row">
                  <span>{ITEMS[item].label}</span>
                  <div className="stock-bar" aria-label={`${free} free, ${res} reserved`}>
                    <span className="free" style={{ width: `${(free / max) * 100}%` }} />
                    <span className="res" style={{ width: `${(res / max) * 100}%` }} />
                  </div>
                  <span className="mono" style={{ textAlign: 'right' }}>{free}{res ? <span style={{ color: 'var(--amber)' }}> +{res}</span> : ''} {ITEMS[item].unit}</span>
                </div>
              );
            })}
            <div className="req-sub">Teal: free stock · amber: reserved for queued deliveries</div>
          </div>
        </SpotlightCard>
      ))}
      <SpotlightCard className="span-12" label="Reservations">
        <div className="card-head"><h2 className="card-title"><Package size={16} />Queued reservations</h2><span className="card-meta">{s.reservations.length} waiting for a vehicle</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Reservation</th><th>Depot</th><th>For</th><th className="num">Quantity</th><th className="num">Since</th></tr></thead>
            <tbody>
              {s.reservations.length === 0 && <tr><td colSpan={5}><div className="empty">No queued reservations.</div></td></tr>}
              {s.reservations.map(r => {
                const req = s.requests.find(x => x.id === r.requestId)!;
                return <tr key={r.id}><td className="mono">{r.id}</td><td>{r.depotId}</td><td>{req.shelter}</td><td className="num mono">{qty(r.item, r.quantity)}</td><td className="num mono">{clock(r.createdAt)}</td></tr>;
              })}
            </tbody>
          </table>
        </div>
      </SpotlightCard>
    </div>
  );
}

const REPLY_LABEL = { ACK: 'Acknowledged', DLV: 'Reports delivered', BLK: 'Road blocked', HELP: 'Needs help' } as const;

function CopySms({ sms }: { sms: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn sms-copy" title={sms} onClick={() => { void navigator.clipboard?.writeText(sms).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1400); }); }}>
      <Copy size={13} />{done ? 'Copied' : `SMS · ${sms.length}/160`}
    </button>
  );
}

export function FleetView({ s, jobs = {}, replies = {} }: { s: OperationState; jobs?: Record<string, string>; replies?: Record<string, { code: keyof typeof REPLY_LABEL; road?: string }> }) {
  return (
    <div className="grid">
      <SpotlightCard className="span-12" label="Fleet">
        <div className="card-head"><h2 className="card-title"><Truck size={16} />Fleet</h2><span className="card-meta">simulated GPS positions on OSM roads · each moving vehicle gets its job as one checksummed SMS (<a href="#/driver" target="_blank" rel="noopener">driver view</a>)</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Vehicle</th><th>Type</th><th>Home depot</th><th>Status</th><th>Assignment</th><th>Progress</th><th className="num">Remaining</th><th className="num">Position</th><th><MessageSquareText size={13} aria-hidden /> Driver link</th></tr></thead>
            <tbody>
              {s.vehicles.map(v => {
                const d = s.deliveries.find(x => x.id === v.deliveryId);
                const r = d && s.requests.find(x => x.id === d.requestId);
                return (
                  <tr key={v.id}>
                    <td><span className="mono">{v.id}</span><div className="req-sub">{v.driver}</div></td>
                    <td>{v.type}<div className="req-sub">{v.capacityKg} kg</div></td>
                    <td>{v.depotId}</td>
                    <td><span className={`pill ${v.status}`}>{v.status.replace('_', ' ')}</span></td>
                    <td>{d && r ? `${qty(d.item, d.quantity)} → ${r.shelter}` : v.status === 'returning' ? `Return to ${v.depotId}` : '—'}</td>
                    <td><div className="progress"><span style={{ width: `${(v.route ? v.progress : 0) * 100}%` }} /></div></td>
                    <td className="num mono">{v.route && v.status !== 'available' ? `${Math.round(v.route.minutes * (1 - v.progress))} min` : '—'}</td>
                    <td className="num mono">{v.coordinate[1].toFixed(4)}, {v.coordinate[0].toFixed(4)}</td>
                    <td>
                      {d && jobs[d.id] ? <CopySms sms={jobs[d.id]} /> : <span className="req-sub">—</span>}
                      {d && replies[d.id] && <div className={`req-sub reply-${replies[d.id].code}`}>{REPLY_LABEL[replies[d.id].code]}{replies[d.id].road ? ` · ${replies[d.id].road}` : ''}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SpotlightCard>
    </div>
  );
}

export function ActivityView({ s }: { s: OperationState }) {
  const [agent, setAgent] = useState<AgentName | 'All'>('All');
  const events = useMemo(() => s.events.filter(e => agent === 'All' || e.agent === agent).slice().reverse(), [s.events, agent]);
  return (
    <div className="grid">
      <SpotlightCard className="span-12" label="Audit log">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <h2 className="card-title"><Activity size={16} />Decision audit log</h2>
          <div className="seg" role="group" aria-label="Filter by agent">
            {(['All', ...Object.keys(AGENT_ICON)] as Array<AgentName | 'All'>).map(a => (
              <button key={a} aria-pressed={agent === a} onClick={() => setAgent(a)}>{a}</button>
            ))}
          </div>
        </div>
        <ul className="list timeline" style={{ height: 'auto', maxHeight: 'none' }}>
          {events.map((e, i) => <EventRow key={e.id} e={e} index={i} showChecks />)}
        </ul>
      </SpotlightCard>
    </div>
  );
}
