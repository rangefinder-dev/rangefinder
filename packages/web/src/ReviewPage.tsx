import { hasVisibleCharacter } from '@rangefinder-dev/core/model';
import { useCallback, useId, useState } from 'react';
import { useParams } from 'react-router';
import { z } from 'zod';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { errorMessage, LoadError, Loading, useLoad, usePageTitle } from './load';
import { MergeControl } from './MergeControl';
import { Notices } from './Notices';
import { heedNotice } from './slice-shown';
import { PageHeader } from './ui/PageHeader';

const DecisionSchema = z.object({
  decision: z.enum(['must-fix', 'comment', 'dismissed']),
  note: z.string(),
  by: z.string(),
  at: z.string(),
});
const FindingSchema = z.object({
  fingerprint: z.string(),
  id: z.string(),
  risk: z.enum(['high', 'medium', 'low', 'design', 'nit']),
  lens: z.string(),
  file: z.string().nullable(),
  lines: z.object({ start: z.number(), end: z.number() }).nullable(),
  title: z.string(),
  body: z.string(),
  action: z.string(),
  decision: DecisionSchema.nullable(),
  /** What the second pass, asked to disprove it, made of the finding. Left out when there was none. */
  check: z.enum(['stands', 'argued-against', 'not-confirmed', 'not-checked']).optional(),
  /** A model's view that this may have been so before the change. The finding stays a finding. */
  beforeNote: z.string().optional(),
  checkNote: z.string().optional(),
  /** The out-of-scope line of the specification the finding says the change goes against. */
  outOfScope: z.object({ id: z.string(), text: z.string() }).optional(),
});
const NamedFilesSchema = z.object({ files: z.array(z.string()), more: z.number() }).optional();
const PreScanSchema = z.object({
  rows: z.array(z.object({ id: z.string(), label: z.string(), count: z.number() })),
  size: z.object({ files: z.number(), changedLines: z.number(), large: z.boolean() }),
  lookFirst: z.array(z.string()),
  lookFirstMore: z.number().default(0),
  contracts: NamedFilesSchema,
  flows: NamedFilesSchema,
  untested: NamedFilesSchema,
});
const CHECK_TEXT = {
  stands: 'Checked by a second pass: it stands.',
  'argued-against': 'A second check argued against this:',
  'not-confirmed': 'Not confirmed: a second pass could not tell whether this is so.',
  'not-checked': 'Not checked: no second pass was made of this finding.',
} as const;
/** What the server says about one pull request's review. Checked on arrival like every other response. */
const ReviewPageSchema = z.object({
  pullRequest: z.object({
    repo: z.string(),
    number: z.number(),
    title: z.string(),
    url: z.string().nullable(),
    state: z.enum(['open', 'closed', 'merged']),
    draft: z.boolean(),
  }),
  /** False when no agent is configured: a run then gives the rule-based part only. */
  canRunModel: z.boolean(),
  /** What a run just done had to say for itself. */
  notices: z.array(z.string()).default([]),
  /** Who is asked to look, by the risk tier of the task the pull request names. Advice, in sentences. */
  route: z
    .object({
      tier: z.enum(['low', 'medium', 'high']).nullable(),
      taskKey: z.string().nullable(),
      reviewer: z.string().nullable(),
      /** Only for a reviewer recorded with an account that is not among the reviewers. */
      reviewerMissing: z.boolean(),
      /** The reviewer was typed as a bare name: it is said that it cannot be told, never that they are missing. */
      cannotTell: z.boolean().default(false),
      lines: z.array(z.string()).max(12),
    })
    .nullable()
    .default(null),
  /** The five merge conditions, each yes, no or not known, with its evidence. Advice only. */
  mergeConditions: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        answer: z.enum(['yes', 'no', 'not known']),
        evidence: z.string(),
      }),
    )
    .default([]),
  /** Whether the tests came first and tidy-ups were apart, from the commit titles. Advice only. */
  commitPractice: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        answer: z.enum(['yes', 'no', 'not known']),
        evidence: z.string(),
      }),
    )
    .default([]),
  review: z
    .object({
      /** False when the pull request has had commits since the review was left. */
      upToDate: z.boolean(),
      sliceKey: z.string().nullable(),
      modelPass: z.enum(['ran', 'skipped', 'failed']),
      findings: z.array(FindingSchema),
      earlier: z.array(z.object({ title: z.string(), decision: DecisionSchema })),
      /** Raised by the review, then shown to be wrong by its second pass. Not findings. */
      disproved: z
        .array(
          z.object({
            title: z.string(),
            risk: z.enum(['high', 'medium', 'low', 'design', 'nit']).optional(),
            file: z.string().nullable(),
            line: z.number().nullable(),
            reason: z.string(),
          }),
        )
        .default([]),
      /** Raised about code that was already so before the change. Not findings. */
      alreadyThere: z
        .array(
          z.object({
            title: z.string(),
            file: z.string().nullable(),
            line: z.number().nullable(),
            body: z.string(),
            saidBy: z.string(),
          }),
        )
        .default([]),
      /** The guidance, lint and config files the change itself edits. */
      rulesEdited: z.array(z.string()).default([]),
      /** What can truthfully be said of how those files were used, as the review recorded it. */
      rulesSaid: z.string().nullable().default(null),
      /** Of those, the ones whose earlier version could not be read. */
      rulesUnread: z.array(z.string()).default([]),
      /** By rule: tests that look changed so that they pass. */
      testsChanged: z
        .array(z.object({ file: z.string(), line: z.number().nullable(), text: z.string() }))
        .default([]),
      /** For each list that was cut, how many it holds beyond those listed. */
      notShown: z
        .object({
          disproved: z.number().optional(),
          alreadyThere: z.number().optional(),
          testsChanged: z.number().optional(),
          rulesEdited: z.number().optional(),
          earlier: z.number().optional(),
        })
        .default({}),
      /** By rule, from the diff, no model: what the change touches and where to look first. */
      preScan: PreScanSchema.nullable().default(null),
      /** Which slice the change was tied to, and why. */
      sliceTie: z.string().nullable().default(null),
      /** Whether the change was held against a specification. */
      specification: z.enum(['used', 'none']).nullable().default(null),
    })
    .nullable(),
});
type ReviewPageData = z.infer<typeof ReviewPageSchema>;
type Finding = z.infer<typeof FindingSchema>;
type Decision = z.infer<typeof DecisionSchema>['decision'];

