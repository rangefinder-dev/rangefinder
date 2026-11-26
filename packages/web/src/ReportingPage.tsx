import {
  columnSays,
  type Distribution,
  deliveredEmpty,
  type FlowResponse,
  isOwnLine,
  linePlain,
  REPORT_BANNER,
  REPORT_EMPTY,
  REPORT_PARTS,
  type Report,
  type ReportItem,
  type ReportLine,
  reportMarkdown,
  TREND_RULE,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { LoadError, Loading, TableRegion, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import './release-proof.css';
import './reporting.css';

const UNKNOWN = 'not known';
const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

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
function spread(stat: Distribution, of: string): string {
  if (stat.median === null || stat.p85 === null) return stat.why ?? 'n/a';
  return `median ${days(stat.median)}, 85th percentile ${days(stat.p85)}, from ${stat.n} ${of}.${stat.why ? ` ${stat.why}` : ''}`;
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

function Flow({ data }: { data: FlowResponse }) {
  const { flow, forecast, queue } = data;
  return (
    <>
      <Notes notes={data.missing} warning />
      <Notes notes={data.notes} />
      {flow !== null && (
        <>
          <p className="muted">
            {flow.historyWeeks} of {flow.weeks.length} whole weeks of history, to the week starting{' '}
            {flow.until.slice(0, 10)}. Weeks are Monday to Sunday in UTC. A dash is a week the history does
            not reach.
          </p>

          <h3>Throughput</h3>
          <div className="reporting-figures">
            <figure className="reporting-figure">
              <figcaption>Slices reaching ready for release each week (the team's throughput)</figcaption>
              {flow.throughput.teamDone.why === null ? (
                <WeekChart
                  title="Slices reaching ready for release each week"
                  weeks={flow.weeks}
                  values={flow.throughput.teamDone.weeks}
                />
              ) : (
                <p>{flow.throughput.teamDone.why}</p>
              )}
              <p className="muted">
                Tasks reaching ready for release:{' '}
                {flow.throughput.tasksTeamDone.why ?? `${flow.throughput.tasksTeamDone.total} in the window.`}
              </p>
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
            </figure>
          </div>
          <WeekTable
            name="Throughput each week"
            weeks={flow.weeks}
            columns={[
              { heading: 'Slices reaching ready for release', values: flow.throughput.teamDone.weeks },
              ...(flow.throughput.tasksTeamDone.why === null
                ? [
                    {
                      heading: 'Tasks reaching ready for release',
                      values: flow.throughput.tasksTeamDone.weeks,
                    },
                  ]
                : []),
              { heading: 'Slices released', values: flow.throughput.released.weeks },
            ]}
          />

          <h3>Cycle time</h3>
          <p className="reporting-stat">
            The team's, from in build to ready for release: {spread(flow.cycleTime.buildToTeamDone, 'slices')}
          </p>
          <p className="reporting-stat">
            The slice's, from committed to released: {spread(flow.cycleTime.committedToReleased, 'slices')}
          </p>

          <h3>Work in progress</h3>
          {data.columns === null ? (
            <p className="muted">What is in each column now could not be read.</p>
          ) : (
            <ul className="plain-list">
              {data.columns.map((column) => (
                <li key={column.stage}>{columnSays(column, data.countBy)}</li>
              ))}
            </ul>
          )}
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

          <h3>Ageing</h3>
          {flow.ageing.items.length === 0 ? (
            <p className="muted">Nothing is in flight.</p>
          ) : (
            <>
              <p className="reporting-stat">
                {flow.ageing.items.length + flow.ageing.notListed} in flight; {flow.ageing.over} longer in
                their stage than 85 in a hundred finished stays there.
              </p>
              <TableRegion label="Items in flight by age">
                <table aria-label="Items in flight by age">
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col">Stage</th>
                      <th scope="col">Days in it</th>
                      <th scope="col">85th percentile there</th>
                      <th scope="col">Past it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {flow.ageing.items.map((item) => (
                      <tr key={item.key}>
                        <th scope="row" className="key">
                          {item.kind === 'slice' ? (
                            <Link to={`/slices/${encodeURIComponent(item.key)}`}>{item.key}</Link>
                          ) : (
                            `${item.key} (defect)`
                          )}
                        </th>
                        <td>{stageLabel(item.stage)}</td>
                        <td>{item.days}</td>
                        <td>{item.p85 ?? 'n/a: too few finished stays'}</td>
                        <td>{item.over === null ? 'n/a' : item.over ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableRegion>
              {flow.ageing.notListed > 0 && <p className="muted">and {flow.ageing.notListed} more.</p>}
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
              : `${flow.rework.wentBackwards.count} of ${flow.rework.wentBackwards.of} (${Math.round(flow.rework.wentBackwards.share * 100)}%).`}
          </p>
          <p className="reporting-stat">
            Slices reopened after release: {flow.rework.reopened.count} of {flow.rework.reopened.of} the
            history knows to have been released.
          </p>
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
            From the slices released in each of the last {forecast.weeksOfHistory} whole weeks (
            {forecast.released} in all), by {forecast.trials.toLocaleString('en')} seeded trials: the same
            history always gives the same dates. Each date is the end of a week. It is a range, never one
            date.
          </p>
          <TableRegion label="Forecast">
            <table aria-label="Forecast">
              <thead>
                <tr>
                  <th scope="col">Slice</th>
                  <th scope="col">Now</th>
                  <th scope="col">50% by</th>
                  <th scope="col">85% by</th>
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
                      <td>{item?.p50 ?? 'n/a'}</td>
                      <td>{item?.p85 ?? (item?.why ? 'n/a: past the horizon' : 'n/a')}</td>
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

/** Where a line came from, as a link: a slice's page, a release's page where there is one, a defect's ticket. */
function Ref({ line }: { line: ReportLine }) {
  const modules = useModules();
  const { ref } = line;
  if (!ref) return null;
  if (ref.kind === 'release') {
    return (
      <>
        Release{' '}
        {modules?.release === true ? (
          <Link to={`/releases/${encodeURIComponent(ref.key)}`}>{ref.title}</Link>
        ) : (
          ref.title
        )}
        :{' '}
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
      </span>{' '}
      {ref.title}:{' '}
    </>
  );
}

function LineText({ line, withDate = false }: { line: ReportLine; withDate?: boolean }) {
  return (
    <>
      <Ref line={line} />
      {line.says}
      {/* As recorded in the tracker: shown as the text it is, in quotation marks. */}
      {line.quoted.map((words) => (
        <span key={words} className="quoted">
          {' '}
          <span>"{words}"</span>
        </span>
      ))}
      {withDate && <> {line.by ? <span>By {line.by}.</span> : <span>No date known.</span>}</>}
    </>
  );
}

function Lines({ lines, empty }: { lines: readonly ReportLine[]; empty: string | null }) {
  if (lines.length === 0) return empty === null ? null : <p className="muted">{empty}</p>;
  return (
    <ul className="report-lines">
      {lines.map((line, index) => (
        // A part may hold the same sentence twice (two columns with nothing in them): the place tells them apart.
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a report are never reordered
        <li key={`${index}:${line.rule}:${line.ref?.key ?? ''}`}>
          <LineText line={line} />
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
}: {
  part: 'decisionsNeeded' | 'changed';
  number: 4 | 5;
  held: Held[];
  onChange(next: Held[]): void;
  withDate: boolean;
  empty: string;
  notes: readonly string[];
}) {
  const headingId = useId();
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [adding, setAdding] = useState('');
  const keep = (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    const text = editing.text.trim();
    if (text !== '')
      onChange(held.map((one) => (one.id === editing.id ? { id: one.id, item: { text } } : one)));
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
    <section className="report-part" aria-labelledby={headingId}>
      <h3 id={headingId}>{REPORT_PARTS[part][0]}</h3>
      <p className="muted">{REPORT_PARTS[part][1]}</p>
      {held.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="report-lines">
          {held.map(({ id, item }, index) =>
            editing?.id === id ? (
              <li key={id}>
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
                {isOwnLine(item) ? item.text : <LineText line={item} withDate={withDate} />}
                <span className="report-line-actions">
                  <button
                    type="button"
                    className="button"
                    aria-label={`Change line ${index + 1} of part ${number}`}
                    onClick={() =>
                      setEditing({ id, text: isOwnLine(item) ? item.text : linePlain(item, withDate) })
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

function ReportBody({ report }: { report: Report }) {
  // Parts 4 and 5 as the person has left them. Held here and nowhere else: a new reading of the
  // report starts them afresh.
  const [needed, setNeeded] = useState<Held[]>(() => asHeld(report.decisionsNeeded.lines));
  const [changed, setChanged] = useState<Held[]>(() => asHeld(report.changed.lines));
  useEffect(() => {
    setNeeded(asHeld(report.decisionsNeeded.lines));
    setChanged(asHeld(report.changed.lines));
  }, [report]);
  const [said, setSaid] = useState('');
  const text = useMemo(
    () =>
      reportMarkdown(report, {
        decisionsNeeded: needed.map((one) => one.item),
        changed: changed.map((one) => one.item),
      }),
    [report, needed, changed],
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid('Copied.');
    } catch {
      setSaid('It could not be copied: select the text and copy it by hand.');
    }
  };
  // A Blob handed to the browser: a data: address is refused by some browsers and cut short by others.
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `report-${report.period.until.slice(0, 10)}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const empty = deliveredEmpty(report);
  return (
    <>
      <p className="muted">
        {report.period.since.slice(0, 10)} to {report.period.until.slice(0, 10)}, for{' '}
        {report.team ?? 'every team'}. Every line is made by a rule from what the tracker holds, and links to
        where it came from; nothing here is written by a model.
      </p>
      <Notes notes={report.missing} warning />

      <section className="report-part">
        <h3>{REPORT_PARTS.delivered[0]}</h3>
        <p className="muted">{REPORT_PARTS.delivered[1]}</p>
        {empty !== null && <p className="muted">{empty}</p>}
        {report.delivered.groups.map((group) => (
          <div key={group.feature ?? ''}>
            <h4>{group.feature ?? 'No feature'}</h4>
            <Lines lines={group.lines} empty={null} />
          </div>
        ))}
        {report.delivered.notSwitchedOn !== null && (
          <>
            <h4>Deployed, not yet switched on</h4>
            <Lines lines={report.delivered.notSwitchedOn} empty={REPORT_EMPTY.notSwitchedOn} />
          </>
        )}
        <Notes notes={report.delivered.notes} />
      </section>

      <section className="report-part">
        <h3>{REPORT_PARTS.inProgress[0]}</h3>
        <p className="muted">{REPORT_PARTS.inProgress[1]}</p>
        <Lines lines={report.inProgress.lines} empty={REPORT_EMPTY.inProgress} />
        <Notes notes={report.inProgress.notes} />
      </section>

      <section className="report-part">
        <h3>{REPORT_PARTS.forecast[0]}</h3>
        <p className="muted">{REPORT_PARTS.forecast[1]}</p>
        <p>{report.forecast.why ?? report.forecast.basis}</p>
        <Lines lines={report.forecast.lines} empty={null} />
        <Notes notes={report.forecast.notes} />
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
        empty={REPORT_EMPTY.decisionsNeeded}
        notes={report.decisionsNeeded.notes}
      />
      <OwnPart
        part="changed"
        number={5}
        held={changed}
        onChange={setChanged}
        withDate={false}
        empty={REPORT_EMPTY.changed}
        notes={report.changed.notes}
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

      <h3>The report as Markdown</h3>
      <div className="release-document-actions">
        <button type="button" className="button" aria-label="Copy the report" onClick={() => void copy()}>
          Copy
        </button>
        <button type="button" className="button" aria-label="Download the report" onClick={download}>
          Download
        </button>
        <span role="status">{said}</span>
      </div>
      {/* Shown as the text it is: Markdown to copy, never drawn as markup. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard */}
      <section className="release-document" aria-label="The report as Markdown" tabIndex={0}>
        <pre>{text}</pre>
      </section>
    </>
  );
}

function ReportSection() {
  const { query } = useTeam();
  const [since, setSince] = useState('');
  const [typed, setTyped] = useState('');
  const dayId = useId();
  const load = useCallback(() => api.getReport(query, since), [query, since]);
  const { state, retry } = useLoad(load);
  return (
    <>
      <form
        className="report-form"
        onSubmit={(event) => {
          event.preventDefault();
          setSince(typed);
        }}
      >
        <label htmlFor={dayId}>
          From
          <input id={dayId} type="date" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <button type="submit" className="button">
          Make the report
        </button>
        <span className="muted">Left empty: from the start of the last whole week (a Monday, in UTC).</span>
      </form>
      {state.status === 'loading' && <Loading>Making the report</Loading>}
      {state.status === 'failed' &&
        (state.error.code === 'bad_period' ? (
          <p className="notice notice-warning" role="alert">
            A report cannot start from that day: choose a day in the last 26 weeks that is not after today.
          </p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {state.status === 'loaded' && <ReportBody report={state.data.report} />}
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

/** Flow measures as small plain charts, then the five-part report. Reads only. */
export function ReportingPage() {
  usePageTitle('Reporting');
  const modules = useModules();
  if (modules === null) return null;
  if (modules.reporting !== true) {
    return (
      <section>
        <h1>Reporting</h1>
        <p className="muted">Reporting is switched off for this deployment (modules.reporting).</p>
      </section>
    );
  }
  return (
    <section>
      <h1>Reporting</h1>
      <p className="notice reporting-banner">{REPORT_BANNER}</p>
      <p className="muted">
        What is shown is read from the tracker and held for five minutes, so reading it again sooner costs the
        tracker nothing and shows nothing new.
      </p>
      <h2>Flow</h2>
      <FlowSection />
      <h2>Report</h2>
      <ReportSection />
    </section>
  );
}
