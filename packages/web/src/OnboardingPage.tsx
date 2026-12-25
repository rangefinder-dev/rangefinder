import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { errorMessage, LoadError, Loading, useLoad, usePageTitle } from './load';
import {
  type OnboardingResponse,
  OnboardingResponseSchema,
  type OnboardingStep,
} from './onboarding-contract';
import { PageHeader } from './ui/PageHeader';

/**
 * The first-run checklist, for an admin of a new deployment: each step says what it is for, whether
 * the settings show it is in place, and links to where it is done. What is shown is worked out
 * from the settings in use. The only thing this page writes is the setting that puts it away.
 */

const SETTING = '/api/settings/onboarding.dismissed';

async function send(method: 'GET' | 'PUT' | 'DELETE', path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...(method === 'GET'
        ? {}
        : { method, body: method === 'PUT' ? JSON.stringify({ value: true }) : undefined }),
      headers: {
        accept: 'application/json',
        ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      },
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (method !== 'GET') forgetAfterWrite();
  if (!response.ok) {
    const code =
      typeof answer === 'object' && answer !== null && 'error' in answer && typeof answer.error === 'string'
        ? answer.error
        : 'unknown';
    throw new ApiError(response.status, code);
  }
  return answer;
}

async function read(): Promise<OnboardingResponse> {
  const parsed = OnboardingResponseSchema.safeParse(await send('GET', '/api/onboarding'));
  if (!parsed.success) throw new ApiError(200, 'bad_response');
  return parsed.data;
}

const STATE_WORDS: Record<OnboardingStep['state'], string> = {
  done: 'Done',
  todo: 'Not done',
  blocked: 'Not yet possible',
  run: 'To run',
};

const WHERE_WORDS: Record<OnboardingStep['where'], string> = {
  file: 'Set in the config file',
  app: 'Set here, by an admin',
  check: 'A check to run',
};

function whyNotSaved(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong in the page.';
  if (error.code === 'no_store') return 'There is no store, so this cannot be saved here.';
  if (error.code === 'not_admin') return 'Only an admin can do this.';
  return `${errorMessage(error)}.`;
}

export function OnboardingPage({ onDismissedChange }: { onDismissedChange?: (dismissed: boolean) => void }) {
  usePageTitle('First-run checklist');
  const load = useCallback(read, []);
  const { state, retry } = useLoad(load);
  /** Set once the person has put the list away or brought it back, until the page next reads it. */
  const [changed, setChanged] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  if (state.status === 'loading') {
    return (
      <section className="page">
        <PageHeader title="First-run checklist" />
        <Loading>Loading the checklist</Loading>
      </section>
    );
  }
  if (state.status === 'failed') {
    return (
      <section className="page">
        <PageHeader title="First-run checklist" />
        {state.error.code === 'not_admin' || state.error.status === 403 ? (
          <p className="notice">Only an admin can see this list. Admins are listed in the config file.</p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        )}
      </section>
    );
  }

  const { steps, done, total, canDismiss } = state.data;
  const dismissed = changed ?? state.data.dismissed;
  const change = async (away: boolean) => {
    setProblem(null);
    setBusy(true);
    try {
      await send(away ? 'PUT' : 'DELETE', SETTING);
      setChanged(away);
      onDismissedChange?.(away);
      heading.current?.focus();
    } catch (error) {
      setProblem(whyNotSaved(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <PageHeader title="First-run checklist" />
      <p>
        These are the steps to get this Rangefinder working with your own Jira, GitHub and Confluence. Each
        step links to where it is done. The marks below are read from the settings now in use, so they update
        when you come back. Nothing here changes anything in Jira or GitHub.
      </p>
      <p role="status">
        {done} of {total} required steps done.
        {dismissed ? ' This list has been put away.' : ''}
      </p>
      <ol className="onboarding-steps" aria-label="Steps">
        {steps.map((step) => (
          <li key={step.id} className="panel">
            <h2>
              {step.title}
              {step.optional ? ' (optional)' : ''}
            </h2>
            <p>
              <strong>{STATE_WORDS[step.state]}.</strong> {step.note}
            </p>
            <p className="muted">{step.why}</p>
            <p className="muted">{WHERE_WORDS[step.where]}.</p>
            <p>
              <Link to={step.link.to}>{step.link.label}</Link>
            </p>
          </li>
        ))}
      </ol>
      <h2 ref={heading} tabIndex={-1}>
        Put this list away
      </h2>
      {canDismiss ? (
        <p>
          {dismissed
            ? 'The list is put away: it is no longer offered in the menu or on the home page. You can still open it from Settings.'
            : 'When you are done, put the list away. It is then no longer offered in the menu or on the home page, for anyone. You can still open it from Settings.'}{' '}
          <button
            type="button"
            className="button"
            aria-disabled={busy}
            onClick={() => !busy && void change(!dismissed)}
          >
            {dismissed ? 'Offer the list again' : 'Put this list away'}
          </button>
        </p>
      ) : (
        <p className="muted">
          This list cannot be put away here, because no store is configured. It is only offered where it can
          be.
        </p>
      )}
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </section>
  );
}
