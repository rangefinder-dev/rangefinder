import type { BoardTopRow as TopRow } from '@rangefinder-dev/core/model';
import { Link } from 'react-router';
import { FirstDiagnosis } from './FirstDiagnosis';
import { useModules } from './modules';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';

/**
 * The Team board's top row, above the lanes: the open production incidents, and the state of the
 * main line's latest build. It comes with the board's own answer, so nothing more is asked. Advice:
 * nothing here prevents anything, and no person is on it.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "21 Nov 2026 10:00 UTC": a time everyone reads the same. */
export const utcTime = (at: string): string => {
  const when = new Date(at);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${when.getUTCDate()} ${MONTHS[when.getUTCMonth()]} ${when.getUTCFullYear()} ${two(when.getUTCHours())}:${two(when.getUTCMinutes())} UTC`;
};

function Incidents({ incidents }: { incidents: TopRow['incidents'] }) {
  // The incident page is the Operate module's: with it off there is none to open.
  const pages = useModules()?.operate === true;
  return (
    <div>
      {incidents.recognised &&
        (incidents.count === 0 ? (
          <p className="muted">No open production incidents.</p>
        ) : (
          <>
            <p>
              <strong>
                {incidents.count} open production {incidents.count === 1 ? 'incident' : 'incidents'}
              </strong>
            </p>
            <ul className="plain-list" aria-label="Open production incidents">
              {incidents.listed.map((incident) => (
                <li key={incident.key}>
                  {/* With Operate on an incident has a page here, and its ticket is one more link.
                      With it off its key opens its ticket, where the tracker gave an address. */}
                  {pages ? (
                    <Link to={`/incidents/${encodeURIComponent(incident.key)}`}>{incident.key}</Link>
                  ) : incident.url === null ? (
                    <strong>{incident.key}</strong>
                  ) : (
                    <TrackerLink url={incident.url} name={`Open ${incident.key}`}>
                      {incident.key}
                    </TrackerLink>
                  )}{' '}
                  {incident.title}
                  {pages && incident.url !== null && (
                    <>
                      {' '}
                      <TrackerLink url={incident.url} name={`Open ${incident.key}`}>
                        (ticket)
                      </TrackerLink>
                    </>
                  )}
                  {incident.stage !== null && <span className="muted"> ({stageLabel(incident.stage)})</span>}
                  {incident.noTeam && <span className="muted"> No team: needs routing</span>}
                </li>
              ))}
            </ul>
            {incidents.notListed > 0 && (
              <p className="muted">
                {incidents.notListed} more {incidents.notListed === 1 ? 'is' : 'are'} not listed.
              </p>
            )}
          </>
        ))}
      {incidents.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
    </div>
  );
}

function Build({ build }: { build: TopRow['build'] }) {
  const operate = useModules()?.operate === true;
  return (
    <div>
      <p className={build.state === 'red' ? 'board-flagged' : undefined}>{build.words}</p>
      {/* Held on the server for a short time: said as of when the oldest reading was made. */}
      {build.asOf !== null && <p className="muted">Build as of {utcTime(build.asOf).slice(-9)}.</p>}
      {build.repos
        .filter((repo) => repo.mergedWhileRed.length > 0)
        .map((repo) => (
          <div key={repo.repo}>
            <p className="muted">Reached the main line while red in {repo.repo}:</p>
            <ul
              className="plain-list"
              aria-label={`Commits that reached the main line while red in ${repo.repo}`}
            >
              {repo.mergedWhileRed.map((merge) => (
                <li key={`${merge.at} ${merge.title}`}>
                  {merge.title} ({utcTime(merge.at)})
                </li>
              ))}
            </ul>
          </div>
        ))}
      {operate &&
        build.repos
          .filter((repo) => repo.state === 'red')
          .map((repo) => (
            <details key={repo.repo}>
              <summary>First diagnosis of the red build in {repo.repo}</summary>
              <FirstDiagnosis build={repo.repo} />
            </details>
          ))}
    </div>
  );
}

export function BoardTopRow({ row }: { row: TopRow | undefined }) {
  // A server from before the top row: there is nothing to draw.
  if (row === undefined) return null;
  return (
    <section className="board-note board-top-row" aria-label="Production incidents and the build">
      <Incidents incidents={row.incidents} />
      <Build build={row.build} />
      <p className="muted">Read {utcTime(row.asOf)}.</p>
    </section>
  );
}
