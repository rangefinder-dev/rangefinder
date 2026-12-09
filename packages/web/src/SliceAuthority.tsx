import { type SliceAuthority as Page, SliceAuthoritySchema } from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { errorMessage, useLoad } from './load';
import { heedNotice, shownHeaders } from './slice-shown';

/*
 * Authority agreed at commitment (the book's chapter 18): in a sentence each, what the slice owner
 * settles alone, what goes up, and the real decider. Kept as a note on the slice's ticket, in a
 * person's name. The slice owner is the one the claim records; none is asked for here. Advice
 * only: a slice is never held for it.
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

async function request(path: string, body?: unknown): Promise<Page> {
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
  const parsed = SliceAuthoritySchema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

function explain(error: unknown): string {
  if (error instanceof Refused && error.reason) return error.reason;
  if (error instanceof ApiError && error.code === 'writes_off') {
    return 'Writing to the tracker is switched off here, so this cannot be kept.';
  }
  if (error instanceof ApiError) return errorMessage(error);
  return 'That could not be done just now.';
}

export function SliceAuthority({
  sliceKey,
  onRecorded,
  given,
}: {
  sliceKey: string;
  onRecorded?: () => void;
  /** What another request of the page already read: given, this section asks for nothing. */
  given?: Page;
}) {
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/authority`;
  const load = useCallback(() => (given ? Promise.resolve(given) : request(path)), [path, given]);
  const { state } = useLoad(load);
  const [written, setWritten] = useState<Page | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState({ ownerSettles: '', goesUp: '', decider: '' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the slice
  useEffect(() => {
    setWritten(null);
    setOpen(false);
    setTyped({ ownerSettles: '', goesUp: '', decider: '' });
    setFailure(null);
  }, [path]);

  // A section that cannot be read says nothing at all: the rest of the page stands without it.
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  if (data === null) return null;
  const note = data.note;

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const body = {
      ownerSettles: oneLine(typed.ownerSettles),
      goesUp: oneLine(typed.goesUp),
      decider: oneLine(typed.decider),
    };
    if (body.ownerSettles === '' || body.goesUp === '' || body.decider === '') {
      setFailure('Say all three: what the owner settles alone, what goes up, and who the real decider is.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const answer = await request(path, body);
      forgetAfterWrite();
      setWritten(answer);
      setOpen(false);
      onRecorded?.();
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  };
  const field = (name: 'ownerSettles' | 'goesUp' | 'decider', label: string, long: boolean) => (
    <div>
      <label htmlFor={`${id}-${name}`}>{label}</label>
      {long ? (
        <textarea
          id={`${id}-${name}`}
          rows={2}
          value={typed[name]}
          onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
        />
      ) : (
        <input
          id={`${id}-${name}`}
          type="text"
          className="spec-input"
          value={typed[name]}
          onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
        />
      )}
    </div>
  );

  return (
    <section>
      <h2>Authority at commitment</h2>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {data.advice.map((line) => (
        <p key={line} className="muted">
          {line}
        </p>
      ))}
      {note ? (
        <>
          {/* A person's words from a note on the ticket: text, and nothing else. */}
          <dl className="example">
            <dt>The slice owner settles alone</dt>
            <dd>{note.ownerSettles}</dd>
            <dt>What goes up</dt>
            <dd>{note.goesUp}</dd>
            <dt>The real decider</dt>
            <dd>{note.decider}</dd>
          </dl>
          <p className="muted">
            Recorded by {note.by} on {day(note.at)}.
            {(note.earlier?.length ?? 0) > 0 && ` ${note.earlier?.length} earlier, kept on the ticket.`}
          </p>
        </>
      ) : (
        <p className="muted">
          Nothing is recorded of what the slice owner settles alone, what goes up, or who the real decider is.
        </p>
      )}
      {!data.canWrite && (
        <p className="muted">Writing to the tracker is switched off here, so this cannot be kept.</p>
      )}
      {data.canWrite && !open && (
        <p>
          <button type="button" className="button" onClick={() => setOpen(true)}>
            {note ? 'Change the authority' : 'Record the authority'}
          </button>
        </p>
      )}
      {data.canWrite && open && (
        <form className="decision spec-form" onSubmit={send}>
          <p className="muted">
            One sentence each, in your name. The slice owner is the one named when the slice was claimed. Name
            the real decider where the owner is a proxy. What was there stays on the ticket.
          </p>
          {field('ownerSettles', 'What the slice owner settles alone', true)}
          {field('goesUp', 'What goes up', true)}
          {field('decider', 'The real decider', false)}
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          <p>
            <button type="submit" className="button" aria-disabled={busy}>
              Keep this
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
