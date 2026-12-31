import { type CapitalisationResponse, capitalisationText } from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { api } from './api';
import { LoadError, Loading, TableRegion, useLoad } from './load';
import { useTeam } from './team';

/*
 * Capitalisation by slice: where the days in progress went, as a share, by kind of work, by feature
 * and by slice. Read from the history the measures already read. It advises: it does not say what
 * may be capitalised, and it is of the team's system, never of a person. Text from the tracker is
 * shown as text (only keys are shown here, never titles).
 */

const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;
const percent = (n: number | null): string => (n === null ? 'n/a' : `${n}%`);

function keep(words: string, type: string, name: string, at: string): void {
  const url = URL.createObjectURL(new Blob([words], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name}-${at.slice(0, 10)}`;
  link.click();
  URL.revokeObjectURL(url);
}

function Report({ data }: { data: CapitalisationResponse }) {
  const report = data.capitalisation;
  if (report === null) {
    return (
      <>
        <p className="muted">Not known: the history could not be read.</p>
        {data.missing.map((note) => (
          <p className="muted" key={note}>
            {note}
          </p>
        ))}
      </>
    );
  }
  return (
    <>
      <p className="muted">
        Where the days in progress went, from {report.from} to {report.to}: the days from Planning to In
        testing, blocked days included. {report.advice.join(' ')}
      </p>
      {report.totalDays === null ? (
        <p>{report.notes.find((note) => note.startsWith('n/a'))}</p>
      ) : (
        <>
          <p>{days(report.totalDays)} in progress in all.</p>
          <h4>By kind of work</h4>
          <TableRegion label="Days in progress by kind of work">
            <table>
              <thead>
                <tr>
                  <th scope="col">Kind</th>
                  <th scope="col">Items</th>
                  <th scope="col">Days</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {report.kinds.map((one) => (
                  <tr key={one.kind}>
                    <th scope="row">{one.kind}</th>
                    <td>{one.items}</td>
                    <td>{one.days}</td>
                    <td>{percent(one.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
          <h4>By feature</h4>
          <TableRegion label="Days in progress by feature">
            <table>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  <th scope="col">Items</th>
                  <th scope="col">Days</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {report.features.map((one) => (
                  <tr key={one.featureKey ?? 'none'}>
                    <th scope="row">{one.featureKey ?? 'no feature known'}</th>
                    <td>{one.items}</td>
                    <td>{one.days}</td>
                    <td>{percent(one.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
          {report.featuresMore > 0 && <p className="muted">And {report.featuresMore} more features.</p>}
          <h4>By slice</h4>
          <TableRegion label="Days in progress by slice">
            <table>
              <thead>
                <tr>
                  <th scope="col">Ticket</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Feature</th>
                  <th scope="col">Days</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {report.items.map((one) => (
                  <tr key={one.key}>
                    <th scope="row">{one.key}</th>
                    <td>{one.kind}</td>
                    <td>{one.featureKey ?? 'none known'}</td>
                    <td>{one.days}</td>
                    <td>{percent(one.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
          {report.itemsMore > 0 && (
            <p className="muted">And {report.itemsMore} more, each with fewer days than those listed.</p>
          )}
        </>
      )}
      {report.notes
        .filter((note) => !note.startsWith('n/a'))
        .map((note) => (
          <p className="muted" key={note}>
            {note}
          </p>
        ))}
      {data.missing.map((note) => (
        <p className="muted" key={note}>
          {note}
        </p>
      ))}
      <p className="release-document-actions">
        <button
          type="button"
          className="button"
          onClick={() =>
            keep(
              `${capitalisationText(report).join('\n')}\n`,
              'text/plain;charset=utf-8',
              'capitalisation.txt',
              data.generatedAt,
            )
          }
        >
          Download the days in progress as text
        </button>
        <button
          type="button"
          className="button"
          onClick={() =>
            keep(
              `${JSON.stringify(data, null, 2)}\n`,
              'application/json;charset=utf-8',
              'capitalisation.json',
              data.generatedAt,
            )
          }
        >
          Download the days in progress as JSON
        </button>
      </p>
    </>
  );
}

/** Part of Reporting. A server that has no such report (an older one) shows nothing here. */
export function CapitalisationSection() {
  const { query } = useTeam();
  const load = useCallback(() => api.getCapitalisation(query), [query]);
  const { state, retry } = useLoad(load);
  if (state.status === 'loading') return <Loading>Reading where the days went</Loading>;
  if (state.status === 'failed') {
    if (state.error.status === 404) return null;
    return (
      <>
        <h2>Where the days in progress went</h2>
        <LoadError error={state.error} onRetry={retry} />
      </>
    );
  }
  return (
    <>
      <h2>Where the days in progress went</h2>
      <Report data={state.data} />
    </>
  );
}
