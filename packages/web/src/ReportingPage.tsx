import {
  columnSays,
  type Distribution,
  deliveredEmpty,
  type FlowResponse,
  formatFlow,
  historyFromSays,
  isOverdue,
  isOwnLine,
  linePlain,
  periodDays,
  REPORT_BANNER,
  REPORT_EMPTY,
  REPORT_PARTS,
  REPORT_UNKNOWN,
  type Report,
  type ReportItem,
  type ReportLine,
  type ReportRef,
  reportMarkdown,
  reportPlain,
  TREND_RULE,
  type WeekSeries,
} from '@rangefinder-dev/core/model';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { ApiError } from './api';
import { api } from './api';
import { LoadError, Loading, type LoadState, TableRegion, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { CapitalisationSection } from './ReportingCapitalisation';
import { CheckpointSection } from './ReportingCheckpoint';
import { RitualsSection } from './ReportingRituals';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';
import './release-proof.css';
import './reporting.css';

const UNKNOWN = 'not known';
const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;
/** When something was read, to the minute, in the one zone the weeks are counted in. */
const readAt = (at: string): string => `Read at ${at.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * One figure a week as bars. The chart is a picture for the eye only: its numbers are in its own
 * name, on each bar as text, and in a table under it, so nothing depends on seeing it or on colour.
 * A week the history does not reach is a dash, never an empty bar.
 */
function WeekChart({
  title,
  weeks,
  values,
  limit = null,
}: {
  title: string;
  weeks: readonly string[];
  values: ReadonlyArray<number | null>;
  limit?: number | null;
}) {
  const width = 240;
  const height = 96;
  const top = 12;
  const bottom = 14;
  const most = Math.max(1, limit ?? 0, ...values.map((n) => n ?? 0));
  const slot = width / Math.max(1, values.length);
  const y = (n: number): number => top + (height - top - bottom) * (1 - n / most);
  const name = `${title}, oldest first: ${values.map((n) => n ?? UNKNOWN).join(', ')}.${
    limit === null ? '' : ` The limit is ${limit}.`
  }`;
  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={name}>
      <line className="chart-axis" x1="0" x2={width} y1={height - bottom} y2={height - bottom} />
      {values.map((n, index) => {
        const x = index * slot;
        const week = weeks[index] ?? String(index);
        return n === null ? (
          <text
            key={week}
            className="chart-unknown"
            x={x + slot / 2}
            y={height - bottom - 3}
            textAnchor="middle"
          >
            –
          </text>
        ) : (
          <g key={week}>
            <rect
              className="chart-bar"
              x={x + 2}
              y={y(n)}
              width={Math.max(1, slot - 4)}
              height={height - bottom - y(n)}
            />
            <text className="chart-value" x={x + slot / 2} y={y(n) - 2} textAnchor="middle">
              {n}
            </text>
          </g>
        );
      })}
      {limit !== null && (
        <>
          <line className="chart-limit" x1="0" x2={width} y1={y(limit)} y2={y(limit)} />
          <text className="chart-limit-label" x={width} y={y(limit) - 2} textAnchor="end">
            limit {limit}
          </text>
        </>
      )}
      <text className="chart-week" x="0" y={height - 3}>
        {weeks[0]}
      </text>
      <text className="chart-week" x={width} y={height - 3} textAnchor="end">
        {weeks.at(-1)}
      </text>
    </svg>
  );
}

/** The numbers of one or more weekly figures, a row for each week. */
function WeekTable({
  name,
  weeks,
  columns,
}: {
  name: string;
  weeks: readonly string[];
  columns: ReadonlyArray<{ heading: string; values: ReadonlyArray<number | null> }>;
}) {
  return (
    <details className="reporting-numbers">
      <summary>The numbers</summary>
      <TableRegion label={`${name}: the numbers`}>
        <table aria-label={name}>
          <thead>
            <tr>
              <th scope="col">Week starting (UTC)</th>
              {columns.map((column) => (
                <th key={column.heading} scope="col">
                  {column.heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, index) => (
              <tr key={week}>
                <th scope="row">{week}</th>
                {columns.map((column) => (
                  <td key={column.heading}>{column.values[index] ?? UNKNOWN}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>
    </details>
  );
}

/** A median and an 85th percentile with the count they rest on, or n/a and why. Never a mean alone. */
function spread(stat: Distribution): string {
  if (stat.median === null || stat.p85 === null) return stat.why ?? 'n/a';
  return `median ${days(stat.median)}, 85th percentile ${days(stat.p85)}, from ${stat.n} ${stat.n === 1 ? 'slice' : 'slices'}.`;
}

/** What was left out of a weekly figure, said beside it: tickets created already at or past the stage. */
function leftOutOf(series: WeekSeries, stage: string): string | null {
  if (series.why !== null || series.leftOut === 0) return null;
  return `${series.leftOut} not counted: created already at or past ${stage}, so ${series.leftOut === 1 ? 'its history shows' : 'their histories show'} no entry.`;
}

function Notes({ notes, warning = false }: { notes: readonly string[]; warning?: boolean }) {
  if (notes.length === 0) return null;
  return (
    <ul className={warning ? 'notice notice-warning' : 'muted'}>
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

/** What weakens the figures of a section, said in that section and not at the foot of the page. */
function Weakened({ notes }: { notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="notice notice-warning reporting-weakened">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

/** Whether the screen is wide enough to open the folded charts to begin with. A phone starts them folded. */
function startsWide(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 641px)').matches;
  } catch {
    return false;
  }
}

/** The measures as the page was drawn from them, to keep: plain text, or the data as JSON. Nothing more is asked of the server. */
function FlowDownloads({ data }: { data: FlowResponse }) {
  const keep = (words: string, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([words], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name}-${data.generatedAt.slice(0, 10)}`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <p className="release-document-actions">
      <button
        type="button"
        className="button"
        onClick={() => keep(`${formatFlow(data).join('\n')}\n`, 'text/plain;charset=utf-8', 'flow.txt')}
      >
        Download the measures as text
      </button>
      <button
        type="button"
        className="button"
        onClick={() =>
          keep(`${JSON.stringify(data, null, 2)}\n`, 'application/json;charset=utf-8', 'flow.json')
        }
      >
        Download the measures as JSON
      </button>
    </p>
  );
}

