import type { BoardBlocker, Stage } from '@rangefinder-dev/core/model';
import { type ReactNode, useEffect, useState } from 'react';
import type { ApiError } from './api';
import { LoadError } from './load';
import { useModules } from './modules';
import { stageLabel } from './stage-label';
import './boards.css';

/** CLAIM-2 comes before CLAIM-10, whatever the machine's locale. */
export const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * How far a slice's tasks are. `released` is for a slice that has gone out: if it has no tasks then
 * none were recorded, and "yet" would promise some.
 */
export function progressText(
  { total, teamDone }: { total: number; teamDone: number },
  released = false,
): string {
  if (total === 0) return released ? 'No tasks recorded' : 'No tasks yet';
  return `${teamDone} of ${plural(total, 'task')} done`;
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
export function ProgressBar({
  progress,
  released = false,
}: {
  progress: { total: number; teamDone: number };
  /** The slice has gone out: see `progressText`. */
  released?: boolean;
}) {
  const share = progress.total === 0 ? 0 : Math.min(1, progress.teamDone / progress.total);
  return (
    <div className="board-progress" role="img" aria-label={progressText(progress, released)}>
      <div className="board-progress-done" style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}

/** A view of the board that could not be loaded. Each view fails on its own. */
export function BoardLoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const modules = useModules();
  if (error.status === 404) {
    if (modules?.boardSummary) {
      // The server itself said the boards are on, so they are not off: it does not have this one.
      // That is a page newer than the server it is talking to (or the other way round).
      return (
        <div className="notice notice-error" role="alert">
          <p>
            The page and the server are different versions: the server does not have this board. Reload the
            page; if it still says this, the server needs to be rebuilt and restarted.
          </p>
          <button
            type="button"
            className="button"
            onClick={() => {
              onRetry();
              // The button is about to disappear; keep keyboard focus on the page instead of losing it.
              document.querySelector<HTMLElement>('main')?.focus();
            }}
          >
            Retry
          </button>
        </div>
      );
    }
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
