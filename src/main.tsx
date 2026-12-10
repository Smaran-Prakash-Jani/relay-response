import { StrictMode, Suspense, lazy, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/chivo/400.css';
import '@fontsource/chivo/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import App from './App';

// Three views share one origin and talk over a local bridge:
//   #/request, #/track/<code>  public relief request and tracking (citizen)
//   #/driver                   driver SMS job decoder
//   anything else              the coordinator console
const Citizen = lazy(() => import('./portals/Citizen'));
const Driver = lazy(() => import('./portals/Driver'));

const subscribe = (fn: () => void) => { window.addEventListener('hashchange', fn); return () => window.removeEventListener('hashchange', fn); };
const getHash = () => location.hash;

function Root() {
  const hash = useSyncExternalStore(subscribe, getHash);
  const portal = hash.startsWith('#/request') || hash.startsWith('#/track') ? 'citizen' : hash.startsWith('#/driver') ? 'driver' : null;
  if (!portal) return <App />;
  return (
    <Suspense fallback={<div className="loading">Loading…</div>}>
      {portal === 'citizen' ? <Citizen hash={hash} /> : <Driver />}
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