function Flow({ data }: { data: FlowResponse }) {
  const { flow, forecast, queue } = data;
  const [wide] = useState(startsWide);
  return (
    <>
      <p className="muted">{readAt(data.generatedAt)}.</p>
      <FlowDownloads data={data} />
      {data.historyFrom && <p className="notice">{historyFromSays(data.historyFrom)}</p>}
      <Notes notes={data.missing} warning />
      {flow !== null && (
        <>
          <p className="muted">
            {flow.historyWeeks} of {flow.weeks.length} whole weeks of history, up to Monday{' '}
            {flow.until.slice(0, 10)}. Weeks are Monday to Sunday in UTC. A dash is a week the history does
            not reach.
          </p>

          <section>
            <h3>Throughput</h3>
            <Weakened notes={data.notes} />
            <div className="reporting-figures">
              <figure className="reporting-figure">
                <figcaption>Slices reaching proved each week (the team's throughput)</figcaption>
                {flow.throughput.teamDone.why === null ? (
                  <WeekChart
                    title="Slices reaching proved each week"
                    weeks={flow.weeks}
                    values={flow.throughput.teamDone.weeks}
                  />
                ) : (
                  <p>{flow.throughput.teamDone.why}</p>
                )}
                {leftOutOf(flow.throughput.teamDone, 'proved') !== null && (
                  <p>{leftOutOf(flow.throughput.teamDone, 'proved')}</p>
                )}
                <p className="muted">
                  Tasks reaching proved:{' '}
                  {flow.throughput.tasksTeamDone.why ??
                    `${flow.throughput.tasksTeamDone.total} in the window.`}
                </p>
                {/* Only where the history holds such work: counted apart, and said to be. */}
                {flow.throughput.otherWorkTeamDone && (
                  <p className="muted">
                    Spikes and enabling work reaching proved:{' '}
                    {flow.throughput.otherWorkTeamDone.why ??
                      `${flow.throughput.otherWorkTeamDone.total} in the window.`}{' '}
                    Counted apart: they are in no count of slices.
                  </p>
                )}
              </figure>
              <figure className="reporting-figure">
                <figcaption>Slices released each week (the slice's own measure, beside it)</figcaption>
                {flow.throughput.released.why === null ? (
                  <WeekChart
                    title="Slices released each week"
                    weeks={flow.weeks}
                    values={flow.throughput.released.weeks}
                  />
                ) : (
                  <p>{flow.throughput.released.why}</p>
                )}
                {leftOutOf(flow.throughput.released, 'released') !== null && (
                  <p>{leftOutOf(flow.throughput.released, 'released')}</p>
                )}
              </figure>
            </div>
            <WeekTable
              name="Throughput each week"
              weeks={flow.weeks}
              columns={[
                { heading: 'Slices reaching proved', values: flow.throughput.teamDone.weeks },
                ...(flow.throughput.tasksTeamDone.why === null
                  ? [
                      {
                        heading: 'Tasks reaching proved',
                        values: flow.throughput.tasksTeamDone.weeks,
                      },
                    ]
                  : []),
                ...(flow.throughput.otherWorkTeamDone && flow.throughput.otherWorkTeamDone.why === null
                  ? [
                      {
                        heading: 'Spikes and enabling work reaching proved',
                        values: flow.throughput.otherWorkTeamDone.weeks,
                      },
                    ]
                  : []),
                { heading: 'Slices released', values: flow.throughput.released.weeks },
              ]}
            />
          </section>

          <section>
            <h3>Cycle time</h3>
            <Weakened notes={data.notes} />
            <p className="reporting-stat">
              The team's, from planning to proved: {spread(flow.cycleTime.planningToTeamDone)}
            </p>
            {flow.cycleTime.planningToTeamDone.median !== null &&
              flow.cycleTime.planningToTeamDone.leftOut && (
                <p className="reporting-stat">{flow.cycleTime.planningToTeamDone.leftOut}</p>
              )}
            <p className="reporting-stat">
              The slice's, from committed to released: {spread(flow.cycleTime.committedToReleased)}
            </p>
            {flow.cycleTime.committedToReleased.median !== null &&
              flow.cycleTime.committedToReleased.leftOut && (
                <p className="reporting-stat">{flow.cycleTime.committedToReleased.leftOut}</p>
              )}
            {flow.sliceMeasures && (
              <>
                <p className="reporting-stat">
                  The slice's, from committed to proved: {spread(flow.sliceMeasures.committedToProved)}
                </p>
                <p className="reporting-stat">
                  The slice's, from proved to released: {spread(flow.sliceMeasures.provedToReleased)}
                </p>
                <p className="reporting-stat">
                  Slices proved or deployed and not yet released: {flow.sliceMeasures.stockBetween.now}. This
                  is the stock between the team being done and users having it.
                </p>
              </>
            )}
          </section>
        </>
      )}

      {(flow !== null || data.columns !== null) && (
        <section>
          <h3>Work in progress</h3>
          <Weakened notes={data.notes} />
          {data.columns === null ? (
            <p className="muted">What is in each column now could not be read.</p>
          ) : (
            <ul className="plain-list">
              {data.columns.map((column) => (
                <li key={column.stage}>{columnSays(column, data.countBy)}</li>
              ))}
            </ul>
          )}
          {flow !== null && (
            // Five charts are a long way to scroll on a phone: there they start folded, with the
            // numbers now in the list above.
            <details className="reporting-fold" open={wide}>
              <summary>Each week, column by column</summary>
              <div className="reporting-figures">
                {flow.wip.columns.map((column) => (
                  <figure key={column.stage} className="reporting-figure">
                    <figcaption>
                      {stageLabel(column.stage)}: slices and defects at the end of each week
                    </figcaption>
                    <WeekChart
                      title={`${stageLabel(column.stage)}: slices and defects at the end of each week`}
                      weeks={flow.weeks}
                      values={column.weeks}
                      limit={column.comparable ? column.limit : null}
                    />
                    {column.why !== null && <p className="muted">{column.why}</p>}
                  </figure>
                ))}
              </div>
              <WeekTable
                name="Work in progress at the end of each week"
                weeks={flow.weeks}
                columns={flow.wip.columns.map((column) => ({
                  heading: stageLabel(column.stage),
                  values: column.weeks,
                }))}
              />
            </details>
          )}
        </section>
      )}

      {flow !== null && (
        <>
          <h3>Ageing</h3>
          {flow.ageing.items.length === 0 ? (
            <p className="muted">Nothing is in flight.</p>
          ) : (
            <>
              <p className="reporting-stat">
                {flow.ageing.items.length + flow.ageing.notListed} in flight; {flow.ageing.over} longer in{' '}
                {flow.ageing.over === 1 ? 'its' : 'their'} stage than 85 in a hundred finished stays there.
                The clock is not stopped while an item is blocked.
              </p>
              <TableRegion label="Items in flight by age">
                <table aria-label="Items in flight by age">
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col">Stage</th>
                      <th scope="col">Days in it</th>
                      <th scope="col">Blocked days</th>
                      <th scope="col">85th percentile there</th>
                      <th scope="col">Past it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {flow.ageing.items.map((item) => (
                      <tr key={item.key}>
                        <th scope="row" className="key">
                          {item.kind === 'defect' ? (
                            `${item.key} (defect)`
                          ) : (
                            // A slice, a spike or enabling work: each has a page, and the last two say what they are.
                            <>
                              <Link to={`/slices/${encodeURIComponent(item.key)}`}>{item.key}</Link>
                              {item.kind === 'spike' && ' (spike)'}
                              {item.kind === 'enabling' && ' (enabling work)'}
                            </>
                          )}
                        </th>
                        <td>{stageLabel(item.stage)}</td>
                        <td>{item.days}</td>
                        <td>{item.blockedDays ?? UNKNOWN}</td>
                        <td>{item.p85 ?? 'n/a: too few finished stays'}</td>
                        <td>{item.over === null ? 'n/a' : item.over ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableRegion>
              {flow.ageing.notListed > 0 && (
                <p className="muted">{flow.ageing.notListed} more in flight are not listed.</p>
              )}
            </>
          )}

          <h3>Rework</h3>
          <div className="reporting-figures">
            <figure className="reporting-figure">
              <figcaption>Defects raised each week</figcaption>
              {flow.rework.defectsRaised.why === null ? (
                <WeekChart
                  title="Defects raised each week"
                  weeks={flow.weeks}
                  values={flow.rework.defectsRaised.weeks}
                />
              ) : (
                <p>{flow.rework.defectsRaised.why}</p>
              )}
              <WeekTable
                name="Rework each week"
                weeks={flow.weeks}
                columns={[
                  { heading: 'Defects raised', values: flow.rework.defectsRaised.weeks },
                  { heading: 'Moves backwards', values: flow.rework.wentBackwards.weeks },
                ]}
              />
            </figure>
          </div>
          <p className="reporting-stat">Defects found after release: {flow.rework.defectsAfterRelease.why}</p>
          <p className="reporting-stat">
            Slices that went back to an earlier stage after build began:{' '}
            {flow.rework.wentBackwards.share === null
              ? `${flow.rework.wentBackwards.count} of ${flow.rework.wentBackwards.of}. ${flow.rework.wentBackwards.why ?? ''}`
              : `${flow.rework.wentBackwards.count} of the ${flow.rework.wentBackwards.of} that were in build or beyond in the window (${Math.round(flow.rework.wentBackwards.share * 100)}%).`}
          </p>
          <p className="reporting-stat">
            Slices reopened after release: {flow.rework.reopened.count} of {flow.rework.reopened.of} the
            history knows to have been released.
          </p>
          {flow.rework.storiesJoined > 0 && (
            <p className="reporting-stat">
              {flow.rework.storiesJoined}{' '}
              {flow.rework.storiesJoined === 1 ? 'step back was' : 'steps back were'} another story joining a
              slice shown from several: counted in neither of the two above.
            </p>
          )}
        </>
      )}

      <h3>The DORA measures</h3>
      <p className="muted">
        DORA measures deployments, and a release is not a deployment. Each is worked out only where its inputs
        exist; a measure of slices may stand beside one, under its own name.
      </p>
      <TableRegion label="The DORA measures">
        <table aria-label="The DORA measures">
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">Group</th>
              <th scope="col">Value</th>
              <th scope="col">Beside it</th>
            </tr>
          </thead>
          <tbody>
            {data.dora.map((measure) => (
              <tr key={measure.id}>
                <th scope="row">{measure.name}</th>
                <td>{measure.group === 'throughput' ? 'Throughput' : 'Instability'}</td>
                <td>
                  {measure.value === null
                    ? (measure.why ?? 'n/a')
                    : `${measure.value} ${measure.unit}, from ${measure.n}`}
                </td>
                <td>{measure.beside}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>

      <h3>Forecast</h3>
      {forecast === null ? (
        <p className="muted">n/a: there is no history to forecast from.</p>
      ) : forecast.why !== null ? (
        <p>{forecast.why}</p>
      ) : (
        <>
          <p className="muted">
            A range worked out from the weeks that have been, not a commitment. From the slices released in
            each of the last {forecast.weeksOfHistory} whole weeks ({forecast.released} in all), by{' '}
            {forecast.trials.toLocaleString('en')} seeded trials: the same history always gives the same
            dates. Each date is the end of a week. The week now under way is not counted, so a date may be up
            to a week late.
          </p>
          <p className="muted">
            Whose rate:{' '}
            {data.team === null ? "every team's weeks added together" : `the ${data.team} team's own weeks`}.
          </p>
          {forecast.smallSample === true && (
            <p className="notice notice-warning">
              Small sample: only {forecast.released} {forecast.released === 1 ? 'slice was' : 'slices were'}{' '}
              released in these {forecast.weeksOfHistory} weeks, which is too few to read a narrow range from:
              read the range as wide, and do not plan to its first date.
            </p>
          )}
          <TableRegion label="Forecast">
            <table aria-label="Forecast">
              <thead>
                <tr>
                  <th scope="col">Slice</th>
                  <th scope="col">Now</th>
                  <th scope="col">Half the trials by</th>
                  <th scope="col">85 in a hundred by</th>
                </tr>
              </thead>
              <tbody>
                {queue.map((slice, index) => {
                  const item = forecast.items[index];
                  return (
                    <tr key={slice.key}>
                      <th scope="row">
                        <span className="key">
                          <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>
                        </span>{' '}
                        {slice.title}
                      </th>
                      <td>{stageLabel(slice.stage)}</td>
                      <td>{item?.p50 ?? 'no date within the horizon'}</td>
                      <td>
                        {!item || item.p50 === null
                          ? 'n/a'
                          : item.p85 === null
                            ? 'no end within the horizon'
                            : item.p85 === item.p50
                              ? 'the same week: the history was too regular to give a range'
                              : item.p85}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableRegion>
        </>
      )}
    </>
  );
}

/** The ticket or release a line came from, as a link: a slice's page, a release's page where there is one, a defect's ticket. */
function RefLink({ from: ref }: { from: ReportRef }) {
  const modules = useModules();
  if (ref.kind === 'release') {
    return (
      <>
        Release{' '}
        {modules?.release === true ? (
          <Link to={`/releases/${encodeURIComponent(ref.key)}`}>{ref.title}</Link>
        ) : (
          ref.title
        )}
      </>
    );
  }
  return (
    <>
      <span className="key">
        {ref.kind === 'slice' ? (
          <Link to={`/slices/${encodeURIComponent(ref.key)}`}>{ref.key}</Link>
        ) : (
          <TrackerLink url={ref.url} name={ref.key}>
            {ref.key}
          </TrackerLink>
        )}
      </span>
      {ref.title === '' ? '' : ` ${ref.title}`}
    </>
  );
}

function LineText({
  line,
  withDate = false,
  generatedAt,
}: {
  line: ReportLine;
  withDate?: boolean;
  generatedAt: string;
}) {
  return (
    <>
      {line.ref && (
        <>
          <RefLink from={line.ref} />:{' '}
        </>
      )}
      {line.says}
      {/* As recorded in the tracker: shown as the text it is, in quotation marks. */}
      {line.quoted.map((words) => (
        <span key={words} className="quoted">
          {' '}
          <span>"{words}"</span>
        </span>
      ))}
      {withDate && (
        <>
          {' '}
          {line.by ? (
            <span>
              By {line.by}
              {isOverdue(line.by, generatedAt) ? ' (overdue)' : ''}.
            </span>
          ) : (
            <span>No date known.</span>
          )}
        </>
      )}
    </>
  );
}

function Lines({
  lines,
  empty,
  generatedAt,
  withDate = false,
}: {
  lines: readonly ReportLine[];
  empty: string | null;
  generatedAt: string;
  withDate?: boolean;
}) {
  if (lines.length === 0) return empty === null ? null : <p className="muted">{empty}</p>;
  return (
    <ul className="report-lines">
      {lines.map((line, index) => (
        // A part may hold the same sentence twice (two columns with nothing in them): the place tells them apart.
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a report are never reordered
        <li key={`${index}:${line.rule}:${line.ref?.key ?? ''}`}>
          <LineText line={line} generatedAt={generatedAt} withDate={withDate} />
        </li>
      ))}
    </ul>
  );
}

interface Held {
  id: number;
  item: ReportItem;
}

/** Part 4 or 5: its lines, each of which the person preparing the report may change or remove, and a place to add one. */
function OwnPart({
  part,
  number,
  held,
  onChange,
  withDate,
  empty,
  notes,
  generatedAt,
  anchor,
}: {
  part: 'decisionsNeeded' | 'changed';
  number: 4 | 5;
  held: Held[];
  onChange(next: Held[]): void;
  withDate: boolean;
  empty: string;
  notes: readonly string[];
  generatedAt: string;
  anchor?: string;
}) {
  const headingId = useId();
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [adding, setAdding] = useState('');
  const keep = (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    const text = editing.text.trim();
    if (text !== '') {
      onChange(
        held.map((one) =>
          // The words change; the ticket the line came from stays with it.
          one.id === editing.id ? { id: one.id, item: { text, ref: one.item.ref ?? null } } : one,
        ),
      );
    }
    setEditing(null);
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = adding.trim();
    if (text === '') return;
    onChange([...held, { id: Math.max(0, ...held.map((one) => one.id)) + 1, item: { text } }]);
    setAdding('');
  };
  return (
    <section className="report-part" aria-labelledby={headingId} id={anchor}>
      <h3 id={headingId}>{REPORT_PARTS[part][0]}</h3>
      <p className="muted">{REPORT_PARTS[part][1]}</p>
      {held.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="report-lines">
          {held.map(({ id, item }, index) =>
            editing?.id === id ? (
              <li key={id}>
                {item.ref && (
                  <>
                    <RefLink from={item.ref} />{' '}
                  </>
                )}
                <form className="report-edit" onSubmit={keep}>
                  <textarea
                    aria-label="The line as it will read"
                    rows={2}
                    maxLength={1000}
                    value={editing.text}
                    onChange={(event) => setEditing({ id, text: event.target.value })}
                  />
                  <button type="submit" className="button">
                    Keep the change
                  </button>
                  <button type="button" className="button" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              </li>
            ) : (
              <li key={id}>
                {isOwnLine(item) ? (
                  <>
                    {item.ref && (
                      <>
                        <RefLink from={item.ref} />{' '}
                      </>
                    )}
                    {item.text}
                  </>
                ) : (
                  <LineText line={item} withDate={withDate} generatedAt={generatedAt} />
                )}
                <span className="report-line-actions">
                  <button
                    type="button"
                    className="button"
                    aria-label={`Change line ${index + 1} of part ${number}`}
                    onClick={() =>
                      setEditing({
                        id,
                        text: isOwnLine(item) ? item.text : linePlain(item, withDate, generatedAt),
                      })
                    }
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    className="button"
                    aria-label={`Remove line ${index + 1} of part ${number}`}
                    onClick={() => onChange(held.filter((one) => one.id !== id))}
                  >
                    Remove
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}
      <form className="report-add" onSubmit={add}>
        <input
          type="text"
          aria-label={`A line to add to part ${number}`}
          maxLength={1000}
          value={adding}
          onChange={(event) => setAdding(event.target.value)}
        />
        <button type="submit" className="button">
          Add the line
        </button>
      </form>
      <Notes notes={notes} />
    </section>
  );
}

const asHeld = (lines: readonly ReportLine[]): Held[] =>
  lines.map((item, index) => ({ id: index + 1, item }));

function ReportBody({
  report,
  added,
  onTaken,
}: {
  report: Report;
  /** Lines added from the fortnight, to join part 4. */
  added: readonly string[];
  /** Said once they have joined it, so that they are not added twice. */
  onTaken(): void;
}) {
  // Parts 4 and 5 as the person has left them. Held here and nowhere else: a new reading of the
  // report starts them afresh.
  const [needed, setNeeded] = useState<Held[]>(() => asHeld(report.decisionsNeeded.lines));
  const [changed, setChanged] = useState<Held[]>(() => asHeld(report.changed.lines));
  useEffect(() => {
    setNeeded(asHeld(report.decisionsNeeded.lines));
    setChanged(asHeld(report.changed.lines));
  }, [report]);
  // Lines added from the fortnight join part 4, once, after the lines the report made.
  useEffect(() => {
    if (added.length === 0) return;
    setNeeded((held) => {
      const first = Math.max(0, ...held.map((one) => one.id)) + 1;
      return [...held, ...added.map((text, index) => ({ id: first + index, item: { text } }))];
    });
    onTaken();
  }, [added, onTaken]);
  const [said, setSaid] = useState('');
  const own = useMemo(
    () => ({ decisionsNeeded: needed.map((one) => one.item), changed: changed.map((one) => one.item) }),
    [needed, changed],
  );
  const text = useMemo(() => reportMarkdown(report, own), [report, own]);
  const copy = async (words: string, done: string) => {
    try {
      await navigator.clipboard.writeText(words);
      setSaid(done);
    } catch {
      setSaid('It could not be copied: select the text and copy it by hand.');
    }
  };
  // A Blob handed to the browser: a data: address is refused by some browsers and cut short by others.
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `report-${periodDays(report.period).slice(-10)}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const empty = deliveredEmpty(report);
  const at = report.generatedAt;
  const known = report.unknown === null;
  return (
    <>
      <p className="muted">
        {periodDays(report.period)}, for {report.team ?? 'every team'}. {readAt(at)}. Every line is made by a
        rule from what the tracker holds, and links to where it came from; nothing here is written by a model.
      </p>
      {report.period.note !== null && <p className="notice notice-warning">{report.period.note}</p>}
      {report.historyFrom && <p className="notice">{historyFromSays(report.historyFrom)}</p>}
      <Notes notes={report.missing} warning />

      <section className="report-part">
        <h3>{REPORT_PARTS.delivered[0]}</h3>
        <p className="muted">{REPORT_PARTS.delivered[1]}</p>
        {empty !== null && <p className="muted">{empty}</p>}
        {report.delivered.groups.map((group) => (
          <div key={group.feature ?? ''}>
            <h4>{group.feature ?? 'No feature'}</h4>
            <Lines lines={group.lines} empty={null} generatedAt={at} />
          </div>
        ))}
        {report.delivered.notSwitchedOn !== null && (
          <>
            <h4>Deployed, not yet switched on</h4>
            <Lines
              lines={report.delivered.notSwitchedOn}
              empty={REPORT_EMPTY.notSwitchedOn}
              generatedAt={at}
            />
          </>
        )}
        {report.delivered.unlisted.length > 0 && (
          <>
            <h4>Released, and no longer listed by the tracker</h4>
            <Lines lines={report.delivered.unlisted} empty={null} generatedAt={at} />
          </>
        )}
        {/* Rework beside output, for the same period. */}
        <p>{report.delivered.rework}</p>
        <Weakened notes={report.delivered.notes} />
      </section>

      <section className="report-part">
        <h3>{REPORT_PARTS.inProgress[0]}</h3>
        <p className="muted">{REPORT_PARTS.inProgress[1]}</p>
        <Lines
          lines={report.inProgress.lines}
          empty={report.inProgress.notes.length > 0 ? null : REPORT_EMPTY.inProgress}
          generatedAt={at}
        />
        <Weakened notes={report.inProgress.notes} />
      </section>

      <section className="report-part">
        <h3>{REPORT_PARTS.forecast[0]}</h3>
        <p className="muted">{REPORT_PARTS.forecast[1]}</p>
        <p>{report.forecast.why ?? report.forecast.basis}</p>
        <Lines lines={report.forecast.lines} empty={null} generatedAt={at} />
        <Weakened notes={report.forecast.notes} />
      </section>

      <p className="notice">
        You can change, remove and add lines in parts 4 and 5 before you copy the report. What you change is
        kept in this page only: it is not stored anywhere, and it is gone when the page is reloaded or the
        report is read again.
      </p>
      <OwnPart
        part="decisionsNeeded"
        number={4}
        held={needed}
        onChange={setNeeded}
        withDate
        empty={known ? REPORT_EMPTY.decisionsNeeded : REPORT_UNKNOWN}
        notes={report.decisionsNeeded.notes}
        generatedAt={at}
        anchor="decisions-needed"
      />
      <OwnPart
        part="changed"
        number={5}
        held={changed}
        onChange={setChanged}
        withDate={false}
        empty={known ? REPORT_EMPTY.changed : REPORT_UNKNOWN}
        notes={report.changed.notes}
        generatedAt={at}
      />

      <section className="report-part">
        <h3>Trends</h3>
        <p className="muted">{TREND_RULE}</p>
        {report.trends.length === 0 ? (
          <p className="muted">n/a: there is no history to read a trend from.</p>
        ) : (
          <ul className="report-lines">
            {report.trends.map((trend) => (
              <li key={trend.label}>
                {trend.label}: <strong>{trend.word}</strong>. {trend.says}
              </li>
            ))}
          </ul>
        )}
      </section>

      <h3>The report to copy</h3>
      <div className="release-document-actions">
        <button
          type="button"
          className="button"
          aria-label="Copy the report as Markdown"
          onClick={() => void copy(text, 'Copied.')}
        >
          Copy as Markdown
        </button>
        <button
          type="button"
          className="button"
          aria-label="Copy the report as plain text"
          onClick={() => void copy(reportPlain(report, own), 'Copied as plain text.')}
        >
          Copy as plain text
        </button>
        <button type="button" className="button" aria-label="Download the report" onClick={download}>
          Download
        </button>
        <span role="status">{said}</span>
      </div>
      <p className="muted">
        Markdown is for where Markdown is drawn. Where it would arrive as stray marks (an email, a chat that
        draws none), copy it as plain text.
      </p>
      {/* Shown as the text it is: Markdown to copy, never drawn as markup. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard */}
      <section className="release-document" aria-label="The report as Markdown" tabIndex={0}>
        <pre>{text}</pre>
      </section>
    </>
  );
}

/** The heart of the report, first: what needs deciding, above everything else on the page. */
function DecisionsFirst({ report }: { report: Report }) {
  const headingId = useId();
  const { lines } = report.decisionsNeeded;
  if (report.unknown !== null || lines.length === 0) return null;
  return (
    <section className="notice reporting-first" aria-labelledby={headingId}>
      <h2 id={headingId}>Decisions needed from you ({lines.length})</h2>
      <Lines lines={lines} empty={null} generatedAt={report.generatedAt} withDate />
      <p>
        <a href="#decisions-needed" aria-label="See part 4 of the report">
          Part 4 of the report, below
        </a>
        , is where these can be changed before the report is copied.
      </p>
    </section>
  );
}

/** Why a report could not be made, in words a person can act on, where the usual message would not say. */
function reportFailure(error: ApiError): ReactNode | null {
  if (error.code === 'bad_period') {
    return 'A report cannot start from that day: choose a day in the last 26 weeks that is not after today.';
  }
  if (error.code === 'report_invalid') {
    return "The report could not be made: something in it did not fit the shape a report has. Nothing wrong is shown in its place. The server's log says what did not fit.";
  }
  if (error.code === 'too_many_reports') {
    return 'You have asked for too many reports in a few minutes. The ones already made can still be opened; wait a little before asking for another period.';
  }
  if (error.code === 'cross_site') {
    return 'The request did not come from this page, so no report was made. Reload and try again.';
  }
  return null;
}

function ReportSection({
  state,
  retry,
  typed,
  onTyped,
  onSince,
  added,
  onTaken,
}: {
  state: LoadState<{ report: Report }>;
  retry(): void;
  typed: string;
  onTyped(day: string): void;
  onSince(day: string): void;
  added: readonly string[];
  onTaken(): void;
}) {
  const dayId = useId();
  return (
    <>
      <form
        className="report-form"
        onSubmit={(event) => {
          event.preventDefault();
          onSince(typed);
        }}
      >
        <label htmlFor={dayId}>
          From
          <input id={dayId} type="date" value={typed} onChange={(event) => onTyped(event.target.value)} />
        </label>
        <button type="submit" className="button">
          Make the report
        </button>
        <span className="muted">
          Left empty: the last whole week, Monday to Sunday in UTC, so a report made each week never lists a
          delivery twice. With a day: from that day to now.
        </span>
      </form>
      {state.status === 'loading' && <Loading>Making the report</Loading>}
      {state.status === 'failed' &&
        (reportFailure(state.error) !== null ? (
          <p className="notice notice-warning" role="alert">
            {reportFailure(state.error)}
          </p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {state.status === 'loaded' && <ReportBody report={state.data.report} added={added} onTaken={onTaken} />}
    </>
  );
}

function FlowSection() {
  const { query } = useTeam();
  const load = useCallback(() => api.getFlow(query), [query]);
  const { state, retry } = useLoad(load);
  return (
    <>
      {state.status === 'loading' && <Loading>Reading the measures</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Flow data={state.data} />}
    </>
  );
}

/**
 * Gate comments by week and by gate: how often a move broke a gate and went ahead with a
 * comment. A count of the team's system, never of a person. A server that has no such count
 * (an older one) shows nothing here.
 */
function GateCommentsSection() {
  const { query } = useTeam();
  const load = useCallback(() => api.getGateComments(query), [query]);
  const { state, retry } = useLoad(load);
  if (state.status === 'loading') return null;
  if (state.status === 'failed') {
    if (state.error.status === 404) return null;
    return (
      <>
        <h2>Gate comments</h2>
        <LoadError error={state.error} onRetry={retry} />
      </>
    );
  }
  const { gates, weeks, slicesRead, notes } = state.data;
  return (
    <>
      <h2>Gate comments</h2>
      <p className="muted">
        How many moves that broke a gate and went ahead with a comment, in each week, by gate. A gate asks for
        a comment and never stops a move. This is a count for the team, never by person. From the gate logs of{' '}
        {slicesRead} {slicesRead === 1 ? 'slice' : 'slices'}.
      </p>
      <TableRegion label="Gate comments by week">
        <table>
          <thead>
            <tr>
              <th scope="col">Week starting</th>
              {gates.map((gate) => (
                <th scope="col" key={gate.id}>
                  {gate.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.week}>
                <th scope="row">{week.week}</th>
                {gates.map((gate) => (
                  <td key={gate.id}>{week.counts[gate.id] ?? 0}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableRegion>
      {notes.map((note) => (
        <p className="muted" key={note}>
          {note}
        </p>
      ))}
    </>
  );
}

function Reporting() {
  const { query } = useTeam();
  const [since, setSince] = useState('');
  const [typed, setTyped] = useState('');
  const load = useCallback(() => api.getReport(query, since), [query, since]);
  const { state, retry } = useLoad(load);
  // Lines added from the fortnight, waiting to join part 4 of the report.
  const [added, setAdded] = useState<string[]>([]);
  const addLine = useCallback((text: string) => setAdded((held) => [...held, text]), []);
  const taken = useCallback(() => setAdded([]), []);
  return (
    <section className="page">
      <PageHeader title="Reporting" />
      <p className="notice reporting-banner">{REPORT_BANNER}</p>
      <p className="muted">
        What is shown is read from the tracker and held for five minutes, so reading it again sooner costs the
        tracker nothing and shows nothing new; anything recorded or moved from here is read afresh. Anyone
        signed in can read any team's measures and report.
      </p>
      {state.status === 'loaded' && <DecisionsFirst report={state.data.report} />}
      <Panel title="Flow">
        <FlowSection />
        <RitualsSection onAdd={addLine} />
        <CapitalisationSection />
        <CheckpointSection />
        <GateCommentsSection />
      </Panel>
      <Panel title="Report">
        <ReportSection
          state={state}
          retry={retry}
          typed={typed}
          onTyped={setTyped}
          onSince={setSince}
          added={added}
          onTaken={taken}
        />
      </Panel>
    </section>
  );
}

/** What needs deciding, then the flow measures as small plain charts, then the five-part report. Reads only. */
export function ReportingPage() {
  usePageTitle('Reporting');
  const modules = useModules();
  if (modules === null) return null;
  if (modules.reporting !== true) {
    return (
      <section className="page">
        <PageHeader title="Reporting" />
        <p className="muted">Reporting is switched off for this deployment (modules.reporting).</p>
      </section>
    );
  }
  return <Reporting />;
}