async function call(path: string, body?: unknown): Promise<ReviewPageData> {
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
  heedNotice(response);
  const answer: unknown = await response.json().catch(() => undefined);
  // Something may have been written: what other pages hold about this slice may now be wrong.
  if (body !== undefined) forgetAfterWrite();
  if (!response.ok) {
    const code = (answer as { error?: unknown } | undefined)?.error;
    throw new ApiError(response.status, typeof code === 'string' ? code : 'unknown');
  }
  const parsed = ReviewPageSchema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

const RISK_ORDER: Finding['risk'][] = ['high', 'medium', 'low', 'design', 'nit'];
const RISK_LABEL: Record<Finding['risk'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  design: 'Design',
  nit: 'Nit',
};

function where(finding: Finding): string | null {
  if (!finding.file) return null;
  if (!finding.lines) return finding.file;
  const { start, end } = finding.lines;
  return `${finding.file}:${start}${end > start ? `-${end}` : ''}`;
}

function decisionText(decision: z.infer<typeof DecisionSchema>): string {
  if (decision.decision === 'must-fix') return `Must fix before merge, set by ${decision.by}`;
  if (decision.decision === 'dismissed') return `Dismissed by ${decision.by}: ${decision.note}`;
  return `Comment kept, by ${decision.by}${decision.note ? `: ${decision.note}` : ''}`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function FindingCard({
  finding,
  onDecide,
}: {
  finding: Finding;
  onDecide: (decision: Decision | null, note: string) => Promise<void>;
}) {
  // The decline being written: a finding is answered with a fix, or declined with a reason.
  const [declining, setDeclining] = useState<'comment' | 'dismissed' | null>(null);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const reasonId = useId();
  const location = where(finding);

  const decide = async (decision: Decision | null, note = '') => {
    setBusy(true);
    setFailure(null);
    try {
      await onDecide(decision, note);
      setDeclining(null);
      setReason('');
    } catch (error) {
      setFailure(error instanceof ApiError ? errorMessage(error) : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="finding">
      <h3>
        <span className="pill">{RISK_LABEL[finding.risk]}</span> <LinkedText text={finding.title} />
      </h3>
      <p className="muted">
        <span>{finding.id}</span>, {finding.lens}
        {location && (
          <>
            , <code>{location}</code>
          </>
        )}
      </p>
      {/*
        The words are a model's, about a diff anyone could have written: shown as text, never as
        markup. An https address in them is a link that shows that address, never a label.
      */}
      <p className="finding-body">
        <LinkedText text={finding.body} />
      </p>
      {finding.action && (
        <p>
          <strong>Suggested action:</strong>{' '}
          <span>
            <LinkedText text={finding.action} />
          </span>
        </p>
      )}
      {finding.outOfScope && (
        <p>
          <LinkedText
            text={`The specification says this is out of scope (${finding.outOfScope.id}): "${finding.outOfScope.text}". Advice: say if it is meant.`}
          />
        </p>
      )}
      {finding.beforeNote && (
        <p className="muted">
          <LinkedText text={finding.beforeNote} />
        </p>
      )}
      {finding.check && (
        <p className="muted">
          {CHECK_TEXT[finding.check]}
          {finding.checkNote && (
            <>
              {' '}
              <LinkedText text={finding.checkNote} />
            </>
          )}
          {finding.check === 'argued-against' && ' It is still a finding: you decide.'}
        </p>
      )}

      {finding.decision ? (
        <p className="decision">
          <strong>
            <LinkedText text={decisionText(finding.decision)} />
          </strong>{' '}
          <button type="button" className="button" disabled={busy} onClick={() => decide(null)}>
            Undo decision
          </button>
        </p>
      ) : declining ? (
        <form
          className="decision"
          onSubmit={(event) => {
            event.preventDefault();
            // The rule every reason goes by: something a person can see.
            if (!hasVisibleCharacter(reason)) {
              setMissing(true);
              return;
            }
            void decide(declining, reason.trim());
          }}
        >
          <label htmlFor={reasonId}>
            {declining === 'dismissed' ? 'Why this does not need fixing' : 'Why this is kept as a comment'}
          </label>
          <textarea
            id={reasonId}
            value={reason}
            maxLength={1000}
            rows={2}
            aria-invalid={missing}
            onChange={(event) => {
              setReason(event.target.value);
              setMissing(false);
            }}
          />
          {missing && (
            <p className="field-error">
              {declining === 'dismissed'
                ? 'Say why: a finding is never dismissed without a reason.'
                : 'Say why: a finding is never kept as a comment without a reason.'}
            </p>
          )}
          <button type="submit" className="button" disabled={busy}>
            {declining === 'dismissed' ? 'Dismiss with this reason' : 'Keep as a comment with this reason'}
          </button>{' '}
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => {
              setDeclining(null);
              setMissing(false);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <p className="decision">
          <button type="button" className="button" disabled={busy} onClick={() => decide('must-fix')}>
            Must fix
          </button>{' '}
          <button type="button" className="button" disabled={busy} onClick={() => setDeclining('comment')}>
            Keep as a comment
          </button>{' '}
          <button type="button" className="button" disabled={busy} onClick={() => setDeclining('dismissed')}>
            Dismiss
          </button>
        </p>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </article>
  );
}

const ANSWER_WORD = { yes: 'Yes', no: 'No', 'not known': 'Not known' } as const;

/**
 * The book's five conditions for merging, as what is known: yes, no, or not known, each with the
 * evidence. Advice only: it is a list to read, with nothing to press, and Rangefinder never merges,
 * approves or blocks. "Not known" is said as such, and is never shown as a failure.
 */
function MergeConditions({ conditions }: { conditions: ReviewPageData['mergeConditions'] }) {
  if (conditions.length === 0) return null;
  return (
    <section className="panel" aria-label="Merge conditions">
      <h2>Merge conditions</h2>
      <p className="muted">
        What is known of the book&apos;s five conditions for merging. This is advice: Rangefinder never
        merges, approves or blocks, and the people on the pull request decide. Where a condition cannot be
        known it says so.
      </p>
      <ul className="merge-conditions">
        {conditions.map((condition) => (
          <li key={condition.id}>
            <strong>{condition.label}:</strong>{' '}
            <span className={`merge-answer merge-answer-${condition.answer.replace(' ', '-')}`}>
              {ANSWER_WORD[condition.answer]}
            </span>
            . <LinkedText text={condition.evidence} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the commits say of test-first and of tidy-ups, as advice. Absent when the server said nothing. */
function CommitPractice({ practice }: { practice: ReviewPageData['commitPractice'] }) {
  if (practice.length === 0) return null;
  return (
    <section className="panel" aria-label="How the work was committed">
      <h2>How the work was committed</h2>
      <p className="muted">
        Read from the commit titles of this pull request, which is all the code host gives. This is advice:
        nothing here blocks anything.
      </p>
      <ul className="merge-conditions">
        {practice.map((one) => (
          <li key={one.id}>
            <strong>{one.label}:</strong>{' '}
            <span className={`merge-answer merge-answer-${one.answer.replace(' ', '-')}`}>
              {ANSWER_WORD[one.answer]}
            </span>
            . <LinkedText text={one.evidence} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A cut list says what it does not show. */
/** What the change touches, by rule, before any finding: counts, the files behind them, where to look first. */
function PreScan({ scan }: { scan: z.infer<typeof PreScanSchema> }) {
  const lists: Array<[string, z.infer<typeof NamedFilesSchema>]> = [
    ['Public contracts', scan.contracts],
    ['Production flows', scan.flows],
    ['Source files with no changed test of the same name', scan.untested],
  ];
  return (
    <section className="panel" aria-label="Pre-scan">
      <h2>Before you open the diff</h2>
      <p className="muted">
        Found by rule from the diff, with no model, so the same diff always gives the same answer. It points
        at things; it decides nothing.
      </p>
      <p>
        {scan.size.files} {scan.size.files === 1 ? 'file' : 'files'}, {scan.size.changedLines} changed lines.
        {scan.size.large ? ' That is a large change for one review.' : ''}
      </p>
      <table>
        <caption className="visually-hidden">What the change touches</caption>
        <tbody>
          {scan.rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.label}</th>
              <td>{row.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {scan.lookFirst.length > 0 && (
        <>
          <h3>Where to look first</h3>
          <ul>
            {scan.lookFirst.map((line) => (
              <li key={line}>
                <LinkedText text={line} />
              </li>
            ))}
          </ul>
          <AndMore count={scan.lookFirstMore > 0 ? scan.lookFirstMore : undefined} />
        </>
      )}
      {lists.map(([name, list]) =>
        list && list.files.length > 0 ? (
          <div key={name}>
            <h3>{name}</h3>
            <ul>
              {list.files.map((file) => (
                <li key={file}>
                  <code>{file}</code>
                </li>
              ))}
            </ul>
            <AndMore count={list.more > 0 ? list.more : undefined} />
          </div>
        ) : null,
      )}
    </section>
  );
}

function AndMore({ count }: { count: number | undefined }) {
  if (!count || count <= 0) return null;
  return (
    <p className="muted">
      And {count} more that {count === 1 ? 'is' : 'are'} not listed here.
    </p>
  );
}

function Counts({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return <p className="headline">Nothing to decide.</p>;
  const undecided = findings.filter((f) => f.decision === null);
  const mustFix = findings.filter((f) => f.decision?.decision === 'must-fix').length;
  // Every risk level counts: a low finding nobody has answered is still not answered.
  const byRisk = RISK_ORDER.flatMap((risk) => {
    const n = undecided.filter((f) => f.risk === risk).length;
    return n > 0 ? [`${n} ${RISK_LABEL[risk].toLowerCase()}`] : [];
  });
  return (
    <>
      <p className="headline" aria-live="polite">
        {plural(undecided.length, 'finding', 'findings')} to decide
        {mustFix > 0 ? `, ${mustFix} must fix before merge` : ''}
      </p>
      {byRisk.length > 0 && <p className="muted">Undecided: {byRisk.join(', ')}.</p>}
    </>
  );
}

/**
 * What follows "reviews/" in the address, each part encoded: the repository as the code host names
 * it (owner/name on GitHub; on GitLab a group, subgroups and the project) and the number, last.
 * A page address of three parts arrives named; a longer one arrives whole in the splat.
 */
export function reviewAddress(params: Readonly<Record<string, string | undefined>>): string {
  const parts =
    params['*'] !== undefined
      ? params['*'].split('/')
      : [params.owner ?? '', params.repo ?? '', params.number ?? ''];
  return parts.map(encodeURIComponent).join('/');
}

export function ReviewPage() {
  const address = reviewAddress(useParams());
  const base = `/api/reviews/${address}`;
  const load = useCallback(() => call(base), [base]);
  const { state, retry } = useLoad(load);
  const [fresh, setFresh] = useState<ReviewPageData | null>(null);
  const [running, setRunning] = useState(false);
  const [runFailure, setRunFailure] = useState<string | null>(null);
  const [merged, setMerged] = useState<string[] | null>(null);
  const data = fresh ?? (state.status === 'loaded' ? state.data : null);
  usePageTitle(data ? `Review: ${data.pullRequest.title}` : 'Review');

  const run = async (model: boolean) => {
    setRunning(true);
    setRunFailure(null);
    try {
      setFresh(await call(`${base}/run`, { model }));
    } catch (error) {
      setRunFailure(error instanceof ApiError ? errorMessage(error) : 'Something went wrong');
    } finally {
      setRunning(false);
    }
  };

  if (state.status === 'loading') return <Loading>Loading the review</Loading>;
  if (state.status === 'failed' && !fresh) {
    return state.error.status === 404 && state.error.code === 'not_found' ? (
      <section className="page">
        <PageHeader title="Review" />
        <p className="muted">Review is not switched on for this deployment.</p>
      </section>
    ) : (
      <section className="page">
        <PageHeader title="Review" />
        <LoadError error={state.error} onRetry={retry} />
      </section>
    );
  }
  if (!data) return null;

  const { pullRequest, review } = data;
  const name = `${pullRequest.repo} #${pullRequest.number}`;
  const findings = review
    ? [...review.findings].sort((a, b) => RISK_ORDER.indexOf(a.risk) - RISK_ORDER.indexOf(b.risk))
    : [];
  const runLabel = running ? 'Running the review' : review ? 'Run the review again' : 'Run the review';

  return (
    <article className="page">
      <PageHeader title={pullRequest.title} />
      <Notices />
      <p className="muted">
        {pullRequest.url ? (
          <a href={pullRequest.url} rel="noreferrer">
            {name}
          </a>
        ) : (
          name
        )}
        {review?.sliceKey ? `, for slice ${review.sliceKey}` : ''}
      </p>

      {/* First: tests that look changed so that they pass. Found by rule; a person says if it is not so. */}
      {review && review.testsChanged.length > 0 && (
        <section className="panel">
          <h2>Tests changed</h2>
          <p className="muted">
            Found by rule, with no model. A test changed so that the build passes is worth a look in itself.
          </p>
          <ul>
            {review.testsChanged.map((item) => (
              <li key={`${item.file}:${item.line}:${item.text}`}>
                <code>{item.line ? `${item.file}:${item.line}` : item.file}</code>{' '}
                <LinkedText text={item.text} />
              </li>
            ))}
          </ul>
          <AndMore count={review.notShown.testsChanged} />
        </section>
      )}

      {review?.preScan && <PreScan scan={review.preScan} />}

      {/* By the tier of the task: who is asked to look. Words only: nothing here asks anybody for a review. */}
      {data.route && data.route.lines.length > 0 && (
        <section className="panel">
          <h2>Who is asked to look</h2>
          {data.route.lines.map((line, index) => (
            <p
              key={line}
              className={
                index > 0 && data.route?.reviewerMissing && !data.route.cannotTell
                  ? 'notice notice-warning'
                  : undefined
              }
            >
              <LinkedText text={line} />
            </p>
          ))}
        </section>
      )}

      <MergeConditions conditions={data.mergeConditions} />
      <CommitPractice practice={data.commitPractice} />
      <MergeControl
        address={address}
        done={merged}
        onMerged={(said) => {
          setMerged(said);
          setFresh(null);
          retry();
        }}
      />

      {!review && <p className="notice">No review has been left on this pull request yet.</p>}
      {review && !review.upToDate && (
        <p className="notice notice-warning">
          The pull request has changed since this review. The findings below are about the earlier version.
        </p>
      )}
      {review && review.modelPass !== 'ran' && (
        <p className="notice">
          Only the rule-based part ran{review.modelPass === 'failed' ? ': the model did not answer' : ''}.
          There are no findings from a model here.
        </p>
      )}

      {data.notices.length > 0 && (
        <ul className="notice">
          {data.notices.map((notice) => (
            <li key={notice}>
              <LinkedText text={notice} />
            </li>
          ))}
        </ul>
      )}

      {(!review?.upToDate || review.modelPass !== 'ran') && (
        <p>
          <button type="button" className="button" disabled={running} onClick={() => run(data.canRunModel)}>
            {runLabel}
          </button>{' '}
          <span className="muted">
            {data.canRunModel
              ? 'This can take a few minutes. It leaves the review on the pull request as comments.'
              : 'No agent is configured, so only the rule-based part runs. It leaves comments on the pull request.'}
          </span>
        </p>
      )}
      {runFailure && (
        <p role="alert" className="field-error">
          {runFailure}
        </p>
      )}

      {/* Which slice it was checked against, and why: a tie made from the author's words can be wrong. */}
      {review?.sliceTie && (
        <p className="muted">
          <LinkedText text={review.sliceTie} />
        </p>
      )}
      {review?.specification === 'none' && (
        <p className="notice">
          This pull request could not be tied to a slice with a specification, so the change was not checked
          against one.
        </p>
      )}
      {review && review.rulesEdited.length > 0 && (
        <section className="panel">
          <h2>This change edits its own rules</h2>
          <ul>
            {review.rulesEdited.map((file) => (
              <li key={file}>
                <code>{file}</code>
              </li>
            ))}
          </ul>
          <AndMore count={review.notShown.rulesEdited} />
          <p>
            {review.rulesSaid !== null
              ? review.rulesSaid.replace(/`/g, '')
              : review.modelPass !== 'ran'
                ? 'No model read this change, so nothing was judged by these files: they are pointed out by rule.'
                : review.rulesUnread.length === 0
                  ? 'The review judged the change by these files as they stood before it.'
                  : review.rulesUnread.length === 1
                    ? `The earlier version of ${review.rulesUnread[0]} could not be read, so the change was not judged by it as it stood before the change.`
                    : `The earlier versions of ${review.rulesUnread.slice(0, 5).join(', ')}${review.rulesUnread.length > 5 ? ` and ${review.rulesUnread.length - 5} more` : ''} could not be read, so the change was not judged by them as they stood before the change.`}{' '}
            Looks like the change alters the rules it is held to: say if that is meant.
          </p>
        </section>
      )}

      {review && (
        <>
          <Counts findings={findings} />
          <p className="muted">
            What the rules found (contracts touched, guards removed, tests that assert nothing, example
            coverage) is in the summary comment on the pull request.
          </p>
          <section className="panel" aria-label="Findings">
            <h2>Findings, most serious first</h2>
            {findings.map((finding) => (
              <FindingCard
                key={finding.fingerprint}
                finding={finding}
                onDecide={async (decision, note) => {
                  setFresh(
                    await call(`${base}/decisions`, { fingerprint: finding.fingerprint, decision, note }),
                  );
                }}
              />
            ))}
          </section>
          {review.disproved.length > 0 && (
            <details>
              <summary>
                Raised and disproved ({review.disproved.length + (review.notShown.disproved ?? 0)})
              </summary>
              <p className="muted">
                The review raised these low findings, and a second pass with a fresh start argued each to be
                wrong. They are folded here and there is nothing to decide. A medium or high finding is never
                folded: it stays among the findings with the argument shown.
              </p>
              <ul>
                {review.disproved.map((item) => (
                  <li key={`${item.title}:${item.file}:${item.line}`}>
                    {item.risk && <span className="pill">{RISK_LABEL[item.risk]}</span>}{' '}
                    <LinkedText text={item.title} />
                    {item.file && (
                      <>
                        {' '}
                        (<code>{item.line ? `${item.file}:${item.line}` : item.file}</code>)
                      </>
                    )}
                    . Why it is not so: <LinkedText text={item.reason} />
                  </li>
                ))}
              </ul>
              <AndMore count={review.notShown.disproved} />
            </details>
          )}
          {review.alreadyThere.length > 0 && (
            <details>
              <summary>
                Already there before this change (
                {review.alreadyThere.length + (review.notShown.alreadyThere ?? 0)})
              </summary>
              <p className="muted">
                Checked by code: each is a low finding or a nit, and none of the lines it names lie in a part
                of the diff where this change added or removed anything. The review&apos;s view, not checked:
                that the fault was there before the change. A medium or high finding is never put here. These
                are not counted and there is nothing to decide here.
              </p>
              <ul>
                {review.alreadyThere.map((item) => (
                  <li key={`${item.title}:${item.file}:${item.line}`}>
                    <LinkedText text={item.title} />
                    {item.file && (
                      <>
                        {' '}
                        (<code>{item.line ? `${item.file}:${item.line}` : item.file}</code>)
                      </>
                    )}
                    , said by {item.saidBy}. <LinkedText text={item.body} />
                  </li>
                ))}
              </ul>
              <AndMore count={review.notShown.alreadyThere} />
            </details>
          )}
          {review.earlier.length > 0 && (
            <section className="panel">
              <h2>Decided on an earlier version</h2>
              <ul>
                {review.earlier.map((item) => (
                  <li key={`${item.title}:${item.decision.at}`}>
                    <LinkedText text={`${item.title}: ${decisionText(item.decision)}`} />
                  </li>
                ))}
              </ul>
              <AndMore count={review.notShown.earlier} />
            </section>
          )}
        </>
      )}
    </article>
  );
}
