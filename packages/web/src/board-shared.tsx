import type { BoardBlocker, Stage } from '@rangefinder-dev/core/model';
import { type ReactNode, useEffect, useState } from 'react';
import type { ApiError } from './api';
import { LoadError } from './load';
import { stageLabel } from './stage-label';
import './boards.css';

/** CLAIM-2 comes before CLAIM-10, whatever the machine's locale. */
export const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function progressText({ total, teamDone }: { total: number; teamDone: number }): string {
  return total === 0 ? 'No tasks yet' : `${teamDone} of ${plural(total, 'task')} done`;
}

/** A stage inside a sentence: "2 in build, 1 ready". */
export function stageInWords(stage: Stage): string {
  if (stage === 'backlog') return 'in backlog';
  if (stage === 'handover') return 'in handover';
  return stageLabel(stage).toLowerCase();
}

/** What is in the way, in one line: the first blocker by name and the rest as a count. */
export function blockedText(
  blockers: readonly BoardBlocker[],
  count: number,
  sliceKey?: string,
): string | null {
  if (count === 0) return null;
  const first = blockers[0];
  if (!first) return 'Blocked';
  const more = count > 1 ? `, +${count - 1} more` : '';
  // When it is one of the slice's tasks that is stuck, say which: the card is the slice's.
  const what = sliceKey !== undefined && first.on !== sliceKey ? `${first.on} blocked by` : 'Blocked by';
  return `${what} ${first.key ? `${first.key} ` : ''}${first.title}${more}`;
}

/** The thin bar on a card. Its name is the words, so nothing is said by its length alone. */
export function ProgressBar({ progress }: { progress: { total: number; teamDone: number } }) {
  const share = progress.total === 0 ? 0 : Math.min(1, progress.teamDone / progress.total);
  return (
    <div className="board-progress" role="img" aria-label={progressText(progress)}>
      <div className="board-progress-done" style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}

/** A view of the board that could not be loaded. Each view fails on its own. */
export function BoardLoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  if (error.status === 404) {
    // The module is off: there is nothing to retry, and nothing has gone wrong.
    return <p className="muted">The boards are not switched on for this deployment.</p>;
  }
  return <LoadError error={error} onRetry={onRetry} />;
}

/**
 * Something wider than the page that scrolls sideways inside itself, so the page never does.
 * Focusable and named, so a keyboard can scroll it.
 */
export function ScrollRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; this groups columns
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard
    <div className="board-scroll" role="group" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

const NARROW = '(max-width: 640px)';

/** Whether the screen is as narrow as a phone's. False where the browser cannot say. */
export function useNarrow(): boolean {
  const ask = () => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null);
  const [narrow, setNarrow] = useState(() => ask()?.matches ?? false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once; the listener follows changes
  useEffect(() => {
    const media = ask();
    if (!media) return;
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  return narrow;
}
