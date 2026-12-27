import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from './api';
import {
  type CheckSection,
  CheckSectionResponseSchema,
  CheckSectionsResponseSchema,
  type CheckSymptomsResponse,
  CheckSymptomsResponseSchema,
} from './check-contract';
import { errorMessage, LoadError, Loading, useLoad, usePageTitle } from './load';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * Setup check: what "rangefinder check" says, for an admin who has no terminal. Each integration
 * is tried on its own, so one that is slow does not hold up the rest, and each has its own "Check
 * now". Everything is read-only. The agent is never sent a prompt from here, because that costs
 * money: the command line has a flag for it.
 */

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function read<T>(path: string, schema: Parser<T>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code =
      typeof answer === 'object' && answer !== null && 'error' in answer && typeof answer.error === 'string'
        ? answer.error
        : 'unknown';
    throw new ApiError(response.status, code);
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

type Attempt<T> = { status: 'running' } | { status: 'done'; data: T } | { status: 'failed'; error: ApiError };

/** One thing to try, again whenever `run` is called. A later answer replaces an earlier one only if it is the latest asked for. */
function useAttempt<T>(ask: () => Promise<T>): { attempt: Attempt<T>; run: () => void } {
  const [attempt, setAttempt] = useState<Attempt<T>>({ status: 'running' });
  const latest = useRef(0);
  const run = useCallback(() => {
    const mine = ++latest.current;
    setAttempt((shown) => (shown.status === 'done' ? shown : { status: 'running' }));
    ask().then(
      (data) => {
        if (mine === latest.current) setAttempt({ status: 'done', data });
      },
      (error: unknown) => {
        if (mine === latest.current) {
          setAttempt({
            status: 'failed',
            error: error instanceof ApiError ? error : new ApiError(0, 'network'),
          });
        }
      },
    );
  }, [ask]);
  return { attempt, run };
}

const STATUS_WORDS: Record<CheckSection['status'], string> = {
  ok: 'Working',
  problem: 'Needs attention',
  'not configured': 'Not set up',
};

function SectionCard({
  name,
  title,
  generation,
  onResult,
}: {
  name: string;
  title: string;
  generation: number;
  onResult: (name: string, status: CheckSection['status'] | null) => void;
}) {
  const ask = useCallback(
    () => read(`/api/check/section/${encodeURIComponent(name)}`, CheckSectionResponseSchema),
    [name],
  );
  const { attempt, run } = useAttempt(ask);
  // Once on arrival, and again whenever "Check everything again" is pressed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` is the signal to ask again
  useEffect(() => run(), [run, generation]);
  useEffect(() => {
    onResult(
      name,
      attempt.status === 'done'
        ? attempt.data.section.status
        : attempt.status === 'failed'
          ? 'problem'
          : null,
    );
  }, [attempt, name, onResult]);
  const shown = attempt.status === 'done' ? attempt.data.section : null;
  return (
    <Panel title={title}>
      <div className="check-head">
        {attempt.status === 'running' && <Loading>{`Checking the ${title.toLowerCase()}`}</Loading>}
        {shown && <strong>{STATUS_WORDS[shown.status]}</strong>}
        {attempt.status === 'failed' && <strong>Could not be checked</strong>}{' '}
        <button type="button" className="button" aria-label={`Check now: ${title}`} onClick={run}>
          Check now
        </button>
      </div>
      {attempt.status === 'failed' && (
        <p className="notice notice-error" role="alert">
          {errorMessage(attempt.error)}. Try again with Check now.
        </p>
      )}
      {shown && (
        <>
          {shown.problems.length > 0 && (
            <ul aria-label={`Problems: ${title}`}>
              {shown.problems.map((problem) => (
                <li key={`${problem.message}|${problem.fix}`}>
                  <p>{problem.message}</p>
                  <p>
                    <strong>Fix:</strong> {problem.fix}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {shown.lines.length > 0 && (
            <ul className="muted" aria-label={`What was found: ${title}`}>
              {shown.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}

function SymptomsCard() {
  const ask = useCallback(() => read('/api/check/symptoms', CheckSymptomsResponseSchema), []);
  const { attempt, run } = useAttempt<CheckSymptomsResponse>(ask);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, on arrival
  useEffect(() => run(), []);
  const data = attempt.status === 'done' ? attempt.data : null;
  return (
    <Panel title="Symptoms seen in your data">
      <div className="check-head">
        {attempt.status === 'running' && <Loading>Reading the symptoms</Loading>}{' '}
        <button type="button" className="button" aria-label="Check now: Symptoms" onClick={run}>
          Check now
        </button>
      </div>
      {attempt.status === 'failed' && (
        <p className="notice notice-error" role="alert">
          {errorMessage(attempt.error)}. Try again with Check now.
        </p>
      )}
      {data && data.symptoms === null && (
        <p className="muted">
          The board is switched off here (modules.boardSummary), so there is nothing to read.
        </p>
      )}
      {data?.symptoms && (
        <>
          <ul aria-label="Symptoms">
            {data.symptoms.rows.map((row) => (
              <li key={row.id}>
                {row.label}: {row.says}
              </li>
            ))}
          </ul>
          <p className="muted">{data.symptoms.note}</p>
        </>
      )}
      {data?.warnings.map((warning) => (
        <p key={warning} className="muted">
          {warning}
        </p>
      ))}
    </Panel>
  );
}

export function CheckPage() {
  usePageTitle('Setup check');
  const load = useCallback(() => read('/api/check/sections', CheckSectionsResponseSchema), []);
  const { state, retry } = useLoad(load);
  const [generation, setGeneration] = useState(0);
  const [results, setResults] = useState<Record<string, CheckSection['status'] | null>>({});
  const onResult = useCallback((name: string, status: CheckSection['status'] | null) => {
    setResults((now) => (now[name] === status ? now : { ...now, [name]: status }));
  }, []);

  if (state.status === 'loading') {
    return (
      <section className="page">
        <PageHeader title="Setup check" />
        <Loading>Loading the setup check</Loading>
      </section>
    );
  }
  if (state.status === 'failed') {
    return (
      <section className="page">
        <PageHeader title="Setup check" />
        {state.error.code === 'not_admin' || state.error.status === 403 ? (
          <p className="notice">
            Only an admin can run the setup check. Admins are listed in the config file.
          </p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        )}
      </section>
    );
  }
  const sections = state.data.sections;
  const problems = sections.filter((one) => results[one.name] === 'problem').length;
  const waiting = sections.filter(
    (one) => results[one.name] === undefined || results[one.name] === null,
  ).length;
  return (
    <section className="page">
      <PageHeader
        title="Setup check"
        actions={
          <>
            <button type="button" className="button" onClick={() => setGeneration((n) => n + 1)}>
              Check everything again
            </button>{' '}
            <a className="button" href="/api/diagnostics" download="rangefinder-diagnostics.json">
              Download diagnostics
            </a>
          </>
        }
      />
      <p className="muted">
        Tries each integration the config names, reading only, and says what works. Nothing is written to
        Jira, GitHub or anywhere else. Settings are on the <Link to="/settings">Settings</Link> page.
      </p>
      <p role="status">
        {waiting > 0
          ? 'Checking.'
          : problems === 0
            ? 'Everything that is set up is working.'
            : `${problems} ${problems === 1 ? 'part needs' : 'parts need'} attention.`}
      </p>
      {sections.map((one) => (
        <SectionCard
          key={one.name}
          name={one.name}
          title={one.title}
          generation={generation}
          onResult={onResult}
        />
      ))}
      <SymptomsCard />
      <p className="muted">
        If something here differs from what you expected, "Download diagnostics" gives a file to send:
        versions, the shape of the config, these results and the last few errors. Secrets and addresses are
        taken out; read it before you send it.
      </p>
      <p className="muted">
        Whether the agent answers is not tried here, because that sends it a prompt and costs money. At a
        terminal, "rangefinder check --agent" tries it.
      </p>
    </section>
  );
}
