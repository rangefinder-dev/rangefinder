import {
  DEPLOYMENT_COLUMN_WORDS,
  DEPLOYMENT_COLUMNS,
  DEPLOYMENT_ROW_WORDS,
  DEPLOYMENT_ROWS,
  DEPLOYMENT_STATE_WORDS,
  type DeploymentBoardResponse,
  type DeploymentCard,
} from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { releaseApi } from './release-api';
import { TrackerLink } from './TrackerLink';
import { Board as UiBoard } from './ui/Board';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';
import { PageHeader } from './ui/PageHeader';
import './release-board.css';

const day = (at: string): string => at.slice(0, 10);

function Card({ card, markerLabel }: { card: DeploymentCard; markerLabel: string }) {
  return (
    <li className="board-card deployment-card">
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
      <p className="muted">
        Tasks and defects of {data.version?.name ?? 'no deployment'}. Nothing here is moved or stopped.
      </p>
      {data.read && (
        <section aria-label={`Read from ${data.read.source}`}>
          <h3>Read from {data.read.source}</h3>
          <p className="muted">{data.read.words}</p>
          {data.read.deployments.length > 0 && (
            <ul>
              {data.read.deployments.map((one) => (
                <li key={`${one.repo}:${one.environment}:${one.sha}:${one.at}`}>
                  {one.url ? (
                    <a href={one.url} target="_blank" rel="noreferrer noopener">
                      {one.repo}
                    </a>
                  ) : (
                    one.repo
                  )}{' '}
                  to {one.environment}: {DEPLOYMENT_STATE_WORDS[one.state]}{' '}
                  {one.at.slice(0, 16).replace('T', ' ')} UTC ({one.ref}
                  {one.sha ? `, ${one.sha}` : ''})
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <UiBoard className="deployment-board">
        {DEPLOYMENT_COLUMNS.map((column) => {
          const inColumn = data.cards.filter((card) => card.column === column);
          return (
            <UiBoardColumn
              key={column}
              title={DEPLOYMENT_COLUMN_WORDS[column]}
              count={`${inColumn.length} ${inColumn.length === 1 ? 'card' : 'cards'}`}
            >
              {DEPLOYMENT_ROWS.map((row) => {
                const here = inColumn.filter((card) => card.row === row);
                if (here.length === 0) return null;
                return (
                  <div key={row} className="board-group">
                    <h3>{DEPLOYMENT_ROW_WORDS[row]}</h3>
                    <ul
                      className="board-cards"
                      aria-label={`${DEPLOYMENT_ROW_WORDS[row]}, ${DEPLOYMENT_COLUMN_WORDS[column]}`}
                    >
                      {here.map((card) => (
                        <Card key={card.key} card={card} markerLabel={data.markerLabel} />
                      ))}
                    </ul>
                  </div>
                );
              })}
            </UiBoardColumn>
          );
        })}
      </UiBoard>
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
      <PageHeader title="Deployment board" />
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
