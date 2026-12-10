import { CloudRainWind, MapPin, Pause, Play, Radar, Zap } from 'lucide-react';
import { affectedStates, type Forecast, type Hotspot, type RainScenario } from '../weather/india';

const CAT_CLASS = ['normal', 'en_route', 'high', 'critical', 'critical'];

export function IndiaPanel({ forecast, error, spots, scenario, setScenario, onFocus, onOpenTheatre }: {
  forecast: Forecast | null;
  error: string;
  spots: Hotspot[];
  scenario: RainScenario;
  setScenario: (s: RainScenario) => void;
  onFocus: (s: Hotspot) => void;
  onOpenTheatre: () => void;
}) {
  const states = affectedStates(spots);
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
            {states.map(s => <button key={s.state} className={`pill ${CAT_CLASS[s.category.level]}`} onClick={() => onFocus(s)}>{s.state}</button>)}
          </div>
          <div className="ip-label" style={{ marginTop: 10 }}>Hotspots · rain next 24 h / 48 h</div>
          <ol className="list ip-list">
            {spots.slice(0, 8).map(s => (
              <li key={s.name}>
                <button className="ip-spot" onClick={() => onFocus(s)}>
                  <span className="ip-city"><MapPin size={12} />{s.name}<small>{s.state}</small></span>
                  <span className="mono ip-mm">{Math.round(s.next24)} / {Math.round(s.next48)} mm</span>
                  <span className={`pill ${CAT_CLASS[Math.max(0, s.category.level)]}`}>{s.category.label}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      <button className="btn primary ip-cta" onClick={onOpenTheatre}><Zap size={15} />Open Bengaluru East theatre</button>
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
