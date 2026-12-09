import {
  MAX_POSITION_WHY,
  type PositionWhyResponse,
  PositionWhyResponseSchema,
  PositionWhyWithCardSchema,
  type SliceAuthority,
  type SliceCardResponse,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { errorMessage, useLoad } from './load';
import { heedNotice, shownHeaders } from './slice-shown';

/*
 * Why a slice is where it is in the order: one line by a person, on why this is ahead of what
 * follows. Kept as a note on the slice's ticket. It is shown as plain text, with who wrote it
 * and what it was ahead of then; when the order has changed since, the page says so and leaves
 * the why as it is. Only a person writing another ever changes it.
 */

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const day = (at: string): string => at.slice(0, 10);

class Refused extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
  ) {
    super(status, code);
  }
}

async function request(
  path: string,
  body?: unknown,
  withCard = false,
): Promise<
  PositionWhyResponse & { card?: SliceCardResponse | undefined; authority?: SliceAuthority | undefined }
> {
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
  if (!response.ok) {
    const { error, reason } = (answer ?? {}) as { error?: unknown; reason?: unknown };
    throw new Refused(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 600) : null,
    );
  }
  const parsed = (withCard ? PositionWhyWithCardSchema : PositionWhyResponseSchema).safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so a why cannot be kept.',
  bad_request: `A why is one line of plain text, at most ${MAX_POSITION_WHY} characters.`,
};
function explain(error: unknown): string {
  if (error instanceof Refused && error.reason) return error.reason;
  if (error instanceof ApiError) return SAID[error.code] ?? errorMessage(error);
  return 'That could not be done just now.';
}

export function SlicePositionWhy({
  sliceKey,
  onRecorded,
  onCard,
  onAuthority,
}: {
  sliceKey: string;
  /** Told when a why was kept, so that the gate log on the page reads again. */
  onRecorded?: () => void;
  /**
   * Given, the slice's card is asked for in the same request (both are notes on the one ticket,
   * read together) and handed over when it arrives.
   */
  onCard?: (card: SliceCardResponse) => void;
  /** Told of the slice's authority note, which arrives in the same request as the card. */
  onAuthority?: (authority: SliceAuthority) => void;
}) {
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/position-why`;
  const withCard = onCard !== undefined;
  const handCard = useRef(onCard);
  handCard.current = onCard;
  const handAuthority = useRef(onAuthority);
  handAuthority.current = onAuthority;
  const load = useCallback(async () => {
    if (!withCard) return request(path);
    const answer = await request(`${path}?with=card`, undefined, true);
    return answer;
  }, [path, withCard]);
  const { state } = useLoad(load);
  const [written, setWritten] = useState<PositionWhyResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  // Another slice: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the slice
  useEffect(() => {
    setWritten(null);
    setOpen(false);
    setTyped('');
    setFailure(null);
  }, [path]);

  const arrived = state.status === 'loaded' ? (state.data as { card?: SliceCardResponse }).card : undefined;
  useEffect(() => {
    if (arrived) handCard.current?.(arrived);
  }, [arrived]);
  const authorityArrived =
    state.status === 'loaded' ? (state.data as { authority?: SliceAuthority }).authority : undefined;
  useEffect(() => {
    if (authorityArrived) handAuthority.current?.(authorityArrived);
  }, [authorityArrived]);

  // Nothing until the answer is in; and a section that cannot be read says nothing at all: the
  // rest of the slice's page stands without it.
  if (state.status !== 'loaded' && written === null) return null;
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  if (data === null) return null;
  const kept = data.positionWhy;

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const why = oneLine(typed);
    if (why === '') {
      setFailure('Say why first.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const answer = await request(path, { why });
      forgetAfterWrite();
      setWritten(answer);
      setOpen(false);
      setTyped('');
      onRecorded?.();
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>Why this position</h2>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {kept ? (
        <>
          {/* A person's words from a note on the ticket: text, and nothing else. */}
          <p>{kept.why}</p>
          {kept.orderChanged ? (
            <p className="notice">
              Written when this was ahead of {kept.above}. The order has changed since
              {data.below ? `: it is ahead of ${data.below} now` : ''}. Nothing has changed the why. Write
              another if it no longer holds.
            </p>
          ) : (
            <p className="muted">
              Written by {kept.by} on {day(kept.at)}
              {kept.above ? `, when this was ahead of ${kept.above}` : ', when nothing was below it'}.
            </p>
          )}
          {kept.earlier.length > 0 && (
            <>
              <h3>Earlier</h3>
              {/* Writing another deletes nothing: the ones before it stay, as they were written. */}
              <ul aria-label="Earlier whys" className="spec-list">
                {kept.earlier.map((one) => (
                  <li key={`${one.at}:${one.why}`}>
                    {one.why}{' '}
                    <span className="muted">
                      Written by {one.by} on {day(one.at)}
                      {one.above ? `, when this was ahead of ${one.above}` : ', when nothing was below it'}.
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="muted">
          Nobody has written why this slice is where it is in the order.
          {data.below ? ` It is ahead of ${data.below} now.` : ''}
        </p>
      )}
      {!data.canWrite && (
        <p className="muted">Writing to the tracker is switched off here, so a why cannot be kept.</p>
      )}
      {data.canWrite && !open && (
        <p>
          <button type="button" className="button" onClick={() => setOpen(true)}>
            {kept ? 'Write another why' : 'Say why this is ahead of what follows'}
          </button>
        </p>
      )}
      {data.canWrite && open && (
        <form className="decision spec-form" onSubmit={send}>
          <p className="muted">
            One line, in your name: the rule, the risk, the cost or the number that puts this slice ahead of
            what follows it. It is kept as a note on the ticket with the slice just below it now, and is shown
            on the Upstream board and the roadmap. Nothing changes it but a person writing another.
          </p>
          <div>
            <label htmlFor={`${id}-why`}>Why this is ahead of what follows</label>
            <textarea
              id={`${id}-why`}
              rows={2}
              maxLength={MAX_POSITION_WHY * 2}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          <p>
            <button type="submit" className="button" aria-disabled={busy}>
              Keep this why
            </button>{' '}
            <button
              type="button"
              className="button"
              onClick={() => {
                setOpen(false);
                setFailure(null);
              }}
            >
              Cancel
            </button>
          </p>
        </form>
      )}
    </section>
  );
}
