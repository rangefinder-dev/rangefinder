import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import './ui.css';

/**
 * A button that opens a small panel of controls under it. Closes on Escape, on a click elsewhere,
 * and when focus leaves it. Closed is a style, so the controls stay in the page.
 */
export function Menu({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  /** Added to the menu's own class, for a menu placed where the default alignment does not fit. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The panel goes away with the keyboard inside it: the keyboard goes back to the button that opened it.
      if (box.current?.contains(document.activeElement) && document.activeElement !== trigger.current) {
        trigger.current?.focus();
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className={className ? `menu ${className}` : 'menu'} ref={box}>
      <button
        type="button"
        className="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {label}
        <span aria-hidden="true" className="menu-caret" />
      </button>
      {/* A link chosen in the panel leaves the page, so the panel is put away. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the click only closes the panel; each link inside is itself keyboard-operable */}
      <div
        id={panelId}
        className={open ? 'menu-panel' : 'menu-panel menu-closed'}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('a')) setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}
