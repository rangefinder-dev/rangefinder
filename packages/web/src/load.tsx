import type { Stage } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from './api';
import { stageLabel } from './stage-label';

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'loaded'; data: T }
  | { status: 'failed'; error: ApiError };

/** Runs `load` on mount and whenever it changes; `retry` runs it again. */
export function useLoad<T>(load: () => Promise<T>): { state: LoadState<T>; retry: () => void } {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the retry trigger
  useEffect(() => {
    let current = true;
    setState({ status: 'loading' });
    load().then(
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
  }, [load, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}

export function isTrackerUnreachable(error: ApiError): boolean {
  return error.code === 'tracker_unavailable' || error.status === 0;
}

export function LoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="notice notice-error" role="alert">
      <p>{isTrackerUnreachable(error) ? 'The tracker could not be reached' : 'Something went wrong'}</p>
      <button type="button" className="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function StagePill({ stage }: { stage: Stage }) {
  return <span className="pill">{stageLabel(stage)}</span>;
}
