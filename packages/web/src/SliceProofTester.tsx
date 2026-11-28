import {
  type SliceProofResponse,
  SliceProofResponseSchema,
  type TesterAnswers,
  TesterAnswersSchema,
} from '@rangefinder-dev/core/model';
import { useEffect, useId, useState } from 'react';
import { z } from 'zod';
import { forgetAfterWrite } from './cache';

/**
 * The tester's two questions about a slice's proof. Each is answered yes or no with a line, by a
 * person, or left as "not said". They advise whoever decides on a release: nothing on any page is
 * held back, placed or counted by them.
 */

const QUESTIONS = [
  {
    id: 'automated-build',
    field: 'automatedBuild',
    asks: 'Are the tests part of the automated build?',
    short: 'Tests part of the automated build',
  },
  {
    id: 'left-by-hand',
    field: 'leftByHand',
    asks: 'Is anything left to test by hand?',
    short: 'Anything left to test by hand',
  },
] as const;

type Choice = 'yes' | 'no' | 'not-said';

function Question({
  sliceKey,
  question,
  tester,
  canWrite,
  onDone,
}: {
  sliceKey: string;
  question: (typeof QUESTIONS)[number];
  tester: TesterAnswers;
  canWrite: boolean;
  onDone(next: SliceProofResponse): void;
}) {
  const answer = tester[question.field];
  const [choice, setChoice] = useState<Choice | null>(null);
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const lineId = useId();
  const name = useId();

  const record = async () => {
    if (choice === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(`/api/slices/${encodeURIComponent(sliceKey)}/proof/tester`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          question: question.id,
          answer: choice,
          line: choice === 'not-said' ? '' : line.trim(),
        }),
      });
      forgetAfterWrite();
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const { error, reason } = (body ?? {}) as { error?: unknown; reason?: unknown };
        setFailure(
          typeof reason === 'string'
            ? reason.slice(0, 600)
            : error === 'writes_off'
              ? 'Writing to the tracker is switched off for this deployment, so nothing was recorded.'
              : 'The answer could not be recorded just now.',
        );
        return;
      }
      // The whole Proof section as the server now has it, where it sent that; else just the answers.
      const whole = SliceProofResponseSchema.safeParse(body);
      const part = z.object({ tester: TesterAnswersSchema }).safeParse(body);
      if (whole.success) onDone(whole.data);
      else if (part.success) onDone(part.data as SliceProofResponse);
      setChoice(null);
      setLine('');
    } catch {
      setFailure('Rangefinder could not be reached.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset>
      <legend>{question.asks}</legend>
      <p>
        {answer ? (
          <>
            {answer.answer === 'yes' ? 'Yes' : 'No'}
            {answer.line ? `: ${answer.line}` : '.'}{' '}
            <span className="muted">
              ({answer.by}, {answer.at.slice(0, 10)})
            </span>
          </>
        ) : (
          'Not said.'
        )}
      </p>
      {canWrite && (
        <div className="decision">
          {(['yes', 'no', 'not-said'] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name={name}
                value={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
              />{' '}
              {value === 'yes' ? 'Yes' : value === 'no' ? 'No' : 'Not said'}{' '}
            </label>
          ))}
          <label htmlFor={lineId}>In a line</label>{' '}
          <input
            id={lineId}
            type="text"
            maxLength={300}
            value={line}
            disabled={choice === 'not-said'}
            onChange={(event) => setLine(event.target.value)}
          />{' '}
          <button type="button" className="button" disabled={busy || choice === null} onClick={record}>
            Record this answer
          </button>
        </div>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </fieldset>
  );
}

export function TesterQuestions({
  sliceKey,
  tester,
  canWrite,
  onDone,
}: {
  sliceKey: string;
  tester: TesterAnswers;
  canWrite: boolean;
  onDone(next: SliceProofResponse): void;
}) {
  return (
    <section aria-label="The tester's two questions">
      <h3>The tester&apos;s two questions</h3>
      <p className="muted">
        Answered by a person, in their name. They advise whoever decides on a release. Nothing is held back by
        them.
      </p>
      {QUESTIONS.map((question) => (
        <Question
          key={question.id}
          sliceKey={sliceKey}
          question={question}
          tester={tester}
          canWrite={canWrite}
          onDone={onDone}
        />
      ))}
    </section>
  );
}

/** The two answers in two plain lines, for beside a slice on a release's page. */
export function ReleaseTesterLines({ tester }: { tester: TesterAnswers }) {
  return (
    <>
      {QUESTIONS.map((question) => {
        const answer = tester[question.field];
        return (
          <p key={question.id} className="release-item-reason">
            {question.short}:{' '}
            {answer ? `${answer.answer}.${answer.line ? ` ${answer.line}` : ''}` : 'not said.'}
          </p>
        );
      })}
    </>
  );
}

const ListSchema = z.object({
  slices: z.array(z.object({ key: z.string(), tester: TesterAnswersSchema })),
});

/**
 * The answers for the slices of one release, read once. Null until they are in, and when they
 * cannot be read: the page then says nothing of them, and is otherwise as it was.
 */
export function useTesterAnswers(keys: readonly string[]): Map<string, TesterAnswers> | null {
  const [answers, setAnswers] = useState<Map<string, TesterAnswers> | null>(null);
  const wanted = keys.slice(0, 50).join(',');
  useEffect(() => {
    let live = true;
    if (wanted === '') return;
    void (async () => {
      try {
        const response = await fetch(`/api/proof/tester?keys=${encodeURIComponent(wanted)}`, {
          headers: { accept: 'application/json' },
        });
        if (!response.ok) return;
        const parsed = ListSchema.safeParse(await response.json().catch(() => undefined));
        if (live && parsed.success) setAnswers(new Map(parsed.data.slices.map((s) => [s.key, s.tester])));
      } catch {
        // Said nothing of: the page is as it was without them.
      }
    })();
    return () => {
      live = false;
    };
  }, [wanted]);
  return answers;
}
