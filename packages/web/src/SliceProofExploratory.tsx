import {
  type ExploratoryRecord,
  ExploratoryRecordSchema,
  exploratoryTimeSaid,
  MAX_EXPLORATORY_LINE,
  MAX_EXPLORATORY_MINUTES,
  type SliceProofResponse,
  SliceProofResponseSchema,
} from '@rangefinder-dev/core/model';
import { useId, useState } from 'react';
import { z } from 'zod';
import { forgetAfterWrite } from './cache';

/**
 * The tester's exploratory time: how long they explored the slice by hand, beyond its examples, and
 * what they looked at. A person's own word, recorded only when they press the button, in their
 * name. It advises whoever decides on a release: nothing is held back, placed or counted by it.
 * Read with the rest of the Proof section, and what a record answers is the whole section again.
 */

const REFUSED: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off for this deployment, so nothing was recorded.',
  note_unreadable: 'There is a note here that could not be read, so nothing was written over it.',
};

/** Minutes as the box holds them: a whole number from nought up, or null. */
function minutesOf(text: string): number | null {
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const minutes = Number(text.trim());
  return minutes <= MAX_EXPLORATORY_MINUTES ? minutes : null;
}

export function ExploratoryTime({
  sliceKey,
  exploratory,
  canWrite,
  onDone,
}: {
  sliceKey: string;
  exploratory: ExploratoryRecord | undefined;
  canWrite: boolean;
  onDone(next: SliceProofResponse): void;
}) {
  const [minutes, setMinutes] = useState('');
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const minutesId = useId();
  const lineId = useId();
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/proof/exploratory`;
  const typed = minutesOf(minutes);
  const record = async () => {
    if (typed === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ minutes: typed, line: line.trim() }),
      });
      forgetAfterWrite();
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const { error, reason } = (body ?? {}) as { error?: unknown; reason?: unknown };
        setFailure(
          typeof reason === 'string'
            ? reason.slice(0, 600)
            : (REFUSED[String(error)] ?? 'The exploratory time could not be recorded just now.'),
        );
        return;
      }
      // The whole Proof section as the server now has it, where it sent that; else just the record.
      const whole = SliceProofResponseSchema.safeParse(body);
      const part = z.object({ exploratory: ExploratoryRecordSchema }).safeParse(body);
      if (whole.success) onDone(whole.data);
      else if (part.success) onDone(part.data as SliceProofResponse);
      setMinutes('');
      setLine('');
    } catch {
      setFailure('Rangefinder could not be reached.');
    } finally {
      setBusy(false);
    }
  };
  const said = exploratory;
  return (
    <section aria-label="Exploratory time">
      <h3>Exploratory time</h3>
      <p className="muted">
        How long the tester explored this slice by hand, beyond its examples. Recorded by a person, in their
        name. It advises whoever decides on a release. Nothing is held back by it.
      </p>
      <p>
        {said ? (
          <>
            Exploratory time: {exploratoryTimeSaid(said.minutes)}.{said.line ? ` ${said.line}` : ''}{' '}
            <span className="muted">
              ({said.by}, {said.at.slice(0, 10)})
            </span>
          </>
        ) : (
          'Exploratory time: not said.'
        )}
      </p>
      {canWrite && (
        <div className="decision">
          <label htmlFor={minutesId}>Minutes spent exploring</label>{' '}
          <input
            id={minutesId}
            type="number"
            min={0}
            max={MAX_EXPLORATORY_MINUTES}
            step={1}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />{' '}
          <label htmlFor={lineId}>What was looked at, in a line</label>{' '}
          <input
            id={lineId}
            type="text"
            maxLength={MAX_EXPLORATORY_LINE}
            value={line}
            onChange={(event) => setLine(event.target.value)}
          />{' '}
          <button type="button" className="button" disabled={busy || typed === null} onClick={record}>
            Record exploratory time
          </button>
        </div>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </section>
  );
}
