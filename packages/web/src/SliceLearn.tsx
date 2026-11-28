import {
  type Expectation,
  type ExpectationLine,
  expectationLineSaid,
  type LearnList,
  LearnListSchema,
  type LearnResponse,
  LearnResponseSchema,
  MAX_EXPECTATION,
  MAX_EXPECTATION_LINES,
  MAX_EXPECTATION_MEASURED,
  MAX_EXPECTATION_NUMBER,
  type ReviewDateSaid,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { ApiError } from './api';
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
  const [open, setOpen] = useState<'expectation' | null>(null);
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
      {!data.canWrite && (
        <p className="muted">Writing to the tracker is switched off here, so nothing can be kept.</p>
      )}
      {data.canWrite && open === null && (
        <p>
          <button type="button" className="button" onClick={() => setOpen('expectation')}>
            {kept ? 'Write another expectation' : 'Write down what we expect to see'}
          </button>
        </p>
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
