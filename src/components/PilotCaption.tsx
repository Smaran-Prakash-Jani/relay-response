import { X } from 'lucide-react';
import type { Caption } from '../hooks/useAutopilot';

/** Caption bar for the Autopilot, announced politely to screen readers. */
export function PilotCaption({ caption, onStop }: { caption: Caption; onStop: () => void }) {
  return (
    <div className="pilot" role="status" aria-live="polite">
      <span className="pilot-step mono">{caption.step}/{caption.total}</span>
      <div className="pilot-body"><b>{caption.title}</b><span>{caption.text}</span></div>
      <div className="pilot-dots" aria-hidden>{Array.from({ length: caption.total }, (_, i) => <i key={i} className={i < caption.step ? 'on' : ''} />)}</div>
      <button className="btn icon" onClick={onStop} aria-label="Stop autopilot" title="Stop autopilot"><X size={14} /></button>
    </div>
  );
}
