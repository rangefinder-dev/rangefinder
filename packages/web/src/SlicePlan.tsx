import {
  hasVisibleCharacter,
  looksLikeGroup,
  MAX_NO_REVIEWER_WHY,
  MAX_REVIEWER_NAME,
  type PlanCheckResponse,
  PlanCheckResponseSchema,
  PlanContextResponseSchema,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  PlanDraftResponseSchema,
  type PlanPageResponse,
  PlanPageResponseSchema,
  type PlanReviewerSuggestions,
  PlanReviewerSuggestionsSchema,
  routeSaid,
} from '@rangefinder-dev/core/model';
import { useCallback, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { ErrorHelp, errorMessage, Loading, TableRegion, useLoad } from './load';
import { useModules } from './modules';
import { SliceJobs } from './SliceJobs';
import { PackCheck } from './SlicePlanPackCheck';
import { SecondOpinion } from './SlicePlanSecondOpinion';
import { heedNotice, shownHeaders } from './slice-shown';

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
        ...(body === undefined ? {} : { 'content-type': 'application/json', ...shownHeaders(path) }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  heedNotice(response);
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

const REVIEWER_CODES = new Set([
  'reviewer_reason_needed',
  'reviewer_for_unknown_task',
  'reviewer_is_group',
  'second_reviewer_same',
  'second_reviewer_needs_first',
]);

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
  if (error.code === 'plan_changed') {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'The plan has changed since you opened it. Read it again before approving.';
  }
  if (error.code === 'placement_changed') {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'Where the tasks would go has changed since this page was read. Nothing was created and nothing was approved: read the page again.';
  }
  if (error.code === 'tasks_not_all_created' || error.code === 'not_a_story') {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'Not every task could be created, and the approval was not recorded. Approve again: a task already created is never created twice.';
  }
  if (error.code === 'plan_not_approved') {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'This plan is not approved, so its tasks cannot be created yet.';
  }
  if (error.code === 'grouping_changed') {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'The stories of this slice changed after this page was read. Nothing was written: read the page again.';
  }
  if (error.code === 'plan_not_for_slice') {
    return `This plan cannot be approved: ${error instanceof PlanError && error.reason ? error.reason : 'it does not match the slice as it is now'}`;
  }
  if (REVIEWER_CODES.has(error.code)) {
    return error instanceof PlanError && error.reason
      ? error.reason
      : 'A high-risk task has no named reviewer. Name one, or say in a line why nobody is named: with either, the plan is approved.';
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
  'checkout_unsafe',
  'draft_cancelled',
  'draft_running',
  'draft_busy',
  'draft_failed',
  // Drafting on the server.
  'draft_person_running',
  'server_draft_model_not_set',
  'server_draft_secret_missing',
  'server_draft_host_not_allowed',
  'server_draft_repo_not_allowed',
  'server_draft_no_repos',
  'server_draft_clone_failed',
  'server_draft_repo_too_big',
  'server_draft_model_failed',
  'server_draft_limits_reached',
  'server_draft_daily_limit',
]);

const SEVERITY = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const ORDER = ['high', 'medium', 'low'] as const;

function routeText(route: Stored['routes'][number] | undefined): string {
  if (!route) return 'Not worked out';
  return routeSaid(route);
}

/** What a running draft is doing, in words: which agent, reading which repos. */
function draftingWords(draft: PlanDraftAvailability): string {
  const repos = draft.repos.join(', ');
  if (draft.server) {
    return `Drafting with ${draft.agent ?? 'the model'}: the server is reading ${repos}, and sending what the model asks to read to ${draft.server.modelHost ?? 'the model API'}. This can take a few minutes.`;
  }
  const which = draft.allCheckouts
    ? `every configured checkout, since no task names a repo yet (${repos})`
    : repos;
  return `Drafting with ${draft.agent ?? 'the agent'}: reading ${which}. This can take a few minutes.`;
}

/** How fresh the server's copy of a repo is, in words. The time is the server's, in UTC, to the minute. */
function copyAge(fetchedAt: string | null): string {
  return fetchedAt === null
    ? 'the server has no copy yet, and will clone it first'
    : `the server's copy was last fetched ${fetchedAt.slice(0, 16).replace('T', ' ')} UTC, and is fetched again first if that is more than a few minutes ago`;
}

/**
 * What pressing the button will do, said before it is pressed, and no more than is known. "Read-only"
 * is said only of a preset, whose command Rangefinder keeps; a command written out in the config is
 * the word of whoever wrote it. Neither is proof that the agent reads nothing else, so the person is
 * told to read what comes back.
 */
function draftingTerms(draft: PlanDraftAvailability): string {
  if (draft.server) {
    // Drafting on the server: no agent is started. What matters to the person pressing is which
    // repos are read and that their contents leave for the model's provider.
    const which = draft.server.listedOnly
      ? 'No task on this slice names a repo yet, so the repos an admin listed are read'
      : "The server reads its own copies of the repos this slice's tasks name";
    const left = draft.server.leftToday;
    const today =
      left === null
        ? ''
        : ` You can have ${left} more ${left === 1 ? 'plan' : 'plans'} drafted today; the count starts again at 00:00 UTC.`;
    return `${which}, through three read-only tools, and the file contents the model (${draft.agent ?? 'not named'}) asks for are sent to ${draft.server.modelHost ?? 'the model API'}. Read the draft before you keep it. The draft goes into the box below, and nothing is kept until you keep it.${today}`;
  }
  const agent = `Your agent${draft.agent ? ` (${draft.agent})` : ''}`;
  const repos = draft.allCheckouts
    ? `No task on this slice names a repo yet, so the agent is given every configured checkout: ${draft.repos.join(', ')}.`
    : `It is given the checked-out ${draft.repos.length === 1 ? 'copy' : 'copies'} of ${draft.repos.join(', ')}.`;
  const how =
    draft.readOnlyBy === 'preset'
      ? `${agent} runs on this machine with three read-only tools. ${repos} Whether it keeps its reading to those is not proven, so a draft can hold anything you can read on this machine: read the draft before you keep it.`
      : draft.readOnlyBy === 'config'
        ? `${agent} runs on this machine with the command written out in the config; whoever wrote the config vouches that it only reads. ${repos} A draft can hold anything you can read on this machine: read the draft before you keep it.`
        : `${agent} runs on this machine. ${repos} Read the draft before you keep it.`;
  return `${how} The draft goes into the box below, and nothing is kept until you keep it.`;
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
  canWrite,
  draft,
  draftPath,
  checkPath,
  contextPath,
  onDrafted,
  onLateDraft,
}: {
  onSubmit: (text: string) => Promise<void>;
  replacing: boolean;
  /** False where writing to the tracker is off: the plan can be drafted and checked, not kept. */
  canWrite: boolean;
  /** Absent when the box is no place for a draft: nothing about drafting is then offered or said. */
  draft?: PlanDraftAvailability | undefined;
  draftPath: string;
  checkPath: string;
  contextPath: string;
  /** A draft came back: something was recorded for the slice that other parts of the page show. */
  onDrafted?: (() => void) | undefined;
  /** A draft came back after a plan was kept from this box: it has nowhere to go, and that is said. */
  onLateDraft?: ((draft: PlanDraftResponse) => void) | undefined;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<Drafting>({ step: 'idle' });
  /** The draft now in the box, untouched since it arrived. Any edit, a check, or keeping it, ends this. */
  const [inBox, setInBox] = useState<PlanDraftResponse | null>(null);
  /** What the rules said of the text now in the box. Any edit ends this: it was said of other text. */
  const [checked, setChecked] = useState<PlanCheckResponse | null>(null);
  /** What the box holds now, for a draft that returns later to compare against. */
  const latest = useRef(text);
  latest.current = text;
  /** True once a plan has been kept from this box: a draft still on its way then has no box to go to. */
  const kept = useRef(false);
  const draftButton = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const canDraft = draft?.available === true;

  const place = (arrived: PlanDraftResponse) => {
    setText(arrived.plan);
    setInBox(arrived);
    setChecked(null);
    setDrafting({ step: 'idle' });
  };
  const startDraft = async () => {
    const before = latest.current;
    setDrafting({ step: 'running' });
    setInBox(null);
    try {
      const arrived = await request(draftPath, PlanDraftResponseSchema, {});
      onDrafted?.();
      // A plan was kept meanwhile and this box is gone: the draft is put nowhere, and that is said.
      if (kept.current) onLateDraft?.(arrived);
      // The box was confirmed as replaceable when the draft was asked for. Anything typed since
      // was not: the draft waits, and the person chooses.
      else if (latest.current === before) place(arrived);
      else setDrafting({ step: 'waiting', draft: arrived });
    } catch (error) {
      setDrafting({ step: 'failed', why: explain(error) });
    }
  };
  const running = drafting.step === 'running';
  /** While a draft runs, or a question about one is open, another cannot be started. */
  const unavailable = running || drafting.step === 'confirming' || drafting.step === 'waiting';
  /** The one way a draft is asked for, from the main button and from Retry: never over typed text unasked. */
  const askForDraft = () => {
    if (unavailable) return;
    if (latest.current.trim() === '') void startDraft();
    else setDrafting({ step: 'confirming' });
  };
  /**
   * A button that goes away when pressed would drop the focus to the top of the page. The button
   * that stays takes it, so the person is still where they were working.
   */
  const backToDraftButton = () => draftButton.current?.focus();

  return (
    <form
      className="decision"
      onSubmit={async (event) => {
        event.preventDefault();
        // aria-disabled keeps the submit button pressable, so a press while busy is turned away here.
        if (busy || text.trim() === '') return;
        setBusy(true);
        setFailure(null);
        try {
          if (canWrite) {
            // Before the page changes under it: a draft still running must find out it has no box.
            await onSubmit(text);
            kept.current = true;
            setText('');
          } else {
            setChecked(await request(checkPath, PlanCheckResponseSchema, { text }));
          }
          setInBox(null);
        } catch (error) {
          setFailure(explain(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {draft && !draft.available && draft.reason && (
        <DraftUnavailable
          reason={draft.reason}
          contextPath={contextPath}
          canAskModel={draft.agent !== null}
        />
      )}
      {canDraft && (
        <p>
          <button
            ref={draftButton}
            type="button"
            className={unavailable ? 'button is-unavailable' : 'button'}
            // Not the disabled attribute: a button that disables itself under the person's finger
            // drops the focus to the top of the page. This way it is announced as unavailable, does
            // nothing, and their place is kept.
            aria-disabled={unavailable}
            onClick={askForDraft}
          >
            Draft a plan
          </button>{' '}
          <span className="muted">{draftingTerms(draft)}</span>
        </p>
      )}
      {/* Before the agent is given the pack: the five lines of its check. Advice; drafting is never held back. */}
      {canDraft && drafting.step === 'idle' && (
        <PackCheck contextPath={contextPath} canAskModel={draft.agent !== null} />
      )}
      {canDraft && draft.server && (
        <ul className="muted" aria-label="Repos the server will read">
          {draft.server.repos.map((repo) => (
            <li key={repo.name}>
              {repo.name} (from {repo.from}
              {repo.ref ? `, at ${repo.ref}` : ''}): {copyAge(repo.fetchedAt)}
            </li>
          ))}
        </ul>
      )}
      {drafting.step === 'confirming' && (
        <p className="notice notice-warning">
          This replaces what is in the box with a new draft. What is there now will be lost.{' '}
          <button
            type="button"
            className="button"
            onClick={() => {
              backToDraftButton();
              void startDraft();
            }}
          >
            Yes, replace it with a draft
          </button>{' '}
          <button
            type="button"
            className="button"
            onClick={() => {
              backToDraftButton();
              setDrafting({ step: 'idle' });
            }}
          >
            Cancel
          </button>
        </p>
      )}
      {/* Always there, so that what appears in it is announced, and politely: focus stays where it
          is. Words only: a button in here would be read out as part of the announcement. */}
      <p role="status" className={running || drafting.step === 'waiting' ? 'notice' : undefined}>
        {running && draft && draftingWords(draft)}
        {drafting.step === 'waiting' &&
          `The draft from ${drafting.draft.draftedBy} is ready, but the box has changed since you asked for it. Putting the draft in replaces what is in the box.`}
      </p>
      {drafting.step === 'waiting' && (
        <p>
          <button
            type="button"
            className="button"
            onClick={() => {
              place(drafting.draft);
              // To the box the draft went into: that is what the person asked to see.
              boxRef.current?.focus();
            }}
          >
            Replace what is in the box with the draft
          </button>{' '}
          <button
            type="button"
            className="button"
            onClick={() => {
              backToDraftButton();
              setDrafting({ step: 'idle' });
            }}
          >
            Discard the draft
          </button>
        </p>
      )}
      {drafting.step === 'failed' && (
        <p role="alert" className="field-error">
          {drafting.why}{' '}
          <button
            type="button"
            className="button"
            onClick={() => {
              backToDraftButton();
              askForDraft();
            }}
          >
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
        ref={boxRef}
        id={id}
        rows={inBox ? 16 : 6}
        value={text}
        maxLength={200_000}
        onChange={(event) => {
          setText(event.target.value);
          setInBox(null);
          setChecked(null);
        }}
      />
      {canWrite ? (
        <button type="submit" className="button" aria-disabled={busy}>
          {replacing ? 'Replace the plan on the slice' : 'Keep this plan on the slice'}
        </button>
      ) : (
        <>
          <button type="submit" className="button" aria-disabled={busy}>
            Check this plan
          </button>
          {/* Where Keep would be. */}
          <p className="muted">
            Writing to the tracker is switched off here, so a plan cannot be kept on the slice or approved
            from this page. Drafting and checking write nothing, so they work as usual.
          </p>
        </>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {checked && (
        <section aria-label="The check of the plan in the box">
          <p className="notice">Checked, not kept. This is what the rules say of the plan in the box.</p>
          {checked.notices.length > 0 && (
            <ul className="muted">
              {checked.notices.map((notice) => (
                <li key={notice}>
                  <LinkedText text={notice} />
                </li>
              ))}
            </ul>
          )}
          <StoredPlan stored={checked.plan} />
        </section>
      )}
    </form>
  );
}

/**
 * Said once when a plan cannot be drafted here: why, where to set it up, and the pack to give an
 * agent of one's own instead. Only ever shown with the plan box, which it speaks of.
 */
function DraftUnavailable({
  reason,
  contextPath,
  canAskModel,
}: {
  reason: string;
  contextPath: string;
  canAskModel: boolean;
}) {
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
        your own agent and paste its reply in the box below.
      </p>
      <p>
        <button
          type="button"
          className="button"
          aria-disabled={state.step === 'working'}
          onClick={() => state.step !== 'working' && void copy()}
        >
          Copy the context pack
        </button>{' '}
        <span role="status">
          {state.step === 'copied' && 'Copied. Give it to your agent, then paste its reply in the box below.'}
          {state.step === 'shown' && 'It could not be copied for you. It is here: select it and copy it.'}
        </span>
      </p>
      {/* Before the pack is sent: the five lines of its check. Advice; copying is never held back. */}
      <PackCheck contextPath={contextPath} canAskModel={canAskModel} />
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

/**
 * What the person confirms for a slice shown from several stories: for each task of the plan, by
 * its id, the story it is to be created under, or null to leave it uncreated; which of those
 * stories they picked by hand; and which held-back tasks they asked for by name.
 */
interface PlacingSaid {
  placing: Record<string, string | null>;
  byHand?: string[];
  again?: string[];
}

/** Who the approving person names to review each task, and why a task is left with nobody. By task id. */
interface ReviewersSaid {
  reviewers?: Record<string, string>;
  noReviewer?: Record<string, string>;
  reviewerWhy?: Record<string, string>;
  secondReviewers?: Record<string, string>;
  reviewerOnePerson?: string[];
}

/** Only what was filled in, each trimmed: an empty box says nothing. */
function filled(given: Record<string, string>): Record<string, string> | undefined {
  const kept = Object.entries(given).flatMap(([id, words]) =>
    hasVisibleCharacter(words) ? [[id, words.trim()] as const] : [],
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * What an approval says of reviewers, from what is in the boxes: only for the medium and high
 * tasks of the plan shown, so a name left over from a plan since replaced, or one for a low
 * task, is never sent (the server refuses an approval that names a task the plan does not
 * have). A reason counts only for a task nobody is named for.
 */
export function reviewersToSend(
  routes: ReadonlyArray<{ taskId: string; risk: 'low' | 'medium' | 'high' }>,
  names: Record<string, string>,
  whys: Record<string, string>,
  becauses: Record<string, string> = {},
  seconds: Record<string, string> = {},
  ones: Record<string, boolean> = {},
): ReviewersSaid {
  const asked = new Set(routes.filter((route) => route.risk !== 'low').map((route) => route.taskId));
  const high = new Set(routes.filter((route) => route.risk === 'high').map((route) => route.taskId));
  const only = (given: Record<string, string>, among = asked) =>
    Object.fromEntries(Object.entries(given).filter(([id]) => among.has(id)));
  // A name that reads as a group is not sent as a name: the person is told, and says why nobody is named.
  // Unless the person says it is one person: a surname can read as a group.
  const isName = (id: string) =>
    hasVisibleCharacter(names[id]) && (ones[id] === true || !looksLikeGroup(names[id] ?? ''));
  const onePerson = [...asked].filter(
    (id) => ones[id] === true && isName(id) && looksLikeGroup(names[id] ?? ''),
  );
  const reviewers = filled(Object.fromEntries(Object.entries(only(names)).filter(([id]) => isName(id))));
  const noReviewer = filled(Object.fromEntries(Object.entries(only(whys)).filter(([id]) => !isName(id))));
  // A reason for a person and a second reviewer go only with a name; a second only for a high task.
  const reviewerWhy = filled(Object.fromEntries(Object.entries(only(becauses)).filter(([id]) => isName(id))));
  const secondReviewers = filled(
    Object.fromEntries(Object.entries(only(seconds, high)).filter(([id]) => isName(id))),
  );
  return {
    ...(reviewers ? { reviewers } : {}),
    ...(noReviewer ? { noReviewer } : {}),
    ...(reviewerWhy ? { reviewerWhy } : {}),
    ...(secondReviewers ? { secondReviewers } : {}),
    ...(onePerson.length > 0 ? { reviewerOnePerson: onePerson } : {}),
  };
}

/**
 * For the person approving: a reviewer for each medium and high task, named before the work
 * starts. Any name may be typed. Names of people who changed the task's files lately are
 * offered where source control is connected, and the page says so where it is not. A high task
 * left with nobody asks for a line saying why; the approval is never blocked.
 */

/**
 * A person's name from commit history where there is no account to name: as it is, but with no
 * brackets or "@" that a reader of the reviewer's name would take for an account.
 */
export function plainName(name: string): string {
  return name
    .replace(/\(([^()]*)\)/g, '[$1]')
    .replace(/(^|\s)@+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function ReviewersAsk({
  routes,
  suggestions,
  names,
  whys,
  becauses,
  seconds,
  ones,
  onName,
  onWhy,
  onBecause,
  onSecond,
  onOne,
}: {
  routes: Stored['routes'];
  suggestions: PlanReviewerSuggestions | 'loading' | 'failed';
  names: Record<string, string>;
  whys: Record<string, string>;
  becauses: Record<string, string>;
  seconds: Record<string, string>;
  ones: Record<string, boolean>;
  onName: (taskId: string, name: string) => void;
  onWhy: (taskId: string, why: string) => void;
  onBecause: (taskId: string, because: string) => void;
  onSecond: (taskId: string, name: string) => void;
  onOne: (taskId: string, one: boolean) => void;
}) {
  const id = useId();
  const asked = routes.filter((route) => route.risk !== 'low');
  if (asked.length === 0) return null;
  const known = typeof suggestions === 'object' ? suggestions : null;
  return (
    <fieldset>
      <legend>Who reviews each task</legend>
      <p className="muted">
        Name the person who will review each medium and high risk task, before the work starts: one person who
        knows that code, with a reason, and never a team or a group. You may type any name. A high risk task
        left with nobody needs a line saying why. Pick a suggestion, or type the person&apos;s account as
        &quot;Name (login)&quot; or &quot;@login&quot;, and the review page can check whether they are among a
        pull request&apos;s reviewers. A bare name cannot be checked: the review page will then only show
        both. {suggestions === 'loading' && 'Looking for who changed these files lately.'}
        {suggestions === 'failed' && 'Who changed these files lately could not be read. Type a name.'}
        {known && !known.connected && known.note}
        {known?.connected &&
          known.tasks.some((task) => task.suggestions.length > 0) &&
          'Suggested from who changed these files lately, by commits read.'}
      </p>
      {asked.map((route) => {
        const found = known?.tasks.find((task) => task.taskId === route.taskId);
        return (
          <div key={route.taskId} className="decision">
            <label htmlFor={`${id}-${route.taskId}-name`}>
              Reviewer for {route.taskId} ({route.risk} risk)
            </label>
            <input
              id={`${id}-${route.taskId}-name`}
              type="text"
              maxLength={MAX_REVIEWER_NAME}
              value={names[route.taskId] ?? ''}
              onChange={(event) => onName(route.taskId, event.target.value)}
            />
            {found && found.suggestions.length > 0 && (
              <span>
                {' '}
                {found.suggestions.map((person) => {
                  // A name from a code host that gives no account (GitLab) is shown and filled in as the
                  // name it is: a trailing "(Ops)" or an "@" in it must not be read back as somebody's login.
                  const name = person.login ? `${person.name} (${person.login})` : plainName(person.name);
                  return (
                    <button
                      key={name}
                      type="button"
                      className="button"
                      onClick={() => onName(route.taskId, name.slice(0, MAX_REVIEWER_NAME))}
                    >
                      {name}, {person.commits} of {found.commitsRead} commits read
                    </button>
                  );
                })}
              </span>
            )}
            {found?.note && <p className="muted">{found.note}</p>}
            {hasVisibleCharacter(names[route.taskId]) && looksLikeGroup(names[route.taskId] ?? '') && (
              <p className="muted">
                This reads as a team or a group. A reviewer is one person who knows that code.{' '}
                {ones[route.taskId] === true
                  ? 'You have said it is one person, so it is sent as the reviewer.'
                  : 'It is not sent as the reviewer unless you say it is one person.'}{' '}
                <label htmlFor={`${id}-${route.taskId}-one`}>
                  <input
                    id={`${id}-${route.taskId}-one`}
                    type="checkbox"
                    checked={ones[route.taskId] === true}
                    onChange={(event) => onOne(route.taskId, event.target.checked)}
                  />{' '}
                  This is one person ({route.taskId})
                </label>{' '}
                Or say why nobody is named.
              </p>
            )}
            {!(looksLikeGroup(names[route.taskId] ?? '') && ones[route.taskId] !== true) && (
              <>
                <label htmlFor={`${id}-${route.taskId}-because`}>Why this person for {route.taskId}</label>
                <input
                  id={`${id}-${route.taskId}-because`}
                  type="text"
                  maxLength={MAX_NO_REVIEWER_WHY}
                  value={becauses[route.taskId] ?? ''}
                  onChange={(event) => onBecause(route.taskId, event.target.value)}
                />
              </>
            )}
            {route.risk === 'high' &&
              !(looksLikeGroup(names[route.taskId] ?? '') && ones[route.taskId] !== true) && (
                <>
                  <label htmlFor={`${id}-${route.taskId}-second`}>
                    Second reviewer for {route.taskId} (may stay empty)
                  </label>
                  <input
                    id={`${id}-${route.taskId}-second`}
                    type="text"
                    maxLength={MAX_REVIEWER_NAME}
                    value={seconds[route.taskId] ?? ''}
                    onChange={(event) => onSecond(route.taskId, event.target.value)}
                  />
                </>
              )}
            {route.risk === 'high' &&
              (!hasVisibleCharacter(names[route.taskId]) ||
                (looksLikeGroup(names[route.taskId] ?? '') && ones[route.taskId] !== true)) && (
                <>
                  <label htmlFor={`${id}-${route.taskId}-why`}>Why nobody is named for {route.taskId}</label>
                  <input
                    id={`${id}-${route.taskId}-why`}
                    type="text"
                    maxLength={MAX_NO_REVIEWER_WHY}
                    value={whys[route.taskId] ?? ''}
                    onChange={(event) => onWhy(route.taskId, event.target.value)}
                  />
                </>
              )}
          </div>
        );
      })}
    </fieldset>
  );
}

/** How many high-tier tasks the plan has, and whether each has a named reviewer. In words; null with none. */
export function highTierRollup(stored: Pick<Stored, 'routes' | 'reviewers' | 'approval'>): string | null {
  const high = stored.routes.filter((route) => route.risk === 'high');
  if (high.length === 0) return null;
  const count = `${high.length} high-tier ${high.length === 1 ? 'task' : 'tasks'}.`;
  if (stored.approval?.current !== true) {
    return `${count} ${high.length === 1 ? 'A reviewer is named for it' : 'A reviewer is named for each'} when the plan is approved.`;
  }
  const said = high.map((route) => {
    const named = stored.reviewers?.find((one) => one.taskId === route.taskId);
    if (named?.name) return `${route.taskId} has a named reviewer: ${named.name}.`;
    if (named?.why) return `${route.taskId} has no named reviewer. The approver\u2019s reason: ${named.why}`;
    // Approved, and its approval says nothing of who reviews this task: a plan approved before
    // reviewers were named, or from somewhere that named none.
    return `${route.taskId} has no reviewer recorded: this plan was approved without one being named. Approve it again to record one.`;
  });
  return `${count} ${said.join(' ')}`;
}

/** The high-tier tasks of an approved plan whose approval records neither a reviewer nor a reason. */
const unrecorded = (stored: Pick<Stored, 'routes' | 'reviewers'>): Stored['routes'] =>
  stored.routes.filter((route) => {
    if (route.risk !== 'high') return false;
    const named = stored.reviewers?.find((one) => one.taskId === route.taskId);
    return !named?.name && !named?.why;
  });

/**
 * For a plan that is approved with no reviewer recorded for a high-tier task: approving it again
 * records one. Nothing is created twice by it, and no ticket is rewritten.
 */
function NameReviewersAgain({
  stored,
  onApprove,
  onSuggest,
}: {
  stored: Stored;
  onApprove: (said?: PlacingSaid, reviewers?: ReviewersSaid) => Promise<void>;
  onSuggest: () => Promise<PlanReviewerSuggestions>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [whys, setWhys] = useState<Record<string, string>>({});
  const [becauses, setBecauses] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<Record<string, string>>({});
  const [ones, setOnes] = useState<Record<string, boolean>>({});
  const [suggestions, setSuggestions] = useState<PlanReviewerSuggestions | 'loading' | 'failed'>('loading');
  if (unrecorded(stored).length === 0) return null;
  const begin = () => {
    setOpen(true);
    onSuggest().then(setSuggestions, () => setSuggestions('failed'));
  };
  const act = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await onApprove(undefined, reviewersToSend(stored.routes, names, whys, becauses, seconds, ones));
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      {!open && (
        <p>
          <button type="button" className="button" onClick={begin}>
            Approve again to name a reviewer
          </button>
        </p>
      )}
      {open && (
        <div>
          <ReviewersAsk
            routes={stored.routes}
            suggestions={suggestions}
            names={names}
            whys={whys}
            becauses={becauses}
            seconds={seconds}
            ones={ones}
            onOne={(taskId, one) => setOnes((held) => ({ ...held, [taskId]: one }))}
            onName={(taskId, name) => setNames((held) => ({ ...held, [taskId]: name }))}
            onWhy={(taskId, why) => setWhys((held) => ({ ...held, [taskId]: why }))}
            onBecause={(taskId, because) => setBecauses((held) => ({ ...held, [taskId]: because }))}
            onSecond={(taskId, name) => setSeconds((held) => ({ ...held, [taskId]: name }))}
          />
          <p>
            Approving again records who reviews each task. No task is created twice, and a ticket that already
            exists is not changed.{' '}
            <button type="button" className="button" aria-disabled={busy} onClick={() => !busy && void act()}>
              Yes, approve again and record the reviewers
            </button>{' '}
            <button
              type="button"
              className="button"
              aria-disabled={busy}
              onClick={() => !busy && setOpen(false)}
            >
              Cancel
            </button>
          </p>
        </div>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </div>
  );
}

function Approval({
  stored,
  canWrite,
  onApprove,
  onCreate,
  onSuggest,
}: {
  stored: Stored;
  canWrite: boolean;
  onApprove: (said?: PlacingSaid, reviewers?: ReviewersSaid) => Promise<void>;
  /** Creates the tasks of a plan that is already approved. Nothing is approved by it. */
  onCreate: (said: PlacingSaid) => Promise<void>;
  /** Who changed the files of each medium and high task lately: asked for when the person sets out to approve. */
  onSuggest: () => Promise<PlanReviewerSuggestions>;
}) {
  const [confirming, setConfirming] = useState(false);
  /** The reviewer typed or picked for each task, and why a task has nobody. Kept while the page is open. */
  const [names, setNames] = useState<Record<string, string>>({});
  const [whys, setWhys] = useState<Record<string, string>>({});
  const [becauses, setBecauses] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<Record<string, string>>({});
  const [ones, setOnes] = useState<Record<string, boolean>>({});
  const [suggestions, setSuggestions] = useState<PlanReviewerSuggestions | 'loading' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The person's own picks for the tasks that have no story: a story's key, or absent to leave it. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  /** The held-back tasks the person asked for by name. */
  const [asked, setAsked] = useState<readonly string[]>([]);
  const listId = useId();
  const { approval, plan, placement } = stored;
  const isApproved = approval?.current === true;

  if (isApproved && !placement?.approved) {
    return (
      <>
        <p className="notice">Approved by {approval.by ?? 'someone'}.</p>
        {canWrite && <NameReviewersAgain stored={stored} onApprove={onApprove} onSuggest={onSuggest} />}
      </>
    );
  }
  // For a slice shown from several stories: where each task goes, as the page was told and as
  // chosen here. A task held back (already created under a story that has left; or any task
  // while earlier tasks could not be checked) is not created unless it is asked for by name.
  const rows = (placement?.tasks ?? []).map((task) => {
    const gone = task.already?.gone === true;
    const held = gone || placement?.unchecked === true;
    const wanted = !held || asked.includes(task.ref);
    // One already there under a story of the slice is never picked for again.
    const there = task.already !== undefined && !gone;
    const choose = wanted && task.under === null && !there;
    const story = !wanted ? null : (task.under ?? (choose ? (picked[task.ref] ?? null) : null));
    return { task, gone, held, wanted, there, choose, story, byHand: choose && story !== null };
  });
  const said: PlacingSaid | undefined = placement
    ? {
        placing: Object.fromEntries(rows.map((row) => [row.task.ref, row.story])),
        ...(rows.some((row) => row.byHand)
          ? { byHand: rows.filter((row) => row.byHand).map((row) => row.task.ref) }
          : {}),
        ...(rows.some((row) => row.held && row.wanted)
          ? { again: rows.filter((row) => row.held && row.wanted).map((row) => row.task.ref) }
          : {}),
      }
    : undefined;
  const creating = rows.filter((row) => row.story !== null && !row.there).length;
  const count = `${creating} ${creating === 1 ? 'task' : 'tasks'}`;
  const asksReviewers = !isApproved && stored.routes.some((route) => route.risk !== 'low');
  const begin = () => {
    setConfirming(true);
    setFailure(null);
    // Names from commit history are asked for now, and only now: when somebody sets out to approve.
    if (!asksReviewers || suggestions !== null) return;
    setSuggestions('loading');
    onSuggest().then(setSuggestions, () => setSuggestions('failed'));
  };
  const act = async () => {
    setBusy(true);
    setFailure(null);
    let stay = false;
    try {
      if (isApproved && said) await onCreate(said);
      else {
        await onApprove(
          said,
          asksReviewers ? reviewersToSend(stored.routes, names, whys, becauses, seconds, ones) : {},
        );
      }
    } catch (error) {
      setFailure(explain(error));
      // Asked for a reviewer or a reason: the step stays open, with what was typed.
      stay =
        error instanceof ApiError &&
        REVIEWER_CODES.has(error.code) &&
        error.code !== 'reviewer_for_unknown_task';
    } finally {
      setBusy(false);
      if (!stay) setConfirming(false);
    }
  };
  const reviewersAsk =
    asksReviewers && suggestions !== null ? (
      <ReviewersAsk
        routes={stored.routes}
        suggestions={suggestions}
        names={names}
        whys={whys}
        becauses={becauses}
        seconds={seconds}
        ones={ones}
        onOne={(taskId, one) => setOnes((held) => ({ ...held, [taskId]: one }))}
        onName={(taskId, name) => setNames((held) => ({ ...held, [taskId]: name }))}
        onWhy={(taskId, why) => setWhys((held) => ({ ...held, [taskId]: why }))}
        onBecause={(taskId, because) => setBecauses((held) => ({ ...held, [taskId]: because }))}
        onSecond={(taskId, name) => setSeconds((held) => ({ ...held, [taskId]: name }))}
      />
    ) : null;
  const cancel = (
    <button
      type="button"
      className="button"
      aria-disabled={busy}
      onClick={() => !busy && setConfirming(false)}
    >
      Cancel
    </button>
  );
  return (
    <div>
      {isApproved && <p className="notice">Approved by {approval?.by ?? 'someone'}.</p>}
      {approval && !isApproved && (
        <p className="notice notice-warning">
          {approval.by ?? 'Someone'} approved an earlier version. This plan has changed since, so that
          approval does not cover it.
        </p>
      )}
      {canWrite &&
        confirming &&
        (placement ? (
          <div>
            {reviewersAsk}
            <p id={listId}>Where each task will be created</p>
            <ul aria-labelledby={listId}>
              {rows.map(({ task, gone, held, wanted, there, choose }) => {
                const title = plan.tasks.find((one) => one.id === task.ref)?.title ?? '';
                const where = `under ${task.under}${task.platform ? ` (${task.platform})` : ''}`;
                return (
                  <li key={task.ref}>
                    <span className="key">{task.ref}</span> {title}:{' '}
                    {gone &&
                      `already created as ${task.already?.key} under ${task.already?.under}, which is no longer part of this slice. It is not created again. `}
                    {there &&
                      `already created as ${task.already?.key} under ${task.already?.under}. It is left as it is.`}
                    {!gone && !there && task.under !== null && `${where}. `}
                    {!gone && !there && task.under === null && (
                      <>not placed, because {task.why ?? 'it has no story'}. </>
                    )}
                    {held && !there && (
                      <label>
                        <input
                          type="checkbox"
                          aria-disabled={busy}
                          checked={wanted}
                          onChange={(event) =>
                            !busy &&
                            setAsked((was) =>
                              event.target.checked
                                ? [...was.filter((ref) => ref !== task.ref), task.ref]
                                : was.filter((ref) => ref !== task.ref),
                            )
                          }
                        />{' '}
                        {gone
                          ? `Create a second copy of ${task.ref}`
                          : `Create ${task.ref} although earlier tasks could not be checked`}
                      </label>
                    )}
                    {gone && wanted && task.under !== null && ` It goes ${where}.`}
                    {choose && (
                      <>
                        {' '}
                        <select
                          aria-label={`Where to create ${task.ref}`}
                          aria-disabled={busy}
                          value={picked[task.ref] ?? ''}
                          onChange={(event) => {
                            if (busy) return;
                            const story = event.target.value;
                            setPicked(({ [task.ref]: _was, ...rest }) =>
                              story === '' ? rest : { ...rest, [task.ref]: story },
                            );
                          }}
                        >
                          <option value="">Leave it uncreated</option>
                          {placement.stories.map((story) => (
                            <option key={story.key} value={story.key}>
                              Under {story.key} ({story.platform})
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {placement.unchecked && (
              <p className="notice notice-warning">
                Earlier tasks could not be checked: the gate log of this slice could not be read, so it is not
                known whether a task of this plan was already created under a story that has since left. A
                task is created only if you tick it here.
              </p>
            )}
            <p>
              This slice is shown from several stories, one for each platform.{' '}
              {isApproved
                ? 'This plan is already approved: nothing is approved again. Each task is created under the story shown for it.'
                : 'Approving records that you approved this version and creates each task under the story shown for it.'}{' '}
              A task with no story is created only if you pick a story for it; left as it is, it is not
              created{isApproved ? '' : ', and the plan is still approved'}. A task already there for the same
              task id is left as it is, where it is.{' '}
              <button
                type="button"
                className="button"
                aria-disabled={busy || (isApproved && creating === 0)}
                onClick={() => !(busy || (isApproved && creating === 0)) && void act()}
              >
                {isApproved
                  ? `Yes, create ${count}`
                  : creating === 0
                    ? 'Yes, approve and create no task'
                    : `Yes, approve and create ${count}`}
              </button>{' '}
              {cancel}
            </p>
          </div>
        ) : (
          <div>
            {reviewersAsk}
            <p>
              Approving creates its {plan.tasks.length} {plan.tasks.length === 1 ? 'task' : 'tasks'} in the
              tracker and records that you approved this version. A task already there for the same task id is
              left as it is.{' '}
              <button
                type="button"
                className="button"
                aria-disabled={busy}
                onClick={() => !busy && void act()}
              >
                Yes, approve and create the tasks
              </button>{' '}
              {cancel}
            </p>
          </div>
        ))}
      {canWrite && !confirming && (
        <p>
          <button type="button" className="button" onClick={begin}>
            {isApproved ? 'Create tasks' : 'Approve this plan'}
          </button>
          {isApproved && ' Not every task of this plan has been created yet.'}
        </p>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </div>
  );
}

/** Who reviews a task, as the approval kept it. A low-risk task needs nobody. */
function reviewerText(stored: Stored, taskId: string): string {
  const named = stored.reviewers?.find((one) => one.taskId === taskId);
  if (named?.name) {
    return `${named.name}${named.because ? `. Why: ${named.because}` : ''}${named.second ? `. Second reviewer: ${named.second}` : ''}`;
  }
  if (named) return named.why ? `None named. Why: ${named.why}` : 'None named';
  return stored.routes.find((route) => route.taskId === taskId)?.risk === 'low'
    ? 'None needed'
    : 'None named';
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
      <p className="muted">
        The tiers here are suggestions. A person sets the tier, and a tier a person sets wins: change the plan
        and keep it again to change one. A change to standing guidance is always high. The tiers a team works
        to are written down in its standing guidance, which its engineering lead owns.
      </p>
      {/* How many high-tier tasks there are, and whether each has a named reviewer. */}
      {highTierRollup(stored) !== null && <p>{highTierRollup(stored)}</p>}
      <TableRegion label="Tasks in the plan">
        <table aria-label="Tasks in the plan">
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Repo</th>
              <th scope="col">Serves</th>
              <th scope="col">Merges dark</th>
              <th scope="col">Risk and review</th>
              <th scope="col">Stored data</th>
              {stored.reviewers !== undefined && <th scope="col">Reviewer</th>}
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
                <td>
                  {task.storedData === undefined ? (
                    <span className="muted">Not said</span>
                  ) : task.storedData.changes ? (
                    <LinkedText
                      text={`Changes. ${task.storedData.what ?? ''} Rollback: ${task.storedData.rollback ?? 'not said'}`}
                    />
                  ) : (
                    'No change'
                  )}
                </td>
                {stored.reviewers !== undefined && <td>{reviewerText(stored, task.id)}</td>}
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
export function SlicePlan({
  sliceKey,
  onRecorded,
}: {
  sliceKey: string;
  /** Something was recorded for the slice from here (a draft, so far) that its gate log will show. */
  onRecorded?: (() => void) | undefined;
}) {
  const on = useModules()?.plan === true;
  if (!on) return null;
  return <PlanSection sliceKey={sliceKey} onRecorded={onRecorded} />;
}

function PlanSection({ sliceKey, onRecorded }: { sliceKey: string; onRecorded?: (() => void) | undefined }) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/plan`;
  const load = useCallback(() => call(base), [base]);
  const { state, retry } = useLoad(load);
  const [fresh, setFresh] = useState<PlanPageResponse | null>(null);
  const [replacing, setReplacing] = useState(false);
  /** A draft that came back after a plan was kept: it was put nowhere, and the page says so. */
  const [late, setLate] = useState<PlanDraftResponse | null>(null);
  const data = fresh ?? (state.status === 'loaded' ? state.data : null);
  // With an approved plan in force the box is no place for a draft: nothing about drafting is offered.
  const approved = data?.plan?.approval?.current === true;
  const draft = data && !approved ? data.draft : undefined;
  const contextPath = `/api/slices/${encodeURIComponent(sliceKey)}/context`;

  /** The plan box. Everything that speaks of the box is inside it, so none of it shows without it. */
  const box = (canWrite: boolean, isReplacing: boolean) => (
    <SubmitPlan
      replacing={isReplacing}
      canWrite={canWrite}
      draft={draft}
      draftPath={`${base}/draft`}
      checkPath={`${base}/check`}
      contextPath={contextPath}
      onDrafted={onRecorded}
      onLateDraft={setLate}
      onSubmit={async (text) => {
        // A save says which plan it was made from: the one this page shows, and the story it is on.
        const shown = { hash: data?.plan?.hash ?? null, story: data?.plan?.on ?? null };
        setFresh(await call(base, { text, shown }));
        setReplacing(false);
      }}
    />
  );

  return (
    <section>
      <h2>Plan</h2>
      {state.status === 'loading' && <Loading>Loading the plan</Loading>}
      {state.status === 'failed' && !fresh && (
        <p className="muted">
          {errorMessage(state.error)} <ErrorHelp error={state.error} />{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {data && (
        <>
          {data.notices.length > 0 && (
            <ul role="status" className="notice">
              {data.notices.map((notice) => (
                <li key={notice}>
                  <LinkedText text={notice} />
                </li>
              ))}
            </ul>
          )}
          {late && (
            <p role="status" className="notice">
              A draft from {late.draftedBy} came back after you kept a plan on the slice. It was put nowhere
              and nothing was kept from it. If you still want a draft, replace the plan and draft again.
            </p>
          )}
          {data.plan ? (
            <>
              <StoredPlan stored={data.plan} />
              {/* Beside the check: advice from a model that saw only the plan and the guidance. */}
              <SecondOpinion key={data.plan.hash} sliceKey={sliceKey} canWrite={data.canWrite} />
              {/* Runs that go on in the server: the model pass, and a draft to come back to. */}
              <SliceJobs sliceKey={sliceKey} hasPlan planHash={data.plan.hash} />
              <Approval
                stored={data.plan}
                canWrite={data.canWrite}
                onApprove={async (said, reviewers) =>
                  setFresh(
                    await call(`${base}/approve`, {
                      hash: data.plan?.hash,
                      story: data.plan?.on ?? null,
                      // Only for a slice shown from several stories: where each task goes.
                      ...(said ?? {}),
                      // Who reviews each medium and high task, and why a task has nobody.
                      ...(reviewers ?? {}),
                    }),
                  )
                }
                onSuggest={() => request(`${base}/reviewers`, PlanReviewerSuggestionsSchema)}
                onCreate={async (said) =>
                  setFresh(
                    await call(`${base}/tasks`, {
                      hash: data.plan?.hash,
                      story: data.plan?.on ?? null,
                      ...said,
                    }),
                  )
                }
              />
              {!data.canWrite && (
                <p className="muted">
                  Writing to the tracker is switched off here, so this plan cannot be approved or replaced
                  from this page.
                </p>
              )}
              {replacing ? (
                box(data.canWrite, true)
              ) : (
                <p>
                  <button type="button" className="button" onClick={() => setReplacing(true)}>
                    {data.canWrite
                      ? 'Replace with a new plan'
                      : draft?.available
                        ? 'Draft or check another plan'
                        : 'Check another plan'}
                  </button>
                </p>
              )}
            </>
          ) : (
            <>
              <p className="notice">No plan has been kept on this slice yet.</p>
              {box(data.canWrite, false)}
              <SliceJobs sliceKey={sliceKey} hasPlan={false} planHash={null} />
            </>
          )}
        </>
      )}
    </section>
  );
}
