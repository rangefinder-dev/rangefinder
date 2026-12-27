import { type ReactNode, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import './ui.css';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const focusablesIn = (root: HTMLElement): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.getAttribute('aria-hidden') !== 'true' && !element.hasAttribute('inert'),
  );

/**
 * A modal dialog for a question that must be answered before anything else is done (a destructive
 * act). While it is open:
 * - it is a `dialog` with its own name (`title`) and, where given, a description (`describedBy`);
 * - focus moves into it (to the first field or button, or the dialog itself when there is none) and
 *   Tab and Shift+Tab stay inside it;
 * - the rest of the page is inert, so neither the keyboard, a screen reader nor a click reaches it;
 * - Escape, or a click outside, asks to close it (`onClose`), unless `busy`: an act that is under
 *   way cannot be cancelled by closing the dialog;
 * - closing puts focus back on what had it before (the button that opened it), when that is still there.
 */
export function ModalDialog({
  title,
  onClose,
  children,
  describedBy,
  busy = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** The id of text inside `children` that says what the dialog is about. */
  describedBy?: string;
  /** An act is under way: Escape and a click outside do nothing. */
  busy?: boolean;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const latest = useRef({ onClose, busy });
  latest.current = { onClose, busy };

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Everything else on the page is made inert while this is open.
    const host = element.closest('[data-modal-host]');
    const made: HTMLElement[] = [];
    for (const child of [...document.body.children]) {
      if (child === host || !(child instanceof HTMLElement) || child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      made.push(child);
    }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    (focusablesIn(element)[0] ?? element).focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!latest.current.busy) latest.current.onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const inside = focusablesIn(element);
      const first = inside[0];
      const last = inside[inside.length - 1];
      if (!first || !last) {
        event.preventDefault();
        element.focus();
        return;
      }
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === element)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (!element.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    // A press that began on the backdrop itself (not a drag that ended there) asks to close.
    const shade = backdrop.current;
    const onPress = (event: MouseEvent) => {
      if (event.target === shade && !latest.current.busy) latest.current.onClose();
    };
    shade?.addEventListener('mousedown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      shade?.removeEventListener('mousedown', onPress);
      for (const child of made) child.removeAttribute('inert');
      document.body.style.overflow = overflow;
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return createPortal(
    <div className="modal-backdrop" data-modal-host="" ref={backdrop}>
      <div
        ref={dialog}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        tabIndex={-1}
      >
        <h2 id={titleId} className="modal-title">
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}
