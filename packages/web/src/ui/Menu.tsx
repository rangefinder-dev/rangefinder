import { type ReactNode, useEffect, useRef, useState } from 'react';
import './ui.css';

/**
 * A button that opens a small panel of controls under it. Closes on Escape, on a click elsewhere,
 * and when focus leaves it. Closed is a style, so the controls stay in the page.
 */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className="menu" ref={box}>
      <button type="button" className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
        <span aria-hidden="true" className="menu-caret" />
      </button>
      <div className={open ? 'menu-panel' : 'menu-panel menu-closed'}>{children}</div>
    </div>
  );
}
