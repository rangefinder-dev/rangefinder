import type { ReactNode } from 'react';
import { useId } from 'react';
import './ui.css';

/** A bordered block of a page. With a title it is a named region. */
export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={title ? id : undefined}>
      {title && <h2 id={id}>{title}</h2>}
      {children}
    </section>
  );
}
