import {
  type Expectation,
  type ExpectationLine,
  expectationLineSaid,
  type FlagRemoval,
  flagRemovalPrompt,
  LEARN_DECISIONS,
  type LearnDecisionKind,
  type LearnList,
  LearnListSchema,
  type LearnResponse,
  LearnResponseSchema,
  MAX_EXPECTATION,
  MAX_EXPECTATION_LINES,
  MAX_EXPECTATION_MEASURED,
  MAX_EXPECTATION_NUMBER,
  MAX_LEARN_FOLLOW_UP,
  MAX_LEARN_WHY,
  MAX_SEEN_LINE,
  type ReviewDateSaid,
  RUNG_WORDS,
  SEEN_RESULTS,
  SEEN_WORDS,
  type SeenResult,
  type ShownLearnDecision,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { ApiError } from './api';
import { CopyPrompt } from './CopyPrompt';
import { FlagServiceLines } from './FlagServiceLines';
import { LearnRefused, learnRequest } from './learn-api';
import { errorMessage, useLoad } from './load';
import { useModules } from './modules';

/*
 * Learn. Released is not done: before a slice is switched on, somebody writes down what they
 * expect to see and when they will look. Kept as a note on the slice's ticket and shown here as
 * plain text. Only a person writing another ever changes it, and the earlier ones stay.
 */

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const day = (at: string): string => at.slice(0, 10);
const days = (n: number): string => `${n} day${n === 1 ? '' : 's'}`;

/** A review date against today, in words. */
export function reviewSaid(reviewOn: string, review: ReviewDateSaid): string {
  if (review.state === 'today') return `Review on ${reviewOn}: that is today.`;
  if (review.state === 'passed') return `The review date, ${reviewOn}, passed ${days(review.days)} ago.`;
  return `Review on ${reviewOn}, in ${days(review.days)}.`;
}

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so nothing can be kept.',
  bad_request:
    'That could not be kept as written: each line is one line of plain text, and the review date must be a real date.',
};
export function explainLearn(error: unknown): string {
  if (error instanceof LearnRefused && error.reason) return error.reason;
  if (error instanceof ApiError) return SAID[error.code] ?? errorMessage(error);
  return 'That could not be done just now.';
}

const EMPTY = { expect: '', number: '', measuredIn: '' };

