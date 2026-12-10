import {
  Activity, Bot, CloudRainWind, Construction, LayoutDashboard, ListChecks, PackageX, Pause, Play, RotateCcw,
  Clapperboard, ShieldAlert, Siren, Square, Truck, Warehouse, X, Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aiBrief, aiPlan, aiStatus, ruleBrief, type AiStatus } from './ai/client';
import { IndiaPanel, RainTimeline } from './components/IndiaPanel';
import { MapView, type MapMode } from './components/MapView';
import { hotspots, loadForecast, type Forecast, type RainScenario } from './weather/india';
import {
  ActivityView, AgentStrip, AutonomyLedger, BriefCard, DeliveriesTable, FleetView, Kpis, PriorityRequests, RequestsView,
  RevisionCard, SupplyView, Timeline, clock,
} from './components/panels';
import { apply, needOf, type Command } from './engine/engine';
import { parseGraph, type Graph } from './engine/graph';
import { BENGALURU_SEED, createScenario, type TheatreSeed } from './engine/scenario';
import type { TheatreTarget } from './theatre/osm';
import type { Coordinate, OperationState } from './engine/types';
import { SpotlightCard, SplitText } from './ui/bits';

type View = 'overview' | 'requests' | 'supply' | 'fleet' | 'activity';
const VIEWS: Array<{ id: View; label: string; icon: typeof Activity }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'requests', label: 'Requests', icon: ListChecks },
  { id: 'supply', label: 'Supply', icon: Warehouse },
  { id: 'fleet', label: 'Fleet', icon: Truck },
  { id: 'activity', label: 'Activity', icon: Activity },
];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

interface LiveWeather { temp: number; rain: number; wind: number }

