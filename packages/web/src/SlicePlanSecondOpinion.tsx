import { useEffect, useState } from 'react';
import { z } from 'zod';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';

/**
 * "Ask for a second opinion" on the plan kept for a slice. A model is given only the plan and the
 * standing guidance and asked three questions; its answer is shown here as advice, beside what the
 * rules say of the plan. Nothing is kept unless the person keeps it, and nothing here can change
 * the plan or its approval.
 */

const StateSchema = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  leftToday: z.number().nullable(),
  kept: z.object({ text: z.string(), by: z.string().nullable() }).nullable(),
});
type State = z.infer<typeof StateSchema>;

const AnswerSchema = z.object({
  /** What "keep" names: issued by the server for the opinion it produced. The words are never sent back. */
  id: z.string(),
  planHash: z.string(),
  notices: z.array(z.string()).default([]),
  opinion: z.object({
    sections: z.array(z.object({ id: z.string(), heading: z.string(), points: z.array(z.string()) })).max(3),
  }),
});
type Answer = z.infer<typeof AnswerSchema>;

type Sent<T> = { ok: true; data: T } | { ok: false; reason: string };

async function send<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<Sent<T>> {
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

export function SecondOpinion({
  sliceKey,
  canWrite,
}: {
  /** Give it the plan's hash as its key: an answer is for one plan, and another plan starts again. */
  sliceKey: string;
  canWrite: boolean;
}) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/plan/second-opinion`;
  const [state, setState] = useState<State | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void send(base, StateSchema).then((got) => {
      if (live) setState(got.ok ? got.data : null);
    });
    return () => {
      live = false;
    };
  }, [base]);

  if (!state) return null;

  const ask = async () => {
    setBusy(true);
    setFailure(null);
    const got = await send(base, AnswerSchema, {});
    if (got.ok) {
      setAnswer(got.data);
      setState((now) =>
        now && now.leftToday !== null ? { ...now, leftToday: Math.max(0, now.leftToday - 1) } : now,
      );
    } else setFailure(got.reason);
    setBusy(false);
  };
  const keep = async () => {
    if (!answer) return;
    setBusy(true);
    setFailure(null);
    const got = await send(`${base}/keep`, StateSchema, { id: answer.id });
    forgetAfterWrite();
    if (got.ok) {
      setState(got.data);
      setAnswer(null);
    } else setFailure(got.reason);
    setBusy(false);
  };

  return (
    <section aria-label="A second opinion on the plan">
      <h3>A second opinion</h3>
      {state.available ? (
        <p>
          <button type="button" className="button" disabled={busy} onClick={ask}>
            {busy ? 'Asking' : answer ? 'Ask again' : 'Ask for a second opinion'}
          </button>{' '}
          <span className="muted">
            A model is given only this plan and the standing guidance, not how the plan was drafted, and is
            asked three questions.
            {state.leftToday !== null &&
              ` You may ask ${state.leftToday} more ${state.leftToday === 1 ? 'time' : 'times'} today.`}
          </span>
        </p>
      ) : (
        <p className="muted">{state.reason ?? 'A second opinion cannot be asked for here.'}</p>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {answer && (
        <div>
          {answer.opinion.sections.map((section) => (
            <div key={section.id}>
              <h4>{section.heading}</h4>
              {section.points.length === 0 ? (
                <p className="muted">Nothing raised.</p>
              ) : (
                <ul>
                  {section.points.map((point) => (
                    <li key={point}>
                      <LinkedText text={point} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {answer.notices.map((notice) => (
            <p key={notice} className="muted">
              {notice}
            </p>
          ))}
          <p className="muted">
            This is advice. It changes nothing: not the plan, and not its approval. It is not kept unless you
            keep it.
          </p>
          {canWrite && (
            <p>
              <button type="button" className="button" disabled={busy} onClick={keep}>
                Keep this as a note on the slice
              </button>
            </p>
          )}
        </div>
      )}
      {state.kept && (
        <section aria-label="The second opinion kept on this slice">
          <p className="muted">
            {state.kept.by ? `Kept by ${state.kept.by}.` : 'Kept on the slice.'} A note on the ticket: advice,
            and no part of the plan.
          </p>
          <p className="finding-body">
            <LinkedText text={state.kept.text} />
          </p>
        </section>
      )}
    </section>
  );
}