function ExpectationForm({
  path,
  onKept,
  onCancel,
}: {
  path: string;
  onKept: (answer: LearnResponse) => void;
  onCancel: () => void;
}) {
  const [lines, setLines] = useState([EMPTY]);
  const [reviewOn, setReviewOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  const change = (at: number, field: keyof typeof EMPTY, value: string) =>
    setLines((held) => held.map((one, index) => (index === at ? { ...one, [field]: value } : one)));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const said: ExpectationLine[] = lines
      .map((one) => ({
        expect: oneLine(one.expect),
        number: oneLine(one.number),
        measuredIn: oneLine(one.measuredIn),
      }))
      .filter((one) => one.expect !== '')
      .map((one) => ({
        expect: one.expect,
        ...(one.number ? { number: one.number } : {}),
        ...(one.measuredIn ? { measuredIn: one.measuredIn } : {}),
      }));
    if (said.length === 0 || reviewOn === '') {
      setFailure('Say what we expect to see, in at least one line, and the date of the review.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      onKept(await learnRequest(`${path}/expectation`, LearnResponseSchema, { lines: said, reviewOn }));
    } catch (error) {
      setFailure(explainLearn(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="decision spec-form" onSubmit={send}>
      <p className="muted">
        In your name: what we expect to see once this is on for users, in one to three lines, each with a
        number and where it is measured if there is one; and the day somebody will look. Put the decision in
        the diary. It is kept as a note on the ticket, and writing another keeps this one beside it.
      </p>
      {lines.map((one, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines are known only by their place
        <fieldset key={at}>
          <legend>Line {at + 1}</legend>
          <div>
            <label htmlFor={`${id}-expect-${at}`}>What we expect to see, line {at + 1}</label>
            <input
              id={`${id}-expect-${at}`}
              type="text"
              maxLength={MAX_EXPECTATION}
              value={one.expect}
              onChange={(event) => change(at, 'expect', event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-number-${at}`}>Number, line {at + 1} (optional)</label>
            <input
              id={`${id}-number-${at}`}
              type="text"
              maxLength={MAX_EXPECTATION_NUMBER}
              value={one.number}
              onChange={(event) => change(at, 'number', event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-measured-${at}`}>Where it is measured, line {at + 1} (optional)</label>
            <input
              id={`${id}-measured-${at}`}
              type="text"
              maxLength={MAX_EXPECTATION_MEASURED}
              value={one.measuredIn}
              onChange={(event) => change(at, 'measuredIn', event.target.value)}
            />
          </div>
        </fieldset>
      ))}
      {lines.length < MAX_EXPECTATION_LINES && (
        <p>
          <button type="button" className="button" onClick={() => setLines((held) => [...held, EMPTY])}>
            Add a line
          </button>
        </p>
      )}
      <div>
        <label htmlFor={`${id}-review`}>Review date</label>
        <input
          id={`${id}-review`}
          type="date"
          min="2000-01-01"
          max="2100-12-31"
          value={reviewOn}
          onChange={(event) => setReviewOn(event.target.value)}
        />
      </div>
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      <p>
        <button type="submit" className="button" aria-disabled={busy}>
          Keep this expectation
        </button>{' '}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

function ExpectationShown({ kept }: { kept: Expectation }) {
  return (
    <>
      <h3>What we expect to see</h3>
      {/* A person's words from a note on the ticket: text, and nothing else. */}
      <ul aria-label="What we expect to see" className="spec-list">
        {kept.lines.map((one) => (
          <li key={one.expect}>{expectationLineSaid(one)}</li>
        ))}
      </ul>
      <p className={kept.review.state === 'to-come' ? undefined : 'notice'}>
        {reviewSaid(kept.reviewOn, kept.review)}
      </p>
      <p className="muted">
        Written by {kept.by} on {day(kept.at)}.
      </p>
      {kept.earlier.length > 0 && (
        <>
          <h3>Earlier</h3>
          <ul aria-label="Earlier expectations" className="spec-list">
            {kept.earlier.map((one) => (
              <li key={one.at}>
                {one.lines.map((held) => expectationLineSaid(held)).join(' ')} Review on {one.reviewOn}.{' '}
                <span className="muted">
                  Written by {one.by} on {day(one.at)}.
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** One decision in plain words: what, why, what was seen, and what follows. Text, and nothing else. */
function DecisionShown({ one }: { one: ShownLearnDecision }) {
  return (
    <>
      <p>
        Decision: {one.decision}. {one.why}
      </p>
      {one.seen.length > 0 && (
        <ul aria-label="What was seen" className="spec-list">
          {one.seen.map((seen) => (
            <li key={seen.expect}>
              Expected: {expectationLineSaid(seen)} Seen: {SEEN_WORDS[seen.result]}. {seen.line}
            </li>
          ))}
        </ul>
      )}
      {one.followUp && <p>Follow-up: {one.followUp}</p>}
      {one.flag && <p>What happens to the flag: {one.flag}</p>}
      <p className="muted">
        Decided by {one.by} on {day(one.at)}.
      </p>
    </>
  );
}

function DecisionForm({
  path,
  expected,
  onKept,
  onCancel,
}: {
  path: string;
  expected: readonly ExpectationLine[];
  onKept: (answer: LearnResponse) => void;
  onCancel: () => void;
}) {
  const [decision, setDecision] = useState<LearnDecisionKind | null>(null);
  const [why, setWhy] = useState('');
  const [seen, setSeen] = useState<Array<{ result: SeenResult | ''; line: string }>>(
    expected.map(() => ({ result: '', line: '' })),
  );
  const [followUp, setFollowUp] = useState('');
  const [flag, setFlag] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  const change = (at: number, next: Partial<{ result: SeenResult | ''; line: string }>) =>
    setSeen((held) => held.map((one, index) => (index === at ? { ...one, ...next } : one)));

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const said = seen.map((one) => ({ result: one.result, line: oneLine(one.line) }));
    if (
      decision === null ||
      oneLine(why) === '' ||
      said.some((one) => one.result === '' || one.line === '')
    ) {
      setFailure('Choose continue, change or stop, say why, and say what was seen against each expectation.');
      return;
    }
    if (decision === 'stop' && oneLine(flag) === '') {
      setFailure('A stop says what happens to the flag.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      onKept(
        await learnRequest(`${path}/decision`, LearnResponseSchema, {
          decision,
          why: oneLine(why),
          seen: said,
          ...(decision === 'change' && oneLine(followUp) !== '' ? { followUp: oneLine(followUp) } : {}),
          ...(decision === 'stop' ? { flag: oneLine(flag) } : {}),
        }),
      );
    } catch (error) {
      setFailure(explainLearn(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="decision spec-form" onSubmit={send}>
      <p className="muted">
        In your name and on today's date: having looked, continue, change or stop. A decision is never edited.
        Recording another replaces this one, and the earlier stays on the ticket, shown as replaced.
        Rangefinder closes no card and removes no flag.
      </p>
      <fieldset className="proof-choice">
        <legend>The decision</legend>
        {LEARN_DECISIONS.map((one) => (
          <label key={one}>
            <input
              type="radio"
              name={`${id}-decision`}
              checked={decision === one}
              onChange={() => setDecision(one)}
            />{' '}
            {capital(one)}
          </label>
        ))}
      </fieldset>
      <div>
        <label htmlFor={`${id}-why`}>Why</label>
        <input
          id={`${id}-why`}
          type="text"
          maxLength={MAX_LEARN_WHY}
          value={why}
          onChange={(event) => setWhy(event.target.value)}
        />
      </div>
      {expected.map((line, at) => (
        <fieldset key={line.expect}>
          <legend>{expectationLineSaid(line)}</legend>
          <div>
            <label htmlFor={`${id}-seen-${at}`}>What was seen, expectation {at + 1}</label>
            <select
              id={`${id}-seen-${at}`}
              value={seen[at]?.result ?? ''}
              onChange={(event) => change(at, { result: event.target.value as SeenResult | '' })}
            >
              <option value="">Choose</option>
              {SEEN_RESULTS.map((result) => (
                <option key={result} value={result}>
                  {capital(SEEN_WORDS[result])}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-seen-line-${at}`}>About what was seen, expectation {at + 1}</label>
            <input
              id={`${id}-seen-line-${at}`}
              type="text"
              maxLength={MAX_SEEN_LINE}
              value={seen[at]?.line ?? ''}
              onChange={(event) => change(at, { line: event.target.value })}
            />
          </div>
        </fieldset>
      ))}
      {decision === 'change' && (
        <div>
          <label htmlFor={`${id}-follow`}>Follow-up slice: a key, or in words (optional)</label>
          <input
            id={`${id}-follow`}
            type="text"
            maxLength={MAX_LEARN_FOLLOW_UP}
            value={followUp}
            onChange={(event) => setFollowUp(event.target.value)}
          />
        </div>
      )}
      {decision === 'stop' && (
        <div>
          <label htmlFor={`${id}-flag`}>What happens to the flag</label>
          <input
            id={`${id}-flag`}
            type="text"
            maxLength={MAX_LEARN_FOLLOW_UP}
            value={flag}
            onChange={(event) => setFlag(event.target.value)}
          />
        </div>
      )}
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      <p>
        <button type="submit" className="button" aria-disabled={busy}>
          Record this decision
        </button>{' '}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/**
 * The flag-removal prompt: a decision is recorded and the flag is still on the ladder. The text
 * to use is shown, ready to copy; raising the task in the tracker is the person's own act, made
 * only by the button. Nothing here happens by itself.
 */
function FlagRemovalPrompt({
  path,
  sliceKey,
  prompt,
  onRaised,
}: {
  path: string;
  sliceKey: string;
  prompt: FlagRemoval;
  onRaised: (answer: LearnResponse) => void;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const copy = async () => {
    setFailure(null);
    try {
      await navigator.clipboard.writeText(prompt.text);
      setSaid('Copied.');
    } catch {
      // No clipboard here (an address that is not https, or permission refused): the text is on the page.
      setSaid('The text could not be copied from here: select it in the box and copy it.');
    }
  };
  const raise = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setSaid(null);
    try {
      onRaised(await learnRequest(`${path}/flag-removal-task`, LearnResponseSchema, {}));
    } catch (error) {
      setFailure(explainLearn(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3>Remove the flag</h3>
      <p>
        {prompt.rungFrom === 'service'
          ? `A decision is recorded, no step of the flag is recorded here, and ${prompt.service?.service ?? 'the flag service'} shows the flag as ${RUNG_WORDS[prompt.rung]}.`
          : `A decision is recorded and the flag is still recorded as ${RUNG_WORDS[prompt.rung]}.`}{' '}
        Raise the task to remove it. Rangefinder raises nothing by itself.
      </p>
      {prompt.service && <FlagServiceLines service={prompt.service} />}
      <div>
        <label htmlFor={`${id}-text`}>The flag-removal task, to copy</label>
        <textarea id={`${id}-text`} readOnly rows={8} value={prompt.text} />
      </div>
      {prompt.task !== null && <p>The flag-removal task is {prompt.task}.</p>}
      {/* For whoever takes the task: a prompt for their own agent, to copy. No model is called here. */}
      <CopyPrompt
        what="removing the flag"
        text={flagRemovalPrompt({ slice: sliceKey, flagName: prompt.flagName })}
      />
      {!prompt.canCreate && prompt.whyNot && <p className="muted">{prompt.whyNot}</p>}
      <p>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy the text
        </button>{' '}
        {prompt.canCreate && prompt.task === null && (
          <button type="button" className="button" aria-disabled={busy} onClick={() => void raise()}>
            Raise this task in the tracker
          </button>
        )}
      </p>
      {said && (
        <p role="status" className="muted">
          {said}
        </p>
      )}
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
    </>
  );
}

/** The Learn section of a slice's page. Only there with the release module on. */
export function SliceLearn({ sliceKey, onRecorded }: { sliceKey: string; onRecorded?: () => void }) {
  const on = useModules()?.release === true;
  if (!on) return null;
  return <Loaded sliceKey={sliceKey} onRecorded={onRecorded} />;
}

function Loaded({ sliceKey, onRecorded }: { sliceKey: string; onRecorded?: (() => void) | undefined }) {
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/learn`;
  const load = useCallback(() => learnRequest(path, LearnResponseSchema), [path]);
  const { state } = useLoad(load);
  const [written, setWritten] = useState<LearnResponse | null>(null);
  const [open, setOpen] = useState<'expectation' | 'decision' | null>(null);
  // Another slice: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the slice
  useEffect(() => {
    setWritten(null);
    setOpen(null);
  }, [path]);

  // Nothing until the answer is in; a section that cannot be read says nothing at all.
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  if (data === null) return null;
  const kept = data.expectation;
  const done = (answer: LearnResponse) => {
    setWritten(answer);
    setOpen(null);
    onRecorded?.();
  };

  return (
    <section>
      <h2>Learn</h2>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {kept ? (
        <ExpectationShown kept={kept} />
      ) : (
        <p className="muted">
          Nobody has written down what this slice is expected to show once it is on, or when it will be looked
          at.
        </p>
      )}
      {/* How the slice's feature was funded: its assumptions and stop conditions, read again here. */}
      {data.fund && (
        <div>
          <h3>Read these again</h3>
          <p>
            {data.fund.featureTitle || data.fund.featureKey} was funded as a range:{' '}
            {/[.!?]$/.test(data.fund.range) ? data.fund.range : `${data.fund.range}.`}
          </p>
          <p className="muted">Assumptions</p>
          {data.fund.assumptions.length > 0 ? (
            <ul className="spec-list" aria-label="Assumptions the feature was funded on">
              {data.fund.assumptions.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No assumptions were written down.</p>
          )}
          <p className="muted">Stop conditions</p>
          {data.fund.stopConditions.length > 0 ? (
            <ul className="spec-list" aria-label="Stop conditions of the feature">
              {data.fund.stopConditions.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No stop conditions were written down.</p>
          )}
          <p className="muted">
            Read the assumptions and the stop conditions again before you decide to continue, change or stop.
          </p>
        </div>
      )}
      <h3>The decision</h3>
      {data.decision.current ? (
        <DecisionShown one={data.decision.current} />
      ) : (
        <p className="muted">
          No Learn decision is recorded: nobody has yet looked and decided to continue, change or stop.
        </p>
      )}
      {data.decision.replaced.length > 0 && (
        <ul aria-label="Earlier decisions" className="spec-list">
          {data.decision.replaced.map((one) => (
            <li key={one.at}>
              <p className="muted">Replaced by a later decision.</p>
              <DecisionShown one={one} />
            </li>
          ))}
        </ul>
      )}
      {data.flagRemoval && (
        <FlagRemovalPrompt
          path={path}
          sliceKey={sliceKey}
          prompt={data.flagRemoval}
          onRaised={(answer) => {
            setWritten(answer);
            onRecorded?.();
          }}
        />
      )}
      <p className="muted">
        {data.closedMapped
          ? 'The decision is what closes the card. Rangefinder never closes one: whoever decides moves it to Closed.'
          : 'No Closed stage is mapped for this tracker, so a card cannot be shown as closed here. The expectation and the decision are kept all the same.'}
      </p>
      {!data.canWrite && (
        <p className="muted">Writing to the tracker is switched off here, so nothing can be kept.</p>
      )}
      {data.canWrite && open === null && (
        <p>
          <button type="button" className="button" onClick={() => setOpen('expectation')}>
            {kept ? 'Write another expectation' : 'Write down what we expect to see'}
          </button>{' '}
          <button type="button" className="button" onClick={() => setOpen('decision')}>
            {data.decision.current ? 'Record another decision' : 'Record the Learn decision'}
          </button>
        </p>
      )}
      {data.canWrite && open === 'decision' && (
        <DecisionForm path={path} expected={kept?.lines ?? []} onKept={done} onCancel={() => setOpen(null)} />
      )}
      {data.canWrite && open === 'expectation' && (
        <ExpectationForm path={path} onKept={done} onCancel={() => setOpen(null)} />
      )}
    </section>
  );
}

/** What a release's page says of one slice's expectation: one plain line. */
export function ReleaseLearnLine({ learn }: { learn: LearnList['slices'][number] }) {
  if (learn.unreadable && !learn.expectation) {
    return <p className="release-item-reason">Expected: the note on the ticket could not be read.</p>;
  }
  const kept = learn.expectation;
  return (
    <p className="release-item-reason">
      {kept
        ? `Expected: ${kept.lines.map((one) => expectationLineSaid(one)).join(' ')} ${reviewSaid(kept.reviewOn, kept.review)}`
        : 'Expected: nothing is written down.'}
    </p>
  );
}

/**
 * What the slices of one release are expected to show, read once and apart from the pack. Null
 * until it is in, and when it cannot be read: the page then says nothing of it.
 */
export function useLearnList(keys: readonly string[]): Map<string, LearnList['slices'][number]> | null {
  const [held, setHeld] = useState<Map<string, LearnList['slices'][number]> | null>(null);
  const wanted = keys.slice(0, 50).join(',');
  useEffect(() => {
    let live = true;
    if (wanted === '') return;
    void (async () => {
      try {
        const list = await learnRequest(`/api/learn?keys=${encodeURIComponent(wanted)}`, LearnListSchema);
        if (live) setHeld(new Map(list.slices.map((one) => [one.key, one])));
      } catch {
        // Said nothing of: the page is as it was without it.
      }
    })();
    return () => {
      live = false;
    };
  }, [wanted]);
  return held;
}
