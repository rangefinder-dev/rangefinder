import type { ReactNode } from 'react';
import './ui.css';

/** The top of a page: its one heading, and what can be done from it, level with each other. */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <h1>{title}</h1>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
