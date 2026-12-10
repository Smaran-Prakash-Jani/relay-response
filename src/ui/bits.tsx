// Small motion components modelled on React Bits patterns (Count Up, Split Text,
// Spotlight Card, Animated List), written for this app and reduced-motion aware.
import { animate, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export function CountUp({ value, decimals = 0, suffix = '' }: { value: number; decimals?: number; suffix?: string }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reduce) { from.current = value; return; }
    const controls = animate(from.current, value, {
      duration: 0.9,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: v => setShown(v),
    });
    from.current = value;
    return () => controls.stop();
  }, [value, reduce]);
  return <span>{(reduce ? value : shown).toLocaleString('en-IN', { maximumFractionDigits: decimals, minimumFractionDigits: decimals })}{suffix}</span>;
}

export function SplitText({ text, className, delay = 0 }: { text: string; className?: string; delay?: number }) {
  const reduce = useReducedMotion();
  if (reduce) return <span className={className}>{text}</span>;
  let index = 0;
  return (
    <span className={className} aria-label={text}>
      {text.split(/(\s+)/).map((word, w) => (
        <span key={w} className="split-word" aria-hidden>
          {[...word].map(ch => {
            const i = index++;
            return (
              <motion.span
                key={i}
                className="split-char"
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: delay + i * 0.025, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
              >
                {ch}
              </motion.span>
            );
          })}
        </span>
      ))}
    </span>
  );
}

export function SpotlightCard({ children, className = '', style, as = 'section', label }: { children: ReactNode; className?: string; style?: CSSProperties; as?: 'section' | 'div'; label?: string }) {
  const ref = useRef<HTMLElement>(null);
  const onMove = (e: React.MouseEvent) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  };
  const Tag = as as 'section';
  return <Tag ref={ref as React.RefObject<HTMLElement & HTMLDivElement>} aria-label={label} className={`card spotlight ${className}`} style={style} onMouseMove={onMove}>{children}</Tag>;
}

/** Newest-first list whose new rows scale and fade in. */
export function AnimatedItem({ children, className, index }: { children: ReactNode; className?: string; index: number }) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      className={className}
      initial={reduce ? false : { opacity: 0, scale: 0.92, y: -8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.35, delay: reduce ? 0 : Math.min(index, 6) * 0.04, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.li>
  );
}
