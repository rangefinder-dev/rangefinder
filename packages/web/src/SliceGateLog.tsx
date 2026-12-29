import { useCallback, useRef } from 'react';
import { api } from './api';
import { LinkedText } from './LinkedText';
import { ErrorHelp, errorMessage, TableRegion, useLoad } from './load';

/** The log keeps time to the minute in UTC; it is shown the same way, so it reads alike for everyone. */
const when = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

/**
 * What passed through Rangefinder's gates for the slice. It loads apart from the slice, so a failure
 * here leaves only its own message. Everything in it is shown as plain text: it is read back from a
 * note on the ticket that people can edit. An https address in what was recorded is a link that
 * shows that address.
 */
export function SliceGateLog({
  sliceKey,
  version = 0,
}: {
  sliceKey: string;
  /** Goes up when something on the page has just been recorded for the slice: the log is read again. */
  version?: number;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is a reason to read again
  const load = useCallback(() => api.getSliceGateLog(sliceKey), [sliceKey, version]);
  const { state: now, retry } = useLoad(load);
  /** What was last shown for this slice: it stays while the log is read again, so the page does not jump. */
  const shown = useRef<{ sliceKey: string; state: typeof now } | null>(null);
  if (now.status !== 'loading') shown.current = { sliceKey, state: now };
  const state = now.status === 'loading' && shown.current?.sliceKey === sliceKey ? shown.current.state : now;

  // Nothing until the answer is in, so the section does not flash a state it is about to leave.
  if (state.status === 'loading') return null;

  // Two acts in one minute by one person can read the same, so a row is told apart by its place.
  const rows = state.status === 'loaded' ? state.data.entries.map((entry, place) => ({ entry, place })) : [];

  return (
    <section>
      <h2>Gate log</h2>
      {state.status === 'failed' && (
        <p className="muted">
          {errorMessage(state.error)} <ErrorHelp error={state.error} />{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {state.status === 'loaded' &&
        (rows.length === 0 ? (
          <p className="muted">Nothing has been recorded for this slice yet.</p>
        ) : (
          <TableRegion label="Gate log">
            <table>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ entry, place }) => (
                  <tr key={`${place}:${entry.at}`}>
                    <td className="key">
                      <time dateTime={entry.at}>{when(entry.at)}</time>
                    </td>
                    <td>{entry.by}</td>
                    <td>
                      <LinkedText text={entry.what} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
        ))}
    </section>
  );
}
