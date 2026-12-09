import { checkpointRows, historyFromSays } from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useId, useState } from 'react';
import { api } from './api';
import { LoadError, Loading, TableRegion, useLoad } from './load';
import { useTeam } from './team';

function Result({ since }: { since: string }) {
  const { query } = useTeam();
  const load = useCallback(() => api.getCheckpoint(query, since), [query, since]);
  const { state, retry } = useLoad(load);
  if (state.status === 'loading') return <Loading>Reading the six weeks</Loading>;
  if (state.status === 'failed') {
    if (state.error.code === 'bad_period') {
      return (
        <p className="notice notice-error" role="alert">
          That is not a day the checkpoint can use: give the day as YYYY-MM-DD, not after today.
        </p>
      );
    }
    return <LoadError error={state.error} onRetry={retry} />;
  }
  const { checkpoint, missing, historyFrom } = state.data;
  return (
    <>
      {historyFrom !== undefined && <p className="notice">{historyFromSays(historyFrom)}</p>}
      {missing.length > 0 && (
        <ul className="muted">
          {missing.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {checkpoint === null ? (
        <p className="muted">The checkpoint is not known: what could not be read is said above.</p>
      ) : (
        <CheckpointTable checkpoint={checkpoint} />
      )}
    </>
  );
}

function CheckpointTable({
  checkpoint,
}: {
  checkpoint: NonNullable<Awaited<ReturnType<typeof api.getCheckpoint>>['checkpoint']>;
}) {
  const { rows, whys } = checkpointRows(checkpoint);
  const day = (iso: string): string => iso.slice(0, 10);
  const last = (iso: string): string => new Date(Date.parse(iso) - 1).toISOString().slice(0, 10);
  return (
    <>
      <p className="muted">
        The six whole weeks from {checkpoint.first}, Monday to Sunday in UTC, beside the six before.
      </p>
      <TableRegion label="Six-week checkpoint">
        <table aria-label="Six-week checkpoint">
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">
                Six weeks before ({day(checkpoint.before.since)} to {last(checkpoint.before.until)})
              </th>
              <th scope="col">
                Six weeks from {checkpoint.first} (to {last(checkpoint.after.until)})
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((one) => (
              <tr key={one.name}>
                <th scope="row">{one.name}</th>
                <td>{one.before}</td>
                <td>{one.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>
      {whys.length > 0 && (
        <ul className="muted">
          {whys.map((why) => (
            <li key={why}>{why}</li>
          ))}
        </ul>
      )}
      <h3>For the team to talk through</h3>
      <ul>
        {checkpoint.questions.map((question) => (
          <li key={question}>{question}</li>
        ))}
      </ul>
      <ul className="muted">
        {checkpoint.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </>
  );
}

/**
 * The six-week checkpoint: the six weeks from the day a team began beside the six before. Nothing
 * is read until a day is given. Report only: no score, no target, and never per person.
 */
export function CheckpointSection() {
  const dayId = useId();
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (typed !== '') setAsked(typed);
  };
  return (
    <section aria-labelledby="checkpoint-heading">
      <h2 id="checkpoint-heading">Six-week checkpoint</h2>
      <p className="muted">
        For the review after a team has used the new way for six weeks: cycle time, throughput, weeks over a
        limit, rework, defects and the unplanned share, beside the six weeks before. It reports and does not
        score, and it is never per person.
      </p>
      <form onSubmit={submit} className="report-add">
        <label htmlFor={dayId}>The day the team began, as a date</label>{' '}
        <input id={dayId} type="date" value={typed} onChange={(event) => setTyped(event.target.value)} />{' '}
        <button type="submit" className="button" disabled={typed === ''}>
          Show the checkpoint
        </button>
      </form>
      {asked !== null && <Result since={asked} />}
    </section>
  );
}
