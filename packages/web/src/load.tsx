import type { Stage, TrackerProblem } from '@rangefinder-dev/core/model';
import { type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { AdminContext } from './admin-context';
import { ApiError } from './api';
import { askingAfresh, inHand, useCacheStatus } from './cache';
import { LinkedText } from './LinkedText';
import { stageLabel } from './stage-label';

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'loaded'; data: T }
  | { status: 'failed'; error: ApiError };

/**
 * Runs `load` on mount and whenever it changes; `retry` runs it again, from the server.
 * What this tab already holds is shown at once, with no loading state. When the person asks for
 * everything again (Refresh), what is shown stays in view until the new answer arrives.
 */
export function useLoad<T>(load: () => Promise<T>): { state: LoadState<T>; retry: () => void } {
  // Asked for while drawing, so that an answer already in hand is in the first frame.
  const begun = useRef<{ load: () => Promise<T>; promise: Promise<T> } | null>(null);
  const [state, setState] = useState<LoadState<T>>(() => {
    const promise = load();
    begun.current = { load, promise };
    const held = inHand(promise);
    return held ? { status: 'loaded', data: held.data } : { status: 'loading' };
  });
  const [attempt, setAttempt] = useState(0);
  const { refreshes } = useCacheStatus();
  const last = useRef({ attempt, refreshes });

  useEffect(() => {
    let current = true;
    const retried = attempt !== last.current.attempt;
    const refreshed = refreshes !== last.current.refreshes;
    last.current = { attempt, refreshes };
    const first = begun.current;
    begun.current = null;
    const promise =
      first && first.load === load && !retried && !refreshed
        ? first.promise
        : retried
          ? askingAfresh(load)
          : load();
    const held = inHand(promise);
    if (held) setState({ status: 'loaded', data: held.data });
    // On Refresh what is shown stays until it is replaced; otherwise the page says it is loading.
    else setState((shown) => (refreshed && shown.status === 'loaded' ? shown : { status: 'loading' }));
    promise.then(
      (data) => {
        if (current) setState({ status: 'loaded', data });
      },
      (error: unknown) => {
        if (current) {
          setState({
            status: 'failed',
            error: error instanceof ApiError ? error : new ApiError(0, 'unknown'),
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [load, attempt, refreshes]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}

/** What went wrong, in words that point at the right system. */
export function errorMessage(error: ApiError): string {
  if (error.status === 0) return 'Rangefinder could not be reached';
  if (error.code === 'bad_response') {
    // The answer arrived but is not the shape this page knows: one of the two is older than the other.
    return 'The page and the server are different versions: rebuild, restart and reload';
  }
  if (error.code === 'tracker_scope_rejected') {
    return 'The tracker refused the query. The likely cause is the clause in tracker.scope.jql in the config';
  }
  // On a server that serves several organisations: said in words, not as "something went wrong".
  if (error.code === 'rate_limited' || error.status === 429) {
    return 'Too many requests just now. Wait a minute, then try again';
  }
  if (error.code === 'tenant_suspended')
    return 'This organisation is suspended. Ask whoever runs the platform';
  if (error.code === 'tenant_pending')
    return 'This organisation is waiting for a platform administrator to approve it';
  if (error.code === 'tracker_unavailable') return 'The tracker could not be reached';
  if (error.code === 'source-control_unavailable') return 'Source control could not be reached';
  if (error.code === 'agent_unavailable') return 'The agent that runs the model could not be reached';
  if (error.code === 'record_full') {
    return 'There is no room on the pull request for another decision with a note this long: shorten it';
  }
  if (error.code === 'reason_needed')
    return 'Say why: a finding is never dismissed or kept as a comment without a reason';
  if (error.code === 'too_large') return 'That is too large to send';
  if (error.code === 'pull_request_not_found') return 'That pull request was not found';
  if (error.code === 'no_review') return 'There is no review on the pull request to decide on: run it first';
  if (error.code === 'finding_not_found') return 'That finding is no longer in the review: reload the page';
  return 'Something went wrong';
}

/**
 * Where to look next when something Rangefinder reads from could not be reached, or Rangefinder
 * itself could not: the Setup check says which part failed and what to fix. Only an admin has it, so
 * everyone else is told to ask one. Null for any other failure, which has no such place to look.
 */
export function errorHelp(error: ApiError, admin: boolean): string | null {
  if (error.status === 0) {
    return 'The Setup check cannot be reached either while the server is not answering: check that it is running, then try again.';
  }
  const unreached =
    error.code === 'tracker_unavailable' ||
    error.code === 'source-control_unavailable' ||
    error.code === 'agent_unavailable';
  if (!unreached) return null;
  return admin
    ? 'Open Setup check in the menu to see which part failed and what to fix. Running "rangefinder diagnostics" on the server shows the same, with the last errors.'
    : 'An admin can find out why: the Setup check, in their menu, says which part failed and what to fix.';
}

/** The help for a failure, beside the words that name it; nothing where there is none. */
export function ErrorHelp({ error }: { error: ApiError }) {
  const admin = useContext(AdminContext);
  const help = errorHelp(error, admin);
  return help ? <span className="muted">{help}</span> : null;
}

/** Sets the browser tab's title while the page is shown. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} - Rangefinder`;
  }, [title]);
}

export function Loading({ children }: { children: string }) {
  return (
    <p className="muted" role="status">
      {children}
    </p>
  );
}

/** A table that can scroll sideways on a narrow screen: focusable and named, so a keyboard can scroll it. */
export function TableRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard
    <section className="table-wrap" aria-label={label} tabIndex={0}>
      {children}
    </section>
  );
}

/** Where the keyboard goes after Retry unless a caller says otherwise: the page's main region. */
const pageMain = (): HTMLElement | null => document.querySelector<HTMLElement>('main');

export function LoadError({
  error,
  onRetry,
  focusAfterRetry = pageMain,
}: {
  error: ApiError;
  onRetry: () => void;
  /** The element to focus once Retry is pressed: something that stays, near what failed. */
  focusAfterRetry?: () => HTMLElement | null;
}) {
  return (
    <div className="notice notice-error" role="alert">
      <p>
        {errorMessage(error)} <ErrorHelp error={error} />
      </p>
      <button
        type="button"
        className="button"
        onClick={() => {
          onRetry();
          // The button is about to disappear; keep keyboard focus on the page instead of losing it.
          focusAfterRetry()?.focus();
        }}
      >
        Retry
      </button>
    </div>
  );
}

export function StagePill({ stage }: { stage: Stage }) {
  return <span className="pill">{stageLabel(stage)}</span>;
}

/** What the tracker says is hidden or cut short. A view that is missing work must say so. */
export function Problems({
  problems,
  headingLevel = 2,
}: {
  problems: TrackerProblem[];
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  // Its own id: the Team board and the summary beside it can each be incomplete at once.
  const headingId = useId();
  if (problems.length === 0) return null;
  return (
    <section className="notice notice-warning" aria-labelledby={headingId}>
      <Heading id={headingId}>This view is incomplete</Heading>
      <ul>
        {problems.map((problem) => (
          <li key={`${problem.code}:${problem.message}`}>
            <LinkedText text={problem.message} />
          </li>
        ))}
      </ul>
    </section>
  );
}
