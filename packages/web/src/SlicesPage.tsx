import type { SliceSummary } from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { LoadError, Loading, Problems, StagePill, TableRegion, useLoad, usePageTitle } from './load';
import { useTeam } from './team';

function progressText({ total, teamDone }: SliceSummary['progress']): string {
  return total === 0 ? 'No tasks yet' : `${teamDone} of ${total} tasks done`;
}

function SlicesTable({ slices }: { slices: SliceSummary[] }) {
  return (
    <TableRegion label="Slices">
      <table>
        <thead>
          <tr>
            <th scope="col">Slice</th>
            <th scope="col">Title</th>
            <th scope="col">Feature</th>
            <th scope="col">Stage</th>
            <th scope="col">Progress</th>
          </tr>
        </thead>
        <tbody>
          {slices.map((slice) => (
            <tr key={slice.key}>
              <td className="key">
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>
              </td>
              <td>{slice.title}</td>
              <td>{slice.feature ? slice.feature.title : <span className="muted">None</span>}</td>
              <td>
                <StagePill stage={slice.stage} />
              </td>
              <td className="nowrap">{progressText(slice.progress)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

export function SlicesPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.listSlices(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Slices in flight');

  return (
    <section>
      <h1>Slices in flight</h1>
      {state.status === 'loading' && <Loading>Loading slices</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Problems problems={state.data.problems} />}
      {state.status === 'loaded' &&
        (state.data.slices.length === 0 ? (
          <p className="notice">No slices in flight</p>
        ) : (
          <SlicesTable slices={state.data.slices} />
        ))}
    </section>
  );
}
