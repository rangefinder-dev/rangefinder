import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';

/**
 * Jobs for one slice's plan: run the plan check's model pass, or start a draft, leave, and come back
 * for the answer. A job is a run that goes on in the server whether or not this page stays open.
 * What a job finds is advice and text for a person to read: nothing here changes the plan.
 */

export const JobViewSchema = z.object({
  id: z.string(),
  kind: z.string(),
  subject: z.string(),
  state: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  requestedBy: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  cancelRequested: z.boolean(),
  reason: z.string().nullable(),
  hasResult: z.boolean(),
});
export type JobView = z.infer<typeof JobViewSchema>;

const ListSchema = z.object({
  available: z.boolean(),
  leftToday: z.number().nullable().optional(),
  jobs: z.array(JobViewSchema),
});

const ResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('plan-model-pass'),
    planHash: z.string(),
    rulesFound: z.number(),
    findings: z.array(z.object({ code: z.string(), message: z.string(), taskId: z.string().optional() })),
    notices: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('plan-draft'),
    plan: z.string(),
    draftedBy: z.string(),
    repos: z.array(z.string()),
    tookMs: z.number(),
    notices: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('document-check'),
    name: z.string(),
    title: z.string(),
    status: z.enum(['matches', 'proposals', 'record']),
    edits: z.array(z.object({ find: z.string(), replace: z.string(), why: z.string() })),
    omissions: z.array(z.string()).default([]),
    note: z.string().default(''),
    left: z.number(),
    diff: z.string(),
    posted: z.union([z.object({ on: z.string() }), z.object({ why: z.string() })]),
  }),
  z.object({
    kind: z.literal('solution-design-draft'),
    design: z.string(),
    basis: z.array(z.string()),
    notices: z.array(z.string()),
  }),
]);
export type JobResultView = z.infer<typeof ResultSchema>;
const DetailSchema = JobViewSchema.extend({ result: ResultSchema.nullable() });

type Sent<T> = { ok: true; data: T } | { ok: false; reason: string };

export async function sendJobs<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<Sent<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, reason: 'Rangefinder could not be reached.' };
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const { reason } = (answer ?? {}) as { reason?: unknown };
    return {
      ok: false,
      reason: typeof reason === 'string' ? reason.slice(0, 600) : 'That could not be done just now.',
    };
  }
  const parsed = schema.safeParse(answer);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, reason: 'The page and the server are different versions: rebuild, restart and reload.' };
}

export const KIND_WORDS: Record<string, string> = {
  'plan-model-pass': 'Model pass on the plan check',
  'plan-draft': 'Draft of a plan',
  'document-check': 'Document check',
  'solution-design-draft': 'Draft of a solution design',
};
const STATE_WORDS: Record<JobView['state'], string> = {
  queued: 'Waiting to start',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
export const isActive = (job: JobView) => job.state === 'queued' || job.state === 'running';
export const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');

function CopyDraft({ text }: { text: string }) {
  const [said, setSaid] = useState<string | null>(null);
  return (
    <p>
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setSaid('Copied.'),
            () => setSaid('Could not copy: select the text above by hand.'),
          )
        }
      >
        Copy the draft
      </button>{' '}
      <span role="status">{said}</span>
    </p>
  );
}

