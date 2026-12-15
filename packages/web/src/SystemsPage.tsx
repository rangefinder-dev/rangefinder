import type { EnvironmentMapPage } from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { api } from './api';
import { LoadError, Loading, TableRegion, useLoad, usePageTitle } from './load';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * The environment map: which of the team's environments talks to a stand-in for another team's
 * system and which to the real one, how each marks its test data, and who owns the slot. It is
 * the config file's, with its owner named in it: this page shows it and offers nothing to change.
 */
function TheMap({ map }: { map: EnvironmentMapPage }) {
  return (
    <>
      <p>Kept by: {map.owner}.</p>
      <p className="muted">{map.changed}</p>
      <TableRegion label="Environments">
        <table aria-label="Environments">
          <thead>
            <tr>
              <th scope="col">Environment</th>
              <th scope="col">Talks to</th>
              <th scope="col">Which system</th>
              <th scope="col">How its test data is marked</th>
              <th scope="col">Who owns the slot</th>
              <th scope="col">Available</th>
            </tr>
          </thead>
          <tbody>
            {map.environments.map((one) => (
              <tr key={one.name}>
                <th scope="row">{one.name}</th>
                <td>
                  {one.talksTo}
                  {one.standInChecked !== null && `. ${one.standInChecked}`}
                </td>
                <td>{one.system}</td>
                <td>{one.dataIdentifier}</td>
                <td>{one.slotOwner}</td>
                <td>{one.available}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>
      {map.findings.length > 0 && (
        <Panel title="Pointed out">
          <ul aria-label="Pointed out">
            {map.findings.map((finding) => (
              <li key={finding}>{finding}</li>
            ))}
          </ul>
        </Panel>
      )}
      <p className="muted">
        Keeping a stand-in honest (checking it against the real system on a schedule) is the team's own job:
        Rangefinder runs no such check and only shows the date the config file gives.
      </p>
    </>
  );
}

export function SystemsPage() {
  usePageTitle('Environment map');
  const load = useCallback(() => api.getSystems(), []);
  const { state, retry } = useLoad(load);
  return (
    <section className="page">
      <PageHeader title="Environment map" />
      {state.status === 'loading' && <Loading>Loading the environment map</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        (state.data.environmentMap === null ? (
          <p>
            The config file holds no environment map. One is set under systems.environmentMap, by whoever
            keeps the config file.
          </p>
        ) : (
          <TheMap map={state.data.environmentMap} />
        ))}
    </section>
  );
}
