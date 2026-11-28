import { PlanContextResponseSchema } from '@rangefinder-dev/core/model';
import { useState } from 'react';
import { z } from 'zod';

/**
 * The check of the context pack, for the person to read before the pack goes to an agent: is it
 * clear, can the agent act on it, is it true, is it lean, should the agent have this at all. Five
 * lines, each met, not met or not checked. It advises: nothing here stops the pack being sent.
 */

const LineSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(['met', 'not met', 'not checked']),
  why: z.string(),
});
type Line = z.infer<typeof LineSchema>;

async function read<T>(
  path: string,
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
  post = false,
) {
  try {
    const response = await fetch(path, {
      headers: { accept: 'application/json', ...(post ? { 'content-type': 'application/json' } : {}) },
      ...(post ? { method: 'POST', body: '{}' } : {}),
    });
    if (!response.ok) return null;
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    return parsed.success ? (parsed.data as T) : null;
  } catch {
    return null;
  }
}

export function PackCheck({
  contextPath,
  canAskModel,
}: {
  contextPath: string;
  /** A model is configured: "clear" may then be put to it, once, when the person asks. */
  canAskModel: boolean;
}) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const check = async () => {
    setBusy(true);
    setFailure(null);
    const pack = await read<z.infer<typeof PlanContextResponseSchema>>(
      contextPath,
      PlanContextResponseSchema,
    );
    if (pack && pack.check.length > 0) {
      setLines(pack.check);
      setAsked(false);
    } else setFailure('The context pack could not be checked just now.');
    setBusy(false);
  };
  const askClear = async () => {
    setBusy(true);
    setFailure(null);
    const line = await read<Line>(`${contextPath}/clear`, LineSchema, true);
    if (line) {
      setLines((now) => (now ? now.map((one) => (one.id === 'clear' ? line : one)) : now));
      setAsked(true);
    } else setFailure('The model could not be asked just now.');
    setBusy(false);
  };

  /** What should not be given to an agent is not sent to a model by this check either. */
  const withheld = lines?.some((line) => line.id === 'should-have' && line.status === 'not met') === true;

  return (
    <div>
      <p>
        <button type="button" className="button" disabled={busy} onClick={check}>
          Check the context pack
        </button>{' '}
        <span className="muted">
          Before it goes to an agent: is it clear, can the agent act on it, is it true, is it lean, should the
          agent have this at all.
        </span>
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {lines && (
        <>
          <ul aria-label="The check of the context pack">
            {lines.map((line) => (
              <li key={line.id}>
                <strong>
                  {line.label}, {line.status}:
                </strong>{' '}
                {line.why}
              </li>
            ))}
          </ul>
          {canAskModel && withheld && (
            <p className="muted">
              A model is not asked whether it is clear while &quot;Should have this&quot; is not met: this
              check does not send such a pack to a model. Giving the pack to an agent yourself is still yours
              to decide.
            </p>
          )}
          {canAskModel && !asked && !withheld && (
            <p>
              <button type="button" className="button" disabled={busy} onClick={askClear}>
                Ask a model whether it is clear
              </button>{' '}
              <span className="muted">One call to the model, given the pack and nothing else.</span>
            </p>
          )}
          <p className="muted">
            This check advises. Whether to give the pack to an agent is yours to decide.
          </p>
        </>
      )}
    </div>
  );
}
