import { StageSchema, TrackerProblemSchema } from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { ApiError } from './api';
import { LinkedText } from './LinkedText';
import { LoadError, Loading, Problems, TableRegion, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { useTeam } from './team';

/**
 * The server's board summary. Declared here, not imported, because the package that computes it is
 * server-side code; the shape is checked on arrival like every other response.
 */
const BoardResponseSchema = z.object({
  summary: z.object({
    asOf: z.string(),
    countBy: z.enum(['task', 'slice']),
    staleAfterDays: z.number(),
    columns: z.array(
      z.object({
        stage: StageSchema,
        count: z.number(),
        limit: z.number().nullable(),
        state: z.enum(['under', 'at', 'over']),
      }),
    ),
    stuck: z.array(
      z.object({ key: z.string(), title: z.string(), stage: StageSchema, daysSinceUpdate: z.number() }),
    ),
    nearlyDone: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        stage: StageSchema,
        progress: z.object({ total: z.number(), teamDone: z.number() }),
      }),
    ),
    blocked: z
      .array(
        z.object({
          key: z.string(),
          title: z.string(),
          stage: StageSchema,
          blockers: z.array(z.object({ on: z.string(), key: z.string().nullable(), title: z.string() })),
          blockersMore: z.number().default(0),
        }),
      )
      .default([]),
    blockedMore: z.number().default(0),
    /** Absent when source control was not looked at; empty when it was and all agrees. */
    statusDisagrees: z
      .array(
        z.object({
          taskKey: z.string(),
          sliceKey: z.string(),
          title: z.string(),
          stage: StageSchema,
          pullRequests: z.array(z.object({ repo: z.string(), number: z.number() })),
        }),
      )
      .optional(),
    startNothingNew: z.boolean(),
    startNothingNewReasons: z.array(z.string()),
    headline: z.string(),
  }),
  problems: z.array(TrackerProblemSchema),
});
type BoardResponse = z.infer<typeof BoardResponseSchema>;
type Column = BoardResponse['summary']['columns'][number];

async function loadBoard(teamQuery: string): Promise<BoardResponse> {
  let response: Response;
  try {
    response = await fetch(`/api/board${teamQuery}`, { headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network');
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = (body as { error?: unknown } | undefined)?.error;
    throw new ApiError(response.status, typeof code === 'string' ? code : 'unknown');
  }
  const parsed = BoardResponseSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

/** The count against the limit, in words: the state is never carried by colour alone. */
function columnText(column: Column): string {
  if (column.limit === null) return `${column.count}, no limit`;
  const base = `${column.count} of ${column.limit}`;
  if (column.state === 'over') return `${base}, over the limit`;
  if (column.state === 'at') return `${base}, at the limit`;
  return base;
}

const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

function Board({ summary, problems }: BoardResponse) {
  // A board is read from the right: what is nearest to done comes first.
  const columns = [...summary.columns].reverse();
  const unit = summary.countBy === 'task' ? 'tasks' : 'slices';
  return (
    <>
      <p className="headline">{summary.headline}</p>
      <Problems problems={problems} />

      {summary.startNothingNew && (
        <section className="notice notice-warning" aria-labelledby="nothing-new-heading">
          <h2 id="nothing-new-heading">Start nothing new</h2>
          <ul>
            {summary.startNothingNewReasons.map((reason) => (
              <li key={reason}>
                <LinkedText text={reason} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary.blocked.length > 0 && (
        <section>
          <h2>Blocked</h2>
          <ul className="plain-list">
            {summary.blocked.map((slice) => (
              <li key={slice.key}>
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
                <LinkedText text={slice.title} />{' '}
                <span className="muted">({stageLabel(slice.stage).toLowerCase()})</span>
                <ul>
                  {slice.blockers.map((blocker) => (
                    <li key={`${blocker.on}:${blocker.key ?? blocker.title}`}>
                      {blocker.on === slice.key ? 'blocked by ' : `its task ${blocker.on} is blocked by `}
                      {blocker.key ? `${blocker.key} ` : ''}
                      <LinkedText text={blocker.title} />
                    </li>
                  ))}
                  {slice.blockersMore > 0 && <li className="muted">and {slice.blockersMore} more</li>}
                </ul>
              </li>
            ))}
          </ul>
          {summary.blockedMore > 0 && <p className="muted">And {summary.blockedMore} more blocked slices.</p>}
        </section>
      )}

      <section>
        <h2>Columns, nearest to done first</h2>
        <TableRegion label="Columns">
          <table>
            <caption className="visually-hidden">
              How many {unit} are in each column, against its limit
            </caption>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th scope="col" key={column.stage}>
                    {stageLabel(column.stage)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {columns.map((column) => (
                  <td key={column.stage} className={`column-${column.state}`}>
                    {columnText(column)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </TableRegion>
        <p className="muted">Counting {unit}.</p>
      </section>

      <section>
        <h2>Nearly done: finish these first</h2>
        {summary.nearlyDone.length === 0 ? (
          <p className="muted">Nothing is in review, handover or testing.</p>
        ) : (
          <ul className="plain-list">
            {summary.nearlyDone.map((slice) => (
              <li key={slice.key}>
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
                <LinkedText text={slice.title} />{' '}
                <span className="muted">
                  ({stageLabel(slice.stage).toLowerCase()}, {slice.progress.teamDone} of{' '}
                  {slice.progress.total} tasks done)
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>Not updated in {days(summary.staleAfterDays)} or more</h2>
        {summary.stuck.length === 0 ? (
          <p className="muted">Nothing is stuck.</p>
        ) : (
          <ul className="plain-list">
            {summary.stuck.map((slice) => (
              <li key={slice.key}>
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
                <LinkedText text={slice.title} />{' '}
                <span className="muted">
                  ({stageLabel(slice.stage).toLowerCase()}, {days(slice.daysSinceUpdate)})
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">
          "Updated" is the tracker's last change of any kind, so a comment can make a slice look fresh.
        </p>
      </section>

      {summary.statusDisagrees !== undefined && (
        <section>
          <h2>Status disagrees with the evidence</h2>
          {summary.statusDisagrees.length === 0 ? (
            <p className="muted">Every status agrees with its pull requests.</p>
          ) : (
            <ul className="plain-list">
              {summary.statusDisagrees.map((task) => (
                <li key={task.taskKey}>
                  <Link to={`/slices/${encodeURIComponent(task.sliceKey)}`}>{task.taskKey}</Link> is{' '}
                  {stageLabel(task.stage).toLowerCase()}, but{' '}
                  {task.pullRequests.map((pull) => `${pull.repo} #${pull.number}`).join(' and ')}{' '}
                  {task.pullRequests.length === 1 ? 'is' : 'are'} merged.{' '}
                  <span className="muted">
                    <LinkedText text={task.title} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">The ticket is probably just behind the work. Whoever owns it moves it.</p>
        </section>
      )}
    </>
  );
}

export function BoardPage() {
  const { query } = useTeam();
  const load = useCallback(() => loadBoard(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Walk the board');
  return (
    <>
      <h1>Walk the board</h1>
      {state.status === 'loading' && <Loading>Loading the board</Loading>}
      {state.status === 'failed' &&
        (state.error.status === 404 ? (
          // The module is off: there is nothing to retry, and nothing has gone wrong.
          <p className="muted">Walk the board is not switched on for this deployment.</p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {state.status === 'loaded' && <Board {...state.data} />}
    </>
  );
}
