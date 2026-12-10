import { LifeBuoy, MessageSquareText, Radar, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import './portal.css';

export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

export function Logo() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden><rect width="32" height="32" rx="7" fill="#21272A" /><path d="M7 23 L13 9 L19 19 L25 11" fill="none" stroke="#3DDBD9" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /><circle cx="25" cy="11" r="3" fill="#F4B860" /></svg>
  );
}

export function Shell({ active, title, children }: { active: 'citizen' | 'driver'; title: string; children: ReactNode }) {
  const online = useOnline();
  useEffect(() => { document.title = title; }, [title]);
  return (
    <div className="portal">
      <a className="skip-link" href="#portal-main" onClick={e => { e.preventDefault(); document.getElementById('portal-main')?.focus(); }}>Skip to main content</a>
      <header className="p-top">
        <a className="p-brand" href="#/request"><Logo /><span><b>RELAY</b><small>Flood relief network</small></span></a>
        <nav className="p-nav" aria-label="Views">
          <a href="#/request" aria-current={active === 'citizen' ? 'page' : undefined}><LifeBuoy size={16} aria-hidden />Request help</a>
          <a href="#overview" title="Coordinator console"><Radar size={16} aria-hidden />Console</a>
          <a href="#/driver" aria-current={active === 'driver' ? 'page' : undefined}><MessageSquareText size={16} aria-hidden />Driver SMS</a>
        </nav>
        <span className={`p-net ${online ? 'on' : 'off'}`} role="status">
          {online ? <Wifi size={14} aria-hidden /> : <WifiOff size={14} aria-hidden />}{online ? 'Online' : 'Offline · SMS works'}
        </span>
      </header>
      <div className="p-danger" role="note"><b>In immediate danger?</b> Call <a href="tel:112">112</a> first. This page is a RELAY demonstration and does not replace emergency services.</div>
      <main id="portal-main" tabIndex={-1} className="p-main">{children}</main>
      <footer className="p-foot">
        RELAY · simulation for PromptWars. Requests stay on this device and reach the coordinator console open in this browser; in the field this bridge is an SMS gateway.
        Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>.
      </footer>
    </div>
  );
}
