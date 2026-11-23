import {
  PlanContextResponseSchema,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  PlanDraftResponseSchema,
  type PlanPageResponse,
  PlanPageResponseSchema,
} from '@rangefinder-dev/core/model';
import { useCallback, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { errorMessage, Loading, TableRegion, useLoad } from './load';
import { useModules } from './modules';

type Stored = NonNullable<PlanPageResponse['plan']>;

/** A refusal that explains itself carries its reason; everything else gets the usual words. */
class PlanError extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
  ) {
    super(status, code);
  }
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const call = (path: string, body?: unknown): Promise<PlanPageResponse> =>
  request(path, PlanPageResponseSchema, body);

async function request<T>(path: string, schema: Parser<T>, body?: unknown): Promise<T> {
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
    throw new ApiError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  // Something may have been written: what other pages hold about this slice may now be wrong.
  if (body !== undefined) forgetAfterWrite();
  if (!response.ok) {
    const { error, reason } = (answer ?? {}) as { error?: unknown; reason?: unknown };
    throw new PlanError(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 2_000) : null,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong';
  if (error.code === 'bad_plan') {
    return `That is not a plan: ${error instanceof PlanError && error.reason ? error.reason : 'no plan was found in it'}`;
  }
  if (error.code === 'plan_too_long') {
    return 'That plan is too long to keep on the ticket: a plan this size wants splitting';
  }
  if (error.code === 'approval_not_recorded') {
    return 'The tasks were created, but the approval could not be recorded on the ticket. Approve again.';
  }
  if (error.code === 'plan_changed')
    return 'The plan has changed since you opened it. Read it again before approving.';
  if (error.code === 'plan_not_for_slice') {
    return `This plan cannot be approved: ${error instanceof PlanError && error.reason ? error.reason : 'it does not match the slice as it is now'}`;
  }
  if (error.code === 'writes_off') return 'Writing to the tracker is switched off for this deployment.';
  if (error.code === 'no_plan') return 'There is no plan on the slice to approve.';
  if (DRAFT_CODES.has(error.code)) {
    // Each of these comes with a sentence the server fixed itself: none of it is an agent's words.
    return error instanceof PlanError && error.reason ? error.reason : 'A plan could not be drafted.';
  }
  return errorMessage(error);
}

const DRAFT_CODES = new Set([
  'draft_not_configured',
  'agent_cannot_explore',
  'no_checkout',
  'checkout_missing',
  'draft_running',
  'draft_busy',
  'draft_failed',
]);

const SEVERITY = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const ORDER = ['high', 'medium', 'low'] as const;

function routeText(route: Stored['routes'][number] | undefined): string {
  if (!route) return 'Not worked out';
  return route.review === 'second-reviewer'
    ? `High: needs a second reviewer (${route.reasons.join(', ')})`
    : 'Low: the driver reviews';
}

/** What a running draft is doing, in words: which agent, reading which repos. */
function draftingWords(draft: PlanDraftAvailability): string {
  const repos = draft.repos.join(', ');
  const which = draft.allCheckouts
    ? `every configured checkout, since no task names a repo yet (${repos})`
    : repos;
  return `Drafting with ${draft.agent ?? 'the agent'}: reading ${which}. This can take a few minutes.`;
}

type Drafting =
  | { step: 'idle' }
  /** The box holds something: asked before a draft is even started. */
  | { step: 'confirming' }
  | { step: 'running' }
  /** The draft came back, but the box was changed while it ran: it waits to be let in. */
  | { step: 'waiting'; draft: PlanDraftResponse }
  | { step: 'failed'; why: string };

function SubmitPlan({
  onSubmit,
  replacing,
  draft,
  draftPath,
}: {
  onSubmit: (text: string) => Promise<void>;
  replacing: boolean;
  /** Present when a plan may be drafted into this box. */
  draft?: PlanDraftAvailability | undefined;
  draftPath: string;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<Drafting>({ step: 'idle' });
  /** The draft now in the box, untouched since it arrived. Any edit, or keeping it, ends this. */
  const [inBox, setInBox] = useState<PlanDraftResponse | null>(null);
  /** What the box holds now, for a draft that returns later to compare against. */
  const latest = useRef(text);
  latest.current = text;
  const id = useId();
  const canDraft = draft?.available === true;

  const place = (arrived: PlanDraftResponse) => {
    setText(arrived.plan);
    setInBox(arrived);
    setDrafting({ step: 'idle' });
  };
  const startDraft = async () => {
    const before = latest.current;
    setDrafting({ step: 'running' });
    setInBox(null);
    try {
      const arrived = await request(draftPath, PlanDraftResponseSchema, {});
      // The box was confirmed as replaceable when the draft was asked for. Anything typed since
      // was not: the draft waits, and the person chooses.
      if (latest.current === before) place(arrived);
      else setDrafting({ step: 'waiting', draft: arrived });
    } catch (error) {
      setDrafting({ step: 'failed', why: explain(error) });
    }
  };
  const running = drafting.step === 'running';
  /** While a draft runs, or a question about one is open, another cannot be started. */
  const unavailable = running || drafting.step === 'confirming' || drafting.step === 'waiting';

  return (
    <form
      className="decision"
      onSubmit={async (event) => {
        event.preventDefault();
        if (text.trim() === '') return;
        setBusy(true);
        setFailure(null);
        try {
          await onSubmit(text);
          setText('');
          setInBox(null);
        } catch (error) {
          setFailure(explain(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {canDraft && (
        <p>
          <button
            type="button"
            className={unavailable ? 'button is-unavailable' : 'button'}
            // Not the disabled attribute: a button that disables itself under the person's finger
            // drops the focus to the top of the page. This way it is announced as unavailable, does
            // nothing, and their place is kept.
            aria-disabled={unavailable}
            onClick={() => {
              if (unavailable) return;
              if (text.trim() === '') void startDraft();
              else setDrafting({ step: 'confirming' });
            }}
          >
            Draft a plan
          </button>{' '}
          <span className="muted">
            Your agent{draft.agent ? ` (${draft.agent})` : ''} reads the checked-out repos on this machine,
            read-only, and writes a draft into the box below. Nothing is kept until you keep it.
          </span>
        </p>
      )}
      {drafting.step === 'confirming' && (
        <p className="notice notice-warning">
          This replaces what is in the box with a new draft. What is there now will be lost.{' '}
          <button type="button" className="button" onClick={() => void startDraft()}>
            Yes, replace it with a draft
          </button>{' '}
          <button type="button" className="button" onClick={() => setDrafting({ step: 'idle' })}>
            Cancel
          </button>
        </p>
      )}
      {/* Always there, so that what appears in it is announced, and politely: focus stays where it is. */}
      <p role="status" className={running || drafting.step === 'waiting' ? 'notice' : undefined}>
        {running && draft && draftingWords(draft)}
        {drafting.step === 'waiting' && (
          <>
            The draft from {drafting.draft.draftedBy} is ready, but the box has changed since you asked for
            it. Putting the draft in replaces what is in the box.{' '}
            <button type="button" className="button" onClick={() => place(drafting.draft)}>
              Replace what is in the box with the draft
            </button>{' '}
            <button type="button" className="button" onClick={() => setDrafting({ step: 'idle' })}>
              Discard the draft
            </button>
          </>
        )}
      </p>
      {drafting.step === 'failed' && (
        <p role="alert" className="field-error">
          {drafting.why}{' '}
          <button type="button" className="button" onClick={() => void startDraft()}>
            Retry
          </button>
        </p>
      )}
      {inBox && (
        <div className="notice notice-warning">
          <p>
            {`Drafted by ${inBox.draftedBy}. Not checked, not kept. Read it and change it before you check it.`}
          </p>
          {inBox.notices.length > 0 && (
            <ul>
              {inBox.notices.map((notice) => (
                <li key={notice}>
                  <LinkedText text={notice} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <label htmlFor={id}>Your agent's reply, or the plan itself</label>
      <textarea
        id={id}
        rows={inBox ? 16 : 6}
        value={text}
        maxLength={200_000}
        onChange={(event) => {
          setText(event.target.value);
          setInBox(null);
        }}
      />
      <button type="submit" className="button" disabled={busy}>
        {replacing ? 'Replace the plan on the slice' : 'Keep this plan on the slice'}
      </button>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </form>
  );
}

/**
 * Said once when a plan cannot be drafted here: why, where to set it up, and the pack to give an
 * agent of one's own instead.
 */
function DraftUnavailable({ reason, contextPath }: { reason: string; contextPath: string }) {
  const [state, setState] = useState<
    | { step: 'idle' | 'working' | 'copied' }
    | { step: 'shown'; text: string }
    | { step: 'failed'; why: string }
  >({ step: 'idle' });
  const [notices, setNotices] = useState<string[]>([]);
  const packId = useId();
  const copy = async () => {
    setState({ step: 'working' });
    try {
      const pack = await request(contextPath, PlanContextResponseSchema);
      setNotices(pack.notices);
      try {
        await navigator.clipboard.writeText(pack.text);
        setState({ step: 'copied' });
      } catch {
        // No clipboard here (an address that is not https, or permission refused): show it instead.
        setState({ step: 'shown', text: pack.text });
      }
    } catch (error) {
      setState({ step: 'failed', why: explain(error) });
    }
  };
  return (
    <div>
      <p className="muted">
        {reason} <code>docs/plan-check.md</code> says how to set it up. Until then, give the context pack to
        your own agent and paste its reply here.
      </p>
      <p>
        <button type="button" className="button" disabled={state.step === 'working'} onClick={copy}>
          Copy the context pack
        </button>{' '}
        <span role="status">
          {state.step === 'copied' && 'Copied. Give it to your agent, then paste its reply in the box.'}
          {state.step === 'shown' && 'It could not be copied for you. It is below: select it and copy it.'}
        </span>
      </p>
      {state.step === 'failed' && (
        <p role="alert" className="field-error">
          {state.why}
        </p>
      )}
      {state.step === 'shown' && (
        <div className="decision">
          <label htmlFor={packId}>The context pack</label>
          <textarea id={packId} rows={8} readOnly value={state.text} />
        </div>
      )}
      {notices.length > 0 && (state.step === 'copied' || state.step === 'shown') && (
        <ul className="muted">
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Approval({
  stored,
  canWrite,
  onApprove,
}: {
  stored: Stored;
  canWrite: boolean;
  onApprove: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { approval, plan } = stored;

  if (approval?.current) return <p className="notice">Approved by {approval.by ?? 'someone'}.</p>;
  return (
    <div>
      {approval && (
        <p className="notice notice-warning">
          {approval.by ?? 'Someone'} approved an earlier version. This plan has changed since, so that
          approval does not cover it.
        </p>
      )}
      {canWrite &&
        (confirming ? (
          <p>
            Approving creates its {plan.tasks.length} {plan.tasks.length === 1 ? 'task' : 'tasks'} in the
            tracker and records that you approved this version. A task already there for the same task id is
            left as it is.{' '}
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setFailure(null);
                try {
                  await onApprove();
                } catch (error) {
                  setFailure(explain(error));
                } finally {
                  setBusy(false);
                  setConfirming(false);
                }
              }}
            >
              Yes, approve and create the tasks
            </button>{' '}
            <button type="button" className="button" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </p>
        ) : (
          <p>
            <button type="button" className="button" onClick={() => setConfirming(true)}>
              Approve this plan
            </button>
          </p>
        ))}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </div>
  );
}

function StoredPlan({ stored }: { stored: Stored }) {
  const { plan } = stored;
  const findings = [...stored.findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const challengeId = useId();
  return (
    <>
      <p className="muted">
        {stored.submittedBy ? `Submitted by ${stored.submittedBy}. ` : ''}Version{' '}
        <code>{stored.hash.slice(0, 12)}</code>
      </p>
      <h3>Approach</h3>
      <p className="finding-body">
        <LinkedText text={plan.approach} />
      </p>

      <h3 id={challengeId}>What to challenge</h3>
      {findings.length === 0 ? (
        <p className="muted">The rules found nothing to challenge. That is not the same as a good plan.</p>
      ) : (
        <ul aria-labelledby={challengeId}>
          {findings.map((finding) => (
            <li key={`${finding.code}:${finding.taskId ?? ''}:${finding.exampleId ?? ''}:${finding.message}`}>
              <strong>{SEVERITY[finding.severity]}:</strong> <LinkedText text={finding.message} />
            </li>
          ))}
        </ul>
      )}

      <h3>Tasks</h3>
      <TableRegion label="Tasks in the plan">
        <table aria-label="Tasks in the plan">
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Repo</th>
              <th scope="col">Serves</th>
              <th scope="col">Merges dark</th>
              <th scope="col">Risk and review</th>
            </tr>
          </thead>
          <tbody>
            {plan.tasks.map((task) => (
              <tr key={task.id}>
                <td>
                  <span className="key">{task.id}</span> <LinkedText text={task.title} />
                  <div className="muted">
                    <LinkedText text={task.changes} />
                  </div>
                </td>
                <td>{task.repo}</td>
                <td>{task.examples.join(', ') || 'No example'}</td>
                <td>{task.mergesDark ? 'Yes' : 'No'}</td>
                <td>{routeText(stored.routes.find((route) => route.taskId === task.id))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>

      <p>
        <strong>Flag:</strong>{' '}
        {plan.flag ? <LinkedText text={`${plan.flag.name}. ${plan.flag.description}`} /> : 'None named'}
      </p>
      {plan.openQuestions.length > 0 && (
        <>
          <h3>Open questions for the product owner</h3>
          <ul>
            {plan.openQuestions.map((question) => (
              <li key={question}>
                <LinkedText text={question} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/**
 * A slice's plan beside its check. The plan is kept on the slice's ticket; the check is worked out
 * afresh each time, against the slice as it is now. Approving is one person's explicit act.
 */
export function SlicePlan({ sliceKey }: { sliceKey: string }) {
  const on = useModules()?.plan === true;
  if (!on) return null;
  return <PlanSection sliceKey={sliceKey} />;
}

function PlanSection({ sliceKey }: { sliceKey: string }) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/plan`;
  const load = useCallback(() => call(base), [base]);
  const { state, retry } = useLoad(load);
  const [fresh, setFresh] = useState<PlanPageResponse | null>(null);
  const [replacing, setReplacing] = useState(false);
  const data = fresh ?? (state.status === 'loaded' ? state.data : null);
  // With an approved plan in force the box is no place for a draft: nothing about drafting is offered.
  const approved = data?.plan?.approval?.current === true;
  const draft = data && !approved ? data.draft : undefined;
  const contextPath = `/api/slices/${encodeURIComponent(sliceKey)}/context`;

  return (
    <section>
      <h2>Plan</h2>
      {state.status === 'loading' && <Loading>Loading the plan</Loading>}
      {state.status === 'failed' && !fresh && (
        <p className="muted">
          {errorMessage(state.error)}{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {data && (
        <>
          {!data.canWrite && (
            <p className="muted">
              Writing to the tracker is switched off, so a plan cannot be kept or approved here. Use{' '}
              <code>rangefinder plan check</code> to check one.
            </p>
          )}
          {data.notices.length > 0 && (
            <ul role="status" className="notice">
              {data.notices.map((notice) => (
                <li key={notice}>
                  <LinkedText text={notice} />
                </li>
              ))}
            </ul>
          )}
          {draft && !draft.available && draft.reason && (
            <DraftUnavailable reason={draft.reason} contextPath={contextPath} />
          )}
          {data.plan ? (
            <>
              <StoredPlan stored={data.plan} />
              <Approval
                stored={data.plan}
                canWrite={data.canWrite}
                onApprove={async () => setFresh(await call(`${base}/approve`, { hash: data.plan?.hash }))}
              />
              {data.canWrite &&
                (replacing ? (
                  <SubmitPlan
                    replacing
                    draft={draft}
                    draftPath={`${base}/draft`}
                    onSubmit={async (text) => {
                      setFresh(await call(base, { text }));
                      setReplacing(false);
                    }}
                  />
                ) : (
                  <p>
                    <button type="button" className="button" onClick={() => setReplacing(true)}>
                      Replace with a new plan
                    </button>
                  </p>
                ))}
            </>
          ) : (
            <>
              <p className="notice">No plan has been kept on this slice yet.</p>
              {data.canWrite && (
                <SubmitPlan
                  replacing={false}
                  draft={draft}
                  draftPath={`${base}/draft`}
                  onSubmit={async (text) => setFresh(await call(base, { text }))}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
