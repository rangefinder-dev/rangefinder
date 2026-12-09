import {
  DEPLOYMENT_COLUMN_WORDS,
  DEPLOYMENT_COLUMNS,
  DEPLOYMENT_ROW_WORDS,
  DEPLOYMENT_ROWS,
  type DeploymentBoardResponse,
  type DeploymentCard,
} from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { releaseApi } from './release-api';
import { TrackerLink } from './TrackerLink';
import './release-board.css';

const day = (at: string): string => at.slice(0, 10);

function Card({ card, markerLabel }: { card: DeploymentCard; markerLabel: string }) {
  return (
    <li className="deployment-card">
      <span className="key">
        <TrackerLink url={card.url} name={card.key}>
          {card.key}
        </TrackerLink>
      </span>{' '}
      <span>{card.title}</span>{' '}
      <span className="muted">
        {card.kind === 'defect' ? 'defect' : 'task'}
        {card.priority ? `, ${card.priority}` : ''}
      </span>
      {card.marker === 'dark' && <span className="chip"> {markerLabel}</span>}
      {card.marker === 'proved' && <span className="chip"> Proved</span>}
      {card.blocked && (
        <span className="notice">
          {' '}
          Blocked: {card.blocked.what}
          {card.blocked.waitingOn ? `, waiting on ${card.blocked.waitingOn}` : ''}
          {card.blocked.since ? `, since ${day(card.blocked.since)}` : ''}
        </span>
      )}
    </li>
  );
}

function Board({ data }: { data: DeploymentBoardResponse }) {
  return (
    <>
      <p className="muted">{data.groupedWords}</p>
      <p className={data.canGo ? 'notice' : 'notice notice-warning'}>{data.canGoWords}</p>
      {data.notes.map((note) => (
        <p key={note} className="notice">
          {note}
        </p>
      ))}
      <table className="deployment-board">
        <caption className="muted">
          Tasks and defects of {data.version?.name ?? 'no deployment'}. Nothing here is moved or stopped.
        </caption>
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Row</span>
            </th>
            {DEPLOYMENT_COLUMNS.map((column) => (
              <th key={column} scope="col">
                {DEPLOYMENT_COLUMN_WORDS[column]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {DEPLOYMENT_ROWS.map((row) => (
            <tr key={row}>
              <th scope="row">{DEPLOYMENT_ROW_WORDS[row]}</th>
              {DEPLOYMENT_COLUMNS.map((column) => {
                const here = data.cards.filter((card) => card.row === row && card.column === column);
                return (
                  <td key={column}>
                    {here.length > 0 && (
                      <ul aria-label={`${DEPLOYMENT_ROW_WORDS[row]}, ${DEPLOYMENT_COLUMN_WORDS[column]}`}>
                        {here.map((card) => (
                          <Card key={card.key} card={card} markerLabel={data.markerLabel} />
                        ))}
                      </ul>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {data.notOnBoard > 0 && (
        <p className="muted">
          {data.notOnBoard} {data.notOnBoard === 1 ? 'task is' : 'tasks are'} still being built and not on the
          board yet.
        </p>
      )}
    </>
  );
}

/** What goes out in one deployment, as tasks and defects. Advice only: nothing is moved or stopped. */
export function DeploymentBoardPage() {
  const modules = useModules();
  const [params] = useSearchParams();
  const version = params.get('version');
  const deployment = params.get('deployment');
  usePageTitle('Deployment board');
  const load = useCallback(() => releaseApi.getDeploymentBoard(version, deployment), [version, deployment]);
  const { state } = useLoad(load);
  return (
    <section>
      <h1>Deployment board</h1>
      {modules !== null && modules.release !== true ? (
        <p className="muted">Proof and release are switched off for this deployment (modules.release).</p>
      ) : state.status === 'loading' ? (
        <Loading>Loading the deployment board</Loading>
      ) : state.status === 'failed' ? (
        <p className="field-error" role="alert">
          The deployment board could not be read.
        </p>
      ) : (
        <>
          <nav aria-label="Deployments">
            {state.data.versions.map((one) => (
              <Link
                key={one.id}
                to={`/deployment?version=${encodeURIComponent(one.id)}`}
                aria-current={state.data.version?.id === one.id ? 'page' : undefined}
              >
                {one.name}
              </Link>
            ))}
          </nav>
          {state.data.deployments.length > 0 && (
            <nav aria-label="Deployments named on the tickets">
              {state.data.deployments.map((name) => (
                <Link
                  key={name}
                  to={`/deployment?version=${encodeURIComponent(state.data.version?.id ?? '')}&deployment=${encodeURIComponent(name)}`}
                >
                  {name}
                </Link>
              ))}
            </nav>
          )}
          <Board data={state.data} />
        </>
      )}
    </section>
  );
}