export default function App() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [loadError, setLoadError] = useState('');
  const [state, setState] = useState<OperationState>(createScenario);
  const bundledGraph = useRef<Graph | null>(null);
  const seedRef = useRef<TheatreSeed>(BENGALURU_SEED);
  const deployAbort = useRef<AbortController | null>(null);
  const pilot = useRef(0);
  const [caption, setCaption] = useState<{ step: number; total: number; title: string; text: string } | null>(null);
  const [deploying, setDeploying] = useState<{ name: string; done: number; total: number; error?: string } | null>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(2);
  const [view, setView] = useState<View>(() => (VIEWS.some(v => v.id === location.hash.slice(1)) ? location.hash.slice(1) as View : 'overview'));
  const [ai, setAi] = useState<AiStatus>({ available: false, kind: 'none', model: null });
  const [aiOn, setAiOn] = useState(true);
  // If the hosted model refuses (no credits or no access), say so in the header and stop calling it.
  const aiRefused = (message: string) => { if (/HTTP 40[123]/.test(message)) setAi({ available: false, kind: 'none', model: null }); };
  const [thinking, setThinking] = useState(false);
  const [brief, setBrief] = useState<{ text: string; source: string } | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [live, setLive] = useState<LiveWeather | null>(null);
  const [mapMode, setMapMode] = useState<MapMode>('india');
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [forecastError, setForecastError] = useState('');
  const [hour, setHour] = useState(0);
  const [rainPlaying, setRainPlaying] = useState(true);
  const [rainScenario, setRainScenario] = useState<RainScenario>('forecast');
  const [focus, setFocus] = useState<{ lon: number; lat: number; zoom: number; key: number } | null>(null);
  const spots = useMemo(() => (forecast ? hotspots(forecast, rainScenario) : []), [forecast, rainScenario]);
  const stateRef = useRef(state);
  stateRef.current = state;
  const inflight = useRef(false);
  const epoch = useRef(0);

  // Load the OSM road graph (binary) once.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/data/graph.bin').then(r => { if (!r.ok) throw new Error(`graph.bin HTTP ${r.status}`); return r.arrayBuffer(); }),
      fetch('/data/graph-names.json').then(r => { if (!r.ok) throw new Error(`graph-names HTTP ${r.status}`); return r.json(); }),
    ]).then(([buf, meta]) => { if (!cancelled) { bundledGraph.current = parseGraph(buf, meta); setGraph(bundledGraph.current); } })
      .catch(e => { if (!cancelled) setLoadError(String(e.message ?? e)); });
    aiStatus().then(setAi);
    loadForecast().then(f => { if (!cancelled) setForecast(f); }).catch(e => { if (!cancelled) setForecastError(e instanceof Error ? e.message : 'request failed'); });
    return () => { cancelled = true; };
  }, []);

  // Live conditions at the theatre, for context only; the scenario keeps its own simulated rainfall.
  const theatreBounds = state.theatre.bounds;
  useEffect(() => {
    let cancelled = false;
    setLive(null);
    const [[w, s], [e, n]] = theatreBounds;
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${((s + n) / 2).toFixed(3)}&longitude=${((w + e) / 2).toFixed(3)}&current=temperature_2m,precipitation,wind_speed_10m&timezone=Asia%2FKolkata`, { signal: AbortSignal.timeout(6000) })
      .then(r => r.json())
      .then(j => { if (!cancelled && j?.current) setLive({ temp: j.current.temperature_2m, rain: j.current.precipitation, wind: j.current.wind_speed_10m }); })
      .catch(() => { /* optional */ });
    return () => { cancelled = true; };
  }, [theatreBounds]);

  useEffect(() => {
    const onHash = () => { const h = location.hash.slice(1); if (VIEWS.some(v => v.id === h)) setView(h as View); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const send = useCallback((cmd: Command) => {
    if (!graph) return;
    setState(s => apply(s, cmd, { graph }));
  }, [graph]);

  const refreshBrief = useCallback(async (useAi: boolean) => {
    const s = stateRef.current;
    if (!useAi) { setBrief({ text: ruleBrief(s), source: `Deterministic summary · ${clock(s.clock)}` }); return; }
    setBriefBusy(true);
    const myEpoch = epoch.current;
    try {
      const out = await aiBrief(s);
      if (epoch.current === myEpoch) setBrief({ text: out.brief, source: `AI · ${out.model} · ${clock(s.clock)} · facts from engine state` });
    } catch (e) {
      if (e instanceof Error) aiRefused(e.message);
      if (epoch.current === myEpoch) setBrief({ text: ruleBrief(stateRef.current), source: e instanceof Error && e.message.startsWith('brief rejected') ? `Deterministic summary · AI draft failed the grounding check (${e.message.replace('brief rejected: ', '')})` : `Deterministic summary (AI unavailable: ${e instanceof Error ? e.message : 'error'})` });
    } finally { setBriefBusy(false); }
  }, []);

  const runCycle = useCallback(async (trigger: string) => {
    if (!graph || inflight.current) return;
    inflight.current = true;
    const myEpoch = epoch.current;
    const s = stateRef.current;
    const useAi = aiOn && ai.available && s.requests.some(r => needOf(s, r) > 0);
    let plan: Awaited<ReturnType<typeof aiPlan>> | undefined;
    if (useAi) {
      setThinking(true);
      plan = await aiPlan(s);
      if ('error' in plan) aiRefused(plan.error);
      setThinking(false);
    }
    if (epoch.current === myEpoch) send({ type: 'coordinate', id: uid(), trigger, ai: plan });
    inflight.current = false;
    if (epoch.current === myEpoch) void refreshBrief(aiOn && ai.available);
  }, [graph, aiOn, ai.available, send, refreshBrief]);

  // Autonomous loop: any agent can request a cycle; the Coordinator runs it.
  useEffect(() => {
    if (started && state.cycleRequested && !inflight.current) void runCycle(state.cycleRequested);
  }, [started, state.cycleRequested, runCycle]);

  // Rain field animation through the 48-hour forecast.
  useEffect(() => {
    if (mapMode !== 'india' || !rainPlaying || !forecast || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => setHour(h => (h + 1) % Math.max(1, forecast.times.length)), 450);
    return () => window.clearInterval(id);
  }, [mapMode, rainPlaying, forecast]);

  // Simulation clock.
  useEffect(() => {
    if (!graph || !started || !playing) return;
    const id = window.setInterval(() => send({ type: 'tick', minutes: speed * 0.125 }), 250);
    return () => window.clearInterval(id);
  }, [graph, started, playing, speed, send]);

  const start = () => {
    if (!graph) return;
    setMapMode('theatre');
    if (!started) { setStarted(true); setPlaying(true); void runCycle('Operation start'); }
    else void runCycle('Manual re-plan');
  };
  const reset = () => {
    epoch.current++;
    inflight.current = false;
    setThinking(false);
    setStarted(false);
    setBrief(null);
    setState(createScenario(seedRef.current));
  };

  // Switch the operation to another theatre: the bundled Bengaluru East graph, or any
  // city whose roads, shelters and water bodies are loaded live from OpenStreetMap.
  const enterTheatre = (g: Graph, seed: TheatreSeed) => {
    seedRef.current = seed;
    setGraph(g);
    reset();
    setPlaying(true);
    setMapMode('theatre');
  };
  const openBundled = () => {
    deployAbort.current?.abort();
    setDeploying(null);
    if (seedRef.current !== BENGALURU_SEED && bundledGraph.current) enterTheatre(bundledGraph.current, BENGALURU_SEED);
    else setMapMode('theatre');
  };
  const deployTo = async (target: TheatreTarget & { peak: number }) => {
    deployAbort.current?.abort();
    const ctrl = new AbortController();
    deployAbort.current = ctrl;
    setDeploying({ name: target.name, done: 0, total: 0 });
    try {
      const { loadTheatre } = await import('./theatre/osm');
      const timeout = AbortSignal.timeout(90_000);
      const signal = AbortSignal.any ? AbortSignal.any([ctrl.signal, timeout]) : ctrl.signal;
      const { graph: g, seed } = await loadTheatre(target, 30 + target.peak * 3, signal, (done, total) => setDeploying({ name: target.name, done, total }));
      if (ctrl.signal.aborted) return false;
      setDeploying(null);
      enterTheatre(g, seed);
      return true;
    } catch (e) {
      if (ctrl.signal.aborted) return false;
      setDeploying({ name: target.name, done: 0, total: 0, error: e instanceof Error ? e.message : 'could not load map data' });
      return false;
    }
  };
  const disrupt = (type: 'bridgeClosure' | 'depotShortage' | 'rainSurge' | 'sosRequest' | 'unsafeArea') => send({ type, id: uid() });
  const closeRoad = (c: Coordinate) => send({ type: 'closeRoadAt', id: uid(), coordinate: c });

  // Autopilot: plays the whole story hands-free with captions. Only the disasters are scripted;
  // every allocation, route and re-plan is still made by the agents in real time.
  const latest = useRef({ start, disrupt, deployTo, openBundled, spots });
  latest.current = { start, disrupt, deployTo, openBundled, spots };
  const stopPilot = () => { pilot.current++; setCaption(null); };
  const autopilot = async () => {
    const run = ++pilot.current;
    const alive = () => pilot.current === run;
    const sleep = (ms: number) => new Promise(r => window.setTimeout(r, ms));
    const hold = async (ms: number) => { const end = Date.now() + ms; while (alive() && Date.now() < end) await sleep(200); return alive(); };
    const until = async (ok: () => boolean, ms: number) => { const end = Date.now() + ms; while (alive() && Date.now() < end && !ok()) await sleep(250); return alive(); };
    const say = (step: number, title: string, text: string) => {
      if (!alive()) return;
      setCaption({ step, total: STEPS, title, text });
      // Keep the map in view: the story happens there.
      window.setTimeout(() => document.querySelector('.map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    };
    const STEPS = 8;
    if (location.hash !== '#overview') location.hash = 'overview';
    setView('overview');

    setMapMode('india'); setRainScenario('cyclone'); setHour(0); setRainPlaying(true);
    say(1, 'India flood watch', 'Live 48-hour Open-Meteo rain forecast for all of India. A simulated Bay of Bengal cyclone makes landfall near Chennai, and states light up as rainfall crosses IMD thresholds.');
    if (!await hold(9000)) return;

    const top = latest.current.spots[0];
    say(2, `Deploy the swarm to ${top?.name ?? 'the worst-hit city'}`, 'RELAY builds a live operation from OpenStreetMap in seconds: real roads become the routing graph, real schools and halls become shelters, real lakes and rivers become flood zones.');
    const ok = top ? await latest.current.deployTo(top) : false;
    if (!alive()) return;
    if (!ok) {
      say(2, 'Offline fallback', 'Live map data is unreachable from here, so RELAY switches to its bundled Bengaluru East theatre.');
      latest.current.openBundled();
    }
    if (!await hold(3500)) return;

    say(3, 'Six agents take over', 'Weather, Demand, Supply, Routing, Dispatch and Coordinator plan the first cycle. The AI ranks needs; code checks stock, capacity and flood safety before any vehicle moves.');
    latest.current.start();
    if (!await until(() => stateRef.current.deliveries.some(d => d.status === 'en_route'), 25000)) return;
    if (!await hold(7000)) return;

    latest.current.disrupt('bridgeClosure');
    say(4, 'A bridge closes', "A bridge ahead of a loaded truck closes. Routing re-plans from the truck's current position and shows its evidence: before and after ETA, rejected paths, checks passed.");
    if (!await hold(9000)) return;

    latest.current.disrupt('rainSurge');
    say(5, 'Lakes overflow', 'Rainfall surges to 88 mm/h. Flooded roads become impassable; every route through them is revised, or the vehicle holds and escalates.');
    if (!await hold(9000)) return;

    latest.current.disrupt('unsafeArea');
    say(6, 'Conflict: unsafe area', 'Hostilities are reported across a busy corridor. Relief convoys are barred, vehicles route around it, and shelters inside wait for a negotiated humanitarian corridor.');
    if (!await hold(9000)) return;

    latest.current.disrupt('sosRequest');
    say(7, 'Hospital SOS', 'A hospital needs 150 trauma kits. The swarm sends what exists and reports the exact shortfall instead of pretending.');
    if (!await hold(9000)) return;

    say(8, 'No human dispatched a vehicle', 'Every allocation, route and re-plan was made by the agents and passed the safety gate. The autonomy ledger counts it; the Activity log shows every decision.');
    if (!await hold(12000)) return;
    setCaption(null);
  };

  if (loadError) return <div className="loading">Could not load the road graph: {loadError}</div>;

  const d = state.disruptions;
  const briefShown = brief ?? { text: ruleBrief(state), source: `Deterministic summary · ${clock(state.clock)}` };
  const aiLabel = ai.available ? `${ai.kind === 'ollama' ? 'Local' : 'Hosted'} AI · ${ai.model}` : 'AI offline · rules only';

  return (
    <div className="shell">
      <a className="skip-link" href="#main">Skip to main content</a>
      <nav className="rail" aria-label="Sections">
        <div className="brand" aria-hidden>
          <svg width="34" height="34" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#21272A" /><path d="M7 23 L13 9 L19 19 L25 11" fill="none" stroke="#3DDBD9" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /><circle cx="25" cy="11" r="3" fill="#F4B860" /></svg>
        </div>
        {VIEWS.map(v => (
          <a key={v.id} href={`#${v.id}`} aria-current={view === v.id ? 'page' : undefined} onClick={() => setView(v.id)}>
            <v.icon size={19} aria-hidden />{v.label}
          </a>
        ))}
        <span className="spacer" />
      </nav>

      <main id="main" tabIndex={-1}>
        <header className="header">
          <div>
            <div className={`eyebrow ${started && playing ? '' : 'paused'}`}>
              <span className="sim-badge"><span className="live-dot" />Simulation</span>
              <span>RELAY · Operation Monsoon</span>
              <span className="mono">{clock(state.clock)}</span>
              <span title="Scenario rainfall drives the Weather agent">Scenario rain <b style={{ color: state.weather.level === 'severe' ? 'var(--coral)' : 'var(--amber)' }}>{state.weather.rainMm} mm/h</b></span>
              {live && <span title="Live conditions from Open-Meteo, shown for context">Live {state.theatre.name} {Math.round(live.temp)}°C · {live.rain} mm · {Math.round(live.wind)} km/h wind</span>}
            </div>
            <h1 key={state.theatre.id}><SplitText text={`${state.theatre.name} `} /><SplitText className="accent" text="flood relief swarm" delay={0.35} /></h1>
          </div>
          <div className="controls">
            <button className={`btn ${caption ? 'pilot-on' : ''}`} onClick={() => (caption ? stopPilot() : void autopilot())} disabled={!graph}
              title="Play the whole story hands-free: cyclone, live city deployment, bridge closure, flood, conflict and SOS">
              {caption ? <Square size={14} /> : <Clapperboard size={15} />}{caption ? 'Stop autopilot' : 'Autopilot'}
            </button>
            <button className="btn primary" onClick={start} disabled={!graph || thinking}>
              <Zap size={15} />{!started ? 'Start operation' : thinking ? 'Coordinating…' : 'Re-plan now'}
            </button>
            <button className="btn icon" onClick={() => setPlaying(p => !p)} disabled={!started} aria-label={playing ? 'Pause simulation' : 'Resume simulation'}>
              {playing ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <div className="seg" role="group" aria-label="Simulation speed">
              {[1, 2, 4].map(x => <button key={x} aria-pressed={speed === x} onClick={() => setSpeed(x)} title={`${x / 2} simulated min per second`}>{x}×</button>)}
            </div>
            <span className="divider" />
            <label className="toggle" title={ai.available ? 'Let the language model rank open needs; code still enforces every constraint' : 'No language model reachable; deterministic agents only'}>
              <input type="checkbox" checked={aiOn && ai.available} disabled={!ai.available} onChange={e => setAiOn(e.target.checked)} />
              <Bot size={15} />{aiLabel}
            </label>
            <button className="btn icon" onClick={() => { stopPilot(); reset(); }} aria-label="Reset scenario" title="Reset scenario"><RotateCcw size={15} /></button>
          </div>
        </header>

        <div className="disrupt" role="group" aria-label="Inject disruption">
          <span className="label">Inject disruption</span>
          <button className={`btn danger ${d.bridge ? 'done' : ''}`} disabled={!started} onClick={() => disrupt('bridgeClosure')}><Construction size={15} />Bridge closure</button>
          <button className={`btn danger ${d.shortage ? 'done' : ''}`} disabled={!started || d.shortage} onClick={() => disrupt('depotShortage')}><PackageX size={15} />Depot stock loss</button>
          <button className={`btn warn ${d.surge ? 'done' : ''}`} disabled={!started || d.surge} onClick={() => disrupt('rainSurge')}><CloudRainWind size={15} />Rain surge</button>
          <button className={`btn warn ${d.sos ? 'done' : ''}`} disabled={!started || d.sos} onClick={() => disrupt('sosRequest')}><Siren size={15} />New SOS request</button>
          <button className={`btn danger ${d.unsafe ? 'done' : ''}`} disabled={!started || d.unsafe} onClick={() => disrupt('unsafeArea')} title="Simulated conflict: hostilities reported across a busy corridor; relief convoys must stay out"><ShieldAlert size={15} />Unsafe area</button>
          <span className="hint">{started ? 'Or use “Close a road” on the map. Agents re-plan automatically.' : 'Start the operation to dispatch, then inject disruptions while vehicles are moving.'}</span>
        </div>

        {view === 'overview' && (
          <>
            {started && <AutonomyLedger s={state} />}
            <Kpis s={state} />
            <AgentStrip s={state} thinking={thinking} />
            <div className="grid">
              <SpotlightCard className="span-8 map-card" label="Operations map">
                <div className="card-head">
                  <div className="map-modes">
                    <h2 className="card-title"><LayoutDashboard size={16} />{mapMode === 'india' ? 'India flood watch' : 'Operation theatre'}</h2>
                    <div className="seg" role="group" aria-label="Map view">
                      <button aria-pressed={mapMode === 'india'} onClick={() => setMapMode('india')}>India</button>
                      <button aria-pressed={mapMode === 'theatre'} onClick={() => setMapMode('theatre')}>{state.theatre.name}</button>
                    </div>
                  </div>
                  <span className="card-meta">{mapMode === 'india' ? `Live rain forecast · ${forecast ? forecast.grid.length + forecast.cities.length : '…'} points` : `${state.theatre.source === 'live-osm' ? 'Live OSM roads' : 'OSM roads'} · ${graph ? `${graph.nodeCount.toLocaleString('en-IN')} nodes, ${graph.edgeCount.toLocaleString('en-IN')} directed edges` : 'loading graph…'}`}</span>
                </div>
                <MapView state={state} ready={!!graph} onCloseRoad={closeRoad} mode={mapMode} forecast={forecast} hour={hour} scenario={rainScenario} spots={spots} focus={focus}
                  onPickCity={name => { const s = spots.find(x => x.name === name); if (s) setFocus({ lon: s.lon, lat: s.lat, zoom: 9, key: Date.now() }); }} />
                {mapMode === 'india' && (
                  <>
                    <IndiaPanel forecast={forecast} error={forecastError} spots={spots} scenario={rainScenario} setScenario={s => { setRainScenario(s); if (s === 'cyclone') { setHour(0); setRainPlaying(true); } }}
                      onFocus={s => setFocus({ lon: s.lon, lat: s.lat, zoom: 9, key: Date.now() })} onOpenTheatre={openBundled}
                      onDeploy={s => void deployTo(s)} deploying={deploying} onCancelDeploy={() => { deployAbort.current?.abort(); setDeploying(null); }} />
                    <RainTimeline forecast={forecast} hour={hour} setHour={h => { setHour(h); setRainPlaying(false); }} playing={rainPlaying} setPlaying={setRainPlaying} scenario={rainScenario} />
                  </>
                )}
              </SpotlightCard>
              <Timeline s={state} />
              <PriorityRequests s={state} />
              <RevisionCard s={state} />
              <BriefCard text={briefShown.text} source={briefShown.source} busy={briefBusy} aiAvailable={ai.available && aiOn} onRefresh={() => void refreshBrief(ai.available && aiOn)} />
              <DeliveriesTable s={state} />
            </div>
          </>
        )}
        {view === 'requests' && <RequestsView s={state} />}
        {view === 'supply' && <SupplyView s={state} />}
        {view === 'fleet' && <FleetView s={state} />}
        {view === 'activity' && <ActivityView s={state} />}

        <p className="footer-note">
          Simulation: shelters, stock, fleet, rainfall and incidents are scenario data, not live emergency information. Roads and lakes ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> (ODbL), {state.theatre.source === 'live-osm' ? `${state.theatre.name} roads and places decoded live from OpenFreeMap vector tiles` : 'southeast Bengaluru extract'};
          routing ignores turn restrictions and real-time flood passability. Language-model output is advisory: stock, capacity and road-safety checks are enforced in code.
        </p>
      </main>
      {caption && (
        <div className="pilot" role="status" aria-live="polite">
          <span className="pilot-step mono">{caption.step}/{caption.total}</span>
          <div className="pilot-body"><b>{caption.title}</b><span>{caption.text}</span></div>
          <div className="pilot-dots" aria-hidden>{Array.from({ length: caption.total }, (_, i) => <i key={i} className={i < caption.step ? 'on' : ''} />)}</div>
          <button className="btn icon" onClick={stopPilot} aria-label="Stop autopilot" title="Stop autopilot"><X size={14} /></button>
        </div>
      )}
    </div>
  );
}
