import { CloudRainWind, LoaderCircle, MapPin, Pause, Play, Radar, Send, X, Zap } from 'lucide-react';
import { useState } from 'react';
import { affectedStates, type Forecast, type Hotspot, type RainScenario } from '../weather/india';

const CAT_CLASS = ['normal', 'en_route', 'high', 'critical', 'critical'];

export function IndiaPanel({ forecast, error, spots, scenario, setScenario, onFocus, onOpenTheatre, onDeploy, deploying, onCancelDeploy }: {
  forecast: Forecast | null;
  error: string;
  spots: Hotspot[];
  scenario: RainScenario;
  setScenario: (s: RainScenario) => void;
  onFocus: (s: Hotspot) => void;
  onOpenTheatre: () => void;
  onDeploy: (s: Hotspot) => void;
  deploying: { name: string; done: number; total: number; error?: string } | null;
  onCancelDeploy: () => void;
}) {
  const states = affectedStates(spots);
  const [picked, setPicked] = useState<string | null>(null);
  const target = spots.find(s => s.name === picked) ?? spots[0];
  const focus = (s: Hotspot) => { setPicked(s.name); onFocus(s); };
  return (
    <aside className="india-panel" aria-label="India flood watch">
      <div className="ip-head">
        <span className="ip-title"><Radar size={15} />Flood watch</span>
        <span className="ip-meta mono">{forecast ? `Open-Meteo ${forecast.source === 'snapshot' ? 'snapshot' : 'live'} · ${new Date(forecast.fetchedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : error ? 'offline' : 'loading…'}</span>
      </div>
      <div className="ip-row">
        <span className="ip-label">What-if</span>
        <div className="seg" role="group" aria-label="Rain scenario">
          {([['forecast', 'Forecast', 'Live Open-Meteo forecast'], ['x3', '×3', 'Stress test: forecast rain × 3'], ['cyclone', 'Cyclone sim', 'Forecast plus a simulated Bay of Bengal cyclone making landfall near Chennai']] as const).map(([id, text, title]) => (
            <button key={id} aria-pressed={scenario === id} onClick={() => setScenario(id)} title={title}>{text}</button>
          ))}
        </div>
      </div>
      {error && <div className="ip-error">Live forecast unavailable: {error}</div>}
      {forecast && (
        <>
          <div className="ip-label" style={{ marginTop: 8 }}>States with heavy rain or worse (IMD) · next 48 h</div>
          <div className="ip-states">
            {states.length === 0 && <span className="ip-none">None at this level. Try the ×3 stress test or the cyclone simulation.</span>}
            {states.map(s => <button key={s.state} className={`pill ${CAT_CLASS[s.category.level]}`} onClick={() => focus(s)}>{s.state}</button>)}
          </div>
          <div className="ip-label" style={{ marginTop: 10 }}>Hotspots · rain next 24 h / 48 h</div>
          <ol className="list ip-list">
            {spots.slice(0, 8).map(s => (
              <li key={s.name}>
                <button className={`ip-spot ${target?.name === s.name ? 'picked' : ''}`} aria-pressed={target?.name === s.name} onClick={() => focus(s)}>
                  <span className="ip-city"><MapPin size={12} />{s.name}<small>{s.state}</small></span>
                  <span className="mono ip-mm">{Math.round(s.next24)} / {Math.round(s.next48)} mm</span>
                  <span className={`pill ${CAT_CLASS[Math.max(0, s.category.level)]}`}>{s.category.label}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="ip-deploy">
        {deploying && !deploying.error ? (
          <div className="ip-progress" role="status" aria-live="polite">
            <LoaderCircle size={15} className="spin" />
            <span>{deploying.total ? `Loading ${deploying.name} roads · ${deploying.done}/${deploying.total} tiles` : `Preparing ${deploying.name}…`}</span>
            <button className="btn icon" onClick={onCancelDeploy} aria-label="Cancel loading" title="Cancel"><X size={14} /></button>
            {deploying.total > 0 && <span className="ip-bar" style={{ transform: `scaleX(${deploying.done / deploying.total})` }} />}
          </div>
        ) : (
          <button className="btn primary ip-cta" onClick={() => target && onDeploy(target)} disabled={!target}
            title="Build a live operation from OpenStreetMap: roads become the routing graph, named schools and halls become shelters, lakes and rivers become flood zones">
            <Send size={15} />Deploy swarm to {target?.name ?? '…'}
          </button>
        )}
        {deploying?.error && <div className="ip-error">Could not load {deploying.name}: {deploying.error}. The Bengaluru East theatre works offline.</div>}
        <button className="btn ip-alt" onClick={onOpenTheatre}><Zap size={14} />Bengaluru East demo theatre</button>
      </div>
    </aside>
  );
}

export function RainTimeline({ forecast, hour, setHour, playing, setPlaying, scenario }: {
  forecast: Forecast | null; hour: number; setHour: (h: number) => void; playing: boolean; setPlaying: (p: boolean) => void; scenario: RainScenario;
}) {
  if (!forecast || forecast.times.length === 0) return null;
  const t = forecast.times[hour] ?? forecast.times[0];
  const when = new Date(`${t}:00+05:30`);
  return (
    <div className="rain-timeline">
      <button className="btn icon" onClick={() => setPlaying(!playing)} aria-label={playing ? 'Pause rain animation' : 'Play rain animation'}>
        {playing ? <Pause size={15} /> : <Play size={15} />}
      </button>
      <CloudRainWind size={16} color="var(--teal)" aria-hidden />
      <input type="range" min={0} max={forecast.times.length - 1} value={hour} onChange={e => setHour(Number(e.target.value))} aria-label="Forecast hour" />
      <span className="mono rt-time">{when.toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} IST{scenario === 'x3' ? ' · ×3 stress test' : scenario === 'cyclone' ? ' · cyclone simulation' : ' · forecast'}</span>
    </div>
  );
}
