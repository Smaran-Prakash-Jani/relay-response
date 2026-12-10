// Console side of the local bridge: takes in citizen requests, publishes their
// tracking status, sends each moving vehicle its job as a checksummed SMS, and
// acts on driver replies (a "road blocked" reply closes that road for re-planning).
import { useEffect, useRef, useState } from 'react';
import { intakeRequestId, requestStatus, type Command } from '../engine/engine';
import { remainingRoads, roadLabel, type Graph } from '../engine/graph';
import { ITEM_KEYS, type OperationState } from '../engine/types';
import { listen, publishJobs, publishStatus, publishTheatre, readOutbox, type JobInfo, type TrackingStatus } from '../intake/bridge';
import { decodeReply, encodeJob, type DriverReply } from '../sms/codec';

export interface ReplyLog extends DriverReply { at: number; vehicle?: string }

export function buildStatuses(s: OperationState, started: boolean): TrackingStatus[] {
  const out: TrackingStatus[] = [];
  for (const entry of readOutbox()) {
    const reqs = ITEM_KEYS.map(i => s.requests.find(r => r.id === intakeRequestId(entry.tracking, i))).filter(r => !!r);
    const base = { tracking: entry.tracking, updatedAt: Date.now(), theatre: s.theatre.name, clockMin: Math.round(s.clock), started };
    if (!reqs.length) {
      const reason = s.intakeRejected[entry.tracking];
      out.push({ ...base, items: entry.items.map(i => ({ ...i, delivered: 0, status: 'open' as const })), ...(reason ? { rejected: reason } : {}) });
      continue;
    }
    out.push({
      ...base, priority: reqs[0].priority,
      items: reqs.map(r => {
        const d = s.deliveries.find(x => x.requestId === r.id && x.status !== 'delivered');
        return {
          item: r.item, quantity: r.quantity, delivered: Math.round(r.delivered), status: requestStatus(s, r),
          ...(d ? { vehicle: d.vehicleId, etaMin: Math.max(0, Math.round(d.eta - s.clock)) } : {}),
          ...(r.unmet > 0 ? { reason: r.unmetReason } : {}),
        };
      }),
    });
  }
  return out;
}

export function buildJobs(s: OperationState, g: Graph): JobInfo[] {
  const jobs: JobInfo[] = [];
  for (const d of s.deliveries) {
    if (d.status !== 'en_route') continue;
    const v = s.vehicles.find(x => x.id === d.vehicleId);
    const r = s.requests.find(x => x.id === d.requestId);
    if (!v?.route || !r) continue;
    const via: string[] = [];
    for (const road of remainingRoads(v.route, v.progress)) {
      const name = roadLabel(g, road);
      if (!name.startsWith('Unnamed') && via[via.length - 1] !== name && !via.includes(name)) via.push(name);
    }
    const sms = encodeJob({ delivery: d.id, vehicle: v.id, item: d.item, quantity: d.quantity, to: r.shelter, at: r.coordinate, via, etaMin: d.eta - s.clock });
    jobs.push({ delivery: d.id, vehicle: v.id, driver: v.driver, sms, shelter: r.shelter, updatedAt: Date.now() });
  }
  return jobs;
}

export function useBridge({ state, graph, started, send }: { state: OperationState; graph: Graph | null; started: boolean; send: (c: Command) => void }) {
  const stateRef = useRef(state);
  const startedRef = useRef(started);
  const sendRef = useRef(send);
  useEffect(() => { stateRef.current = state; startedRef.current = started; sendRef.current = send; });
  const [replies, setReplies] = useState<Record<string, ReplyLog>>({});
  const [jobs, setJobs] = useState<Record<string, string>>({});

  // Where help can reach: the current theatre and its named places, for the citizen page.
  const t = state.theatre;
  const places = state.requests.length + state.depots.length;
  useEffect(() => {
    const s = stateRef.current;
    const seen = new Set<string>();
    const list = [...s.requests.filter(r => !r.shelter.startsWith('Citizen')), ...s.depots]
      .filter(p => !seen.has(p.area) && seen.add(p.area))
      .map(p => ({ name: p.area, coordinate: p.coordinate }));
    publishTheatre({ id: t.id, name: t.name, region: t.region, bounds: t.bounds, places: list.slice(0, 10), updatedAt: Date.now() });
  }, [t.id, t.name, t.region, t.bounds, places]);

  // Take in citizen requests: on load, on every new submission, and periodically (reset or theatre change re-reads them).
  useEffect(() => {
    if (!graph) return;
    const ingest = () => {
      for (const e of readOutbox()) {
        const { tracking, place, coordinate, items, people, priority, note } = e;
        sendRef.current({ type: 'intake', id: `intake:${tracking}`, intake: { tracking, place, coordinate, items, people, priority, note } });
      }
    };
    const first = window.setTimeout(ingest, 0);
    const every = window.setInterval(ingest, 4000);
    const off = listen(msg => {
      if (msg.kind === 'intake') ingest();
      if (msg.kind === 'reply') {
        const r = decodeReply(msg.sms);
        if ('error' in r) return;
        const s = stateRef.current;
        const d = s.deliveries.find(x => x.id === r.delivery);
        const v = d && s.vehicles.find(x => x.id === d.vehicleId);
        if (r.code === 'BLK' && v && d?.status === 'en_route') {
          sendRef.current({ type: 'closeRoadAt', id: `reply:${msg.at}:${r.delivery}`, coordinate: v.coordinate });
        }
        setReplies(prev => ({ ...prev, [r.delivery]: { ...r, at: msg.at, vehicle: v?.id } }));
      }
    });
    return () => { window.clearTimeout(first); window.clearInterval(every); off(); };
  }, [graph]);

  // Publish tracking status and driver jobs about once a second, not on every simulation tick.
  useEffect(() => {
    if (!graph) return;
    const id = window.setInterval(() => {
      const s = stateRef.current;
      publishStatus(buildStatuses(s, startedRef.current));
      const list = buildJobs(s, graph);
      publishJobs(list);
      setJobs(prev => {
        const next = Object.fromEntries(list.map(j => [j.delivery, j.sms]));
        const same = Object.keys(prev).length === list.length && list.every(j => prev[j.delivery] === j.sms);
        return same ? prev : next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [graph]);

  return { replies, jobs };
}