/** What one finished job found, fetched when it is opened and shown as text. */
export function JobResultBody({ id }: { id: string }) {
  const [got, setGot] = useState<Sent<z.infer<typeof DetailSchema>> | null>(null);
  useEffect(() => {
    let live = true;
    void sendJobs(`/api/jobs/${encodeURIComponent(id)}`, DetailSchema).then((r) => {
      if (live) setGot(r);
    });
    return () => {
      live = false;
    };
  }, [id]);
  if (!got) return <p className="muted">Loading</p>;
  if (!got.ok)
    return (
      <p role="alert" className="field-error">
        {got.reason}
      </p>
    );
  const result = got.data.result;
  if (!result) return <p className="muted">It kept nothing to show.</p>;
  if (result.kind === 'plan-model-pass') {
    return (
      <div>
        {result.findings.length === 0 ? (
          <p>The model raised nothing the rules had not.</p>
        ) : (
          <ul>
            {result.findings.map((f) => (
              <li key={`${f.code}-${f.taskId ?? ''}-${f.message}`}>
                [model] {f.code}
                {f.taskId ? ` (${f.taskId})` : ''}: <LinkedText text={f.message} />
              </li>
            ))}
          </ul>
        )}
        {result.notices.map((n) => (
          <p key={n} className="muted">
            {n}
          </p>
        ))}
        <p className="muted">
          This is advice from a model, for the plan as it was when the job started. It changes nothing, and it
          does not stop the plan being approved.
        </p>
      </div>
    );
  }
  if (result.kind === 'plan-draft') {
    return (
      <div>
        <p className="muted">
          Drafted by {result.draftedBy}. Read it, then copy what you want into the plan box. It was not put
          there for you.
        </p>
        <textarea readOnly aria-label="The draft" rows={12} value={result.plan} />
        <CopyDraft text={result.plan} />
        {result.notices.map((n) => (
          <p key={n} className="muted">
            {n}
          </p>
        ))}
      </div>
    );
  }
  if (result.kind === 'solution-design-draft') {
    return (
      <div>
        <p className="muted">
          A first draft from a model, for you to read and rewrite. It is kept only here: it was not put on the
          ticket or in any document. Copy what you want into your design document.
        </p>
        <textarea readOnly aria-label="The draft design" rows={16} value={result.design} />
        <CopyDraft text={result.design} />
        <p className="muted">What the model was given:</p>
        <ul>
          {result.basis.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {result.notices.map((n) => (
          <p key={n} className="muted">
            {n}
          </p>
        ))}
      </div>
    );
  }
  return (
    <div>
      <p>
        {result.status === 'record'
          ? `${result.title} is a record: it is not corrected. ${result.note}`
          : result.status === 'matches'
            ? `${result.title} matches the code as far as the check could tell.`
            : `${result.title}: ${result.edits.length} suggested ${result.edits.length === 1 ? 'change' : 'changes'}.`}
      </p>
      {result.diff && <pre>{result.diff}</pre>}
      {result.omissions.length > 0 && (
        <>
          <p className="muted">Left out of the document, told to you and not proposed as a change:</p>
          <ul>
            {result.omissions.map((o) => (
              <li key={o}>{o}</li>
            ))}
          </ul>
        </>
      )}
      <p className="muted">
        {'on' in result.posted
          ? `Left as a note on ${result.posted.on}.`
          : `Not posted: ${result.posted.why}`}{' '}
        This is a suggestion. Nothing was changed: a person applies it.
      </p>
    </div>
  );
}

/** One job in a list: what it is, where it stands, a cancel while it is active, and its result when done. */
export function JobRow({
  job,
  onCancel,
  busy,
}: {
  job: JobView;
  onCancel: (id: string) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <strong>{KIND_WORDS[job.kind] ?? job.kind}</strong> on {job.subject}: {STATE_WORDS[job.state]}
      {job.cancelRequested && isActive(job) ? ' (cancel asked for)' : ''}.{' '}
      <span className="muted">
        {job.requestedBy ? `Started by ${job.requestedBy}` : 'Started by the schedule'}, {when(job.createdAt)}
        .
      </span>
      {job.reason && <p className="muted">{job.reason}</p>}{' '}
      {isActive(job) && !job.cancelRequested && (
        <button type="button" className="button" disabled={busy} onClick={() => onCancel(job.id)}>
          Cancel
        </button>
      )}
      {job.hasResult && (
        <button type="button" className="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide what it found' : 'Show what it found'}
        </button>
      )}
      {open && <JobResultBody id={job.id} />}
    </li>
  );
}

export function SliceJobs({
  sliceKey,
  hasPlan,
  planHash,
}: {
  sliceKey: string;
  hasPlan: boolean;
  /** Changes when the plan does, so a job about an older plan is not mistaken for this one's. */
  planHash: string | null;
}) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/jobs`;
  const [state, setState] = useState<z.infer<typeof ListSchema> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    const got = await sendJobs(base, ListSchema);
    if (got.ok) setState(got.data);
  }, [base]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new plan is a reason to ask again
  useEffect(() => {
    void load();
  }, [load, planHash]);

  const anyActive = state?.jobs.some(isActive) ?? false;
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  if (!state) return null;

  const start = async (kind: 'plan-model-pass' | 'plan-draft' | 'solution-design-draft') => {
    setBusy(true);
    setFailure(null);
    const got = await sendJobs('/api/jobs', JobViewSchema, { kind, slice: sliceKey });
    forgetAfterWrite();
    if (!got.ok) setFailure(got.reason);
    await load();
    setBusy(false);
  };
  const cancel = async (id: string) => {
    setBusy(true);
    setFailure(null);
    const got = await sendJobs(`/api/jobs/${encodeURIComponent(id)}/cancel`, JobViewSchema, {});
    if (!got.ok) setFailure(got.reason);
    await load();
    setBusy(false);
  };

  return (
    <section aria-label="Runs that go on in the background">
      <h3>Runs in the background</h3>
      {state.available ? (
        <p>
          {hasPlan && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void start('plan-model-pass')}
            >
              Run the model pass
            </button>
          )}{' '}
          <button type="button" className="button" disabled={busy} onClick={() => void start('plan-draft')}>
            Start a draft and see it later
          </button>{' '}
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void start('solution-design-draft')}
          >
            Draft a solution design
          </button>{' '}
          <span className="muted">
            A run goes on in the server if you close this page: come back and it will be listed here.
            {typeof state.leftToday === 'number' &&
              ` You may start ${state.leftToday} more ${state.leftToday === 1 ? 'run' : 'runs'} today.`}
          </span>
        </p>
      ) : (
        <p className="muted">Runs in the background need a store, and this server has none.</p>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {state.jobs.length > 0 && (
        <ul>
          {state.jobs.map((job) => (
            <JobRow key={job.id} job={job} onCancel={(id) => void cancel(id)} busy={busy} />
          ))}
        </ul>
      )}
    </section>
  );
}
