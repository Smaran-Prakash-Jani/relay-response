// Autopilot: plays the whole story hands-free with captions. Only the disasters are scripted;
// every allocation, route and re-plan is still made by the agents in real time.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Disruption } from '../engine/engine';

export interface Caption { step: number; total: number; title: string; text: string }

/** What the Autopilot may do. Read fresh at every step, so it always acts on the latest render. */
export interface PilotActions<Spot extends { name: string }> {
  showIndia: () => void;
  topHotspot: () => Spot | undefined;
  deployTo: (spot: Spot) => Promise<boolean>;
  openBundled: () => void;
  start: () => void;
  disrupt: (type: Disruption) => void;
  vehicleEnRoute: () => boolean;
}

const STEPS = 8;

/** Steps 4 to 7: one disruption each, 9 seconds apart. */
const BEATS: Array<{ type: Disruption; title: string; text: string }> = [
  { type: 'bridgeClosure', title: 'A bridge closes', text: "A bridge ahead of a loaded truck closes. Routing re-plans from the truck's current position and shows its evidence: before and after ETA, rejected paths, checks passed." },
  { type: 'rainSurge', title: 'Lakes overflow', text: 'Rainfall surges to 88 mm/h. Flooded roads become impassable; every route through them is revised, or the vehicle holds and escalates.' },
  { type: 'unsafeArea', title: 'Conflict: unsafe area', text: 'Hostilities are reported across a busy corridor. Relief convoys are barred, vehicles route around it, and shelters inside wait for a negotiated humanitarian corridor.' },
  { type: 'sosRequest', title: 'Hospital SOS', text: 'A hospital needs 150 trauma kits. The swarm sends what exists and reports the exact shortfall instead of pretending.' },
];

const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

export function useAutopilot<Spot extends { name: string }>(actions: PilotActions<Spot>) {
  const [caption, setCaption] = useState<Caption | null>(null);
  const run = useRef(0);
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  useEffect(() => () => { run.current++; }, []); // a running script stops when the app unmounts

  const stop = useCallback(() => { run.current++; setCaption(null); }, []);

  const play = useCallback(async () => {
    const id = ++run.current;
    const alive = () => run.current === id;
    const act = () => latest.current;
    const hold = async (ms: number) => { const end = Date.now() + ms; while (alive() && Date.now() < end) await sleep(200); return alive(); };
    const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (alive() && Date.now() < end && !ok()) await sleep(250); return alive(); };
    const say = (step: number, title: string, text: string) => {
      if (!alive()) return;
      setCaption({ step, total: STEPS, title, text });
      // Keep the map in view: the story happens there.
      window.setTimeout(() => document.querySelector('.map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    };

    act().showIndia();
    say(1, 'India flood watch', 'Live 48-hour Open-Meteo rain forecast for all of India. A simulated Bay of Bengal cyclone makes landfall near Chennai, and states light up as rainfall crosses IMD thresholds.');
    if (!await hold(9000)) return;

    const top = act().topHotspot();
    say(2, `Deploy the swarm to ${top?.name ?? 'the worst-hit city'}`, 'RELAY builds a live operation from OpenStreetMap in seconds: real roads become the routing graph, real schools and halls become shelters, real lakes and rivers become flood zones.');
    const deployed = top ? await act().deployTo(top) : false;
    if (!alive()) return;
    if (!deployed) {
      say(2, 'Offline fallback', 'Live map data is unreachable from here, so RELAY switches to its bundled Bengaluru East theatre.');
      act().openBundled();
    }
    if (!await hold(3500)) return;

    say(3, 'Six agents take over', 'Weather, Demand, Supply, Routing, Dispatch and Coordinator plan the first cycle. The AI ranks needs; code checks stock, capacity and flood safety before any vehicle moves.');
    act().start();
    if (!await until(() => act().vehicleEnRoute(), 25000)) return;
    if (!await hold(7000)) return;

    for (const [i, beat] of BEATS.entries()) {
      act().disrupt(beat.type);
      say(4 + i, beat.title, beat.text);
      if (!await hold(9000)) return;
    }

    say(STEPS, 'No human dispatched a vehicle', 'Every allocation, route and re-plan was made by the agents and passed the safety gate. The autonomy ledger counts it; the Activity log shows every decision.');
    if (!await hold(12000)) return;
    setCaption(null);
  }, []);

  return { caption, play, stop };
}
