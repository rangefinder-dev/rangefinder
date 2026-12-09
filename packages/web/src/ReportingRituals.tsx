import {
  type Fortnight,
  historyFromSays,
  type LongestLine,
  type PassedOver,
  type ProvedLine,
  periodDays,
  type RitualsResponse,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { LoadError, Loading, TableRegion, useLoad } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';

const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;
const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The days a fortnight covers, the last of them included: "2026-11-09 to 2026-11-22". */
const fortnightDays = (fortnight: Fortnight): string =>
  periodDays({ since: fortnight.since, until: fortnight.until });

function Notes({ notes }: { notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="muted">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

/**
 * A line for the report's decisions needed, made by a rule from the figures and the person's to
 * change: what waited longest, and a place to say what is needed from outside the team.
 */
export function decisionLine(fortnight: Fortnight): string {
  const first = fortnight.waited.stages[0];
  const when = fortnightDays(fortnight);
  if (first === undefined) return `From the fortnight ${when}: decision needed from outside the team: `;
  return `Work waited longest in ${stageLabel(first.stage)} in the fortnight ${when}: ${days(first.totalDays)} over ${noun(first.stays, 'stay')}, the longest ${days(first.longestDays)}. Decision needed from outside the team: `;
}

function Proved({ line }: { line: ProvedLine }) {
  const name =
    line.kind === 'slice' ? (
      <Link to={`/slices/${encodeURIComponent(line.key)}`}>{line.key}</Link>
    ) : (
      <>
        <TrackerLink url={line.url} name={line.key}>
          {line.key}
        </TrackerLink>{' '}
        (defect)
      </>
    );
  return (
    <li>
      <span className="key">{name}</span>{' '}
      {line.title === null ? <span className="muted">(not listed by the tracker)</span> : line.title}{' '}
      <span className="muted">proved {line.at.slice(0, 10)}</span>
    </li>
  );
}

function Longest({ lines }: { lines: readonly LongestLine[] }) {
  return (
    <TableRegion label="The longest from planning to proved">
      <table aria-label="The longest from planning to proved">
        <thead>
          <tr>
            <th scope="col">Slice</th>
            <th scope="col">Planning to proved</th>
            <th scope="col">Days in each stage</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((one) => (
            <tr key={one.key}>
              <th scope="row">
                <span className="key">
                  <Link to={`/slices/${encodeURIComponent(one.key)}`}>{one.key}</Link>
                </span>{' '}
                {one.title ?? ''}
              </th>
              <td>
                {days(one.days)}
                {one.fromBuild ? ' (from in build)' : ''}
              </td>
              <td>{one.stages.map((stage) => `${stageLabel(stage.stage)} ${stage.days}`).join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

function FortnightView({ fortnight, onAdd }: { fortnight: Fortnight; onAdd(text: string): void }) {
  const fieldId = useId();
  const [text, setText] = useState(() => decisionLine(fortnight));
  const [said, setSaid] = useState('');
  const { proved, longest, waited, rework } = fortnight;
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    onAdd(text.trim());
    setSaid('Added to part 4 of the report below. It is kept in this page only.');
  };
  return (
    <>
      <p className="muted">The two whole weeks {fortnightDays(fortnight)}, Monday to Sunday in UTC.</p>
      <h3>Proved in the fortnight</h3>
      <p>
        Proved: {noun(proved.slices, 'slice')}
        {proved.defects === null
          ? '; defects are not known (this tracker reads no defects).'
          : ` and ${noun(proved.defects, 'defect')}.`}
      </p>
      {proved.lines.length > 0 && (
        <ul className="plain-list" aria-label="Proved in the fortnight">
          {proved.lines.map((line) => (
            <Proved key={line.key} line={line} />
          ))}
        </ul>
      )}
      {proved.notShown > 0 && <p className="muted">{proved.notShown} more are not shown.</p>}
      {proved.untitled > 0 && (
        <p className="muted">
          {noun(proved.untitled, 'one')} shown by key alone: the tracker's lists no longer name{' '}
          {proved.untitled === 1 ? 'it' : 'them'}.
        </p>
      )}

      <h3>The longest from planning to proved</h3>
      {longest.lines.length === 0 ? (
        <p className="muted">No slice proved in the fortnight has a clock from planning.</p>
      ) : (
        <>
          <Longest lines={longest.lines} />
          <p className="muted">
            The {longest.lines.length} longest of {longest.considered}.
            {longest.notShown > 0 ? ` ${longest.notShown} more are not shown.` : ''}
          </p>
        </>
      )}
      {longest.leftOut > 0 && (
        <p className="muted">
          {noun(longest.leftOut, 'slice')} proved in the fortnight left out of this: no clock to start from.
        </p>
      )}

      <h3>Where work waited</h3>
      {waited.stages.length === 0 ? (
        <p className="muted">No stay in a stage ended in the fortnight.</p>
      ) : (
        <TableRegion label="Where work waited">
          <table aria-label="Where work waited">
            <thead>
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Days in all</th>
                <th scope="col">Stays</th>
                <th scope="col">Median stay</th>
                <th scope="col">Longest stay</th>
              </tr>
            </thead>
            <tbody>
              {waited.stages.map((one) => (
                <tr key={one.stage}>
                  <th scope="row">{stageLabel(one.stage)}</th>
                  <td>{one.totalDays}</td>
                  <td>{one.stays}</td>
                  <td>{one.medianDays}</td>
                  <td>{one.longestDays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableRegion>
      )}

      <h3>Came back as rework</h3>
      <p>
        Came back as rework: {noun(rework.moves, 'move')} to an earlier stage by{' '}
        {noun(rework.slices, 'slice')}; {noun(rework.reopened, 'slice')} reopened after release;{' '}
        {rework.defectsRaised === null
          ? 'defects raised are not known (this tracker reads no defects).'
          : `${noun(rework.defectsRaised, 'defect')} raised.`}
      </p>
      <Notes notes={fortnight.notes} />

      <form onSubmit={add} className="report-add">
        <label htmlFor={fieldId}>A line for the report's decisions needed</label>
        <textarea
          id={fieldId}
          rows={3}
          maxLength={1000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="button" disabled={text.trim() === ''}>
          Add this line to the report's decisions needed
        </button>
        <span role="status">{said}</span>
      </form>
      <p className="muted">
        Anything outside the team goes upward as a decision needed. The line is yours to change before it is
        added, and it is kept in this page only: nothing is stored or sent.
      </p>
    </>
  );
}

function PassedOverView({ passedOver }: { passedOver: PassedOver }) {
  const { top } = passedOver;
  return (
    <>
      {passedOver.why !== null && <p className="notice notice-warning">{passedOver.why}</p>}
      {passedOver.why === null && (
        <p>
          {noun(passedOver.claims, 'claim')} in the history read.{' '}
          {passedOver.skipped.length === 0
            ? 'No slice was passed over.'
            : `${noun(passedOver.skipped.length + passedOver.skippedNotShown, 'slice')} ${passedOver.skipped.length + passedOver.skippedNotShown === 1 ? 'was' : 'were'} passed over.`}
        </p>
      )}
      {passedOver.skipped.length > 0 && (
        <TableRegion label="Slices passed over">
          <table aria-label="Slices passed over">
            <thead>
              <tr>
                <th scope="col">Slice</th>
                <th scope="col">Times passed over</th>
                <th scope="col">Last</th>
                <th scope="col">Now</th>
              </tr>
            </thead>
            <tbody>
              {passedOver.skipped.map((one) => (
                <tr key={one.key}>
                  <th scope="row">
                    <span className="key">
                      <Link to={`/slices/${encodeURIComponent(one.key)}`}>{one.key}</Link>
                    </span>{' '}
                    {one.title}
                  </th>
                  <td>{one.timesPassedOver}</td>
                  <td>{one.lastAt.slice(0, 10)}</td>
                  <td>
                    {one.now === 'waiting'
                      ? 'Still in Committed'
                      : one.now === 'claimed-by-this-team'
                        ? 'Claimed later by this team'
                        : `Claimed later${one.claimedBy === null ? '' : ` by ${one.claimedBy}`}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableRegion>
      )}
      {passedOver.skippedNotShown > 0 && (
        <p className="muted">{passedOver.skippedNotShown} more are not shown.</p>
      )}
      {top !== null && (
        <p>
          The top of Committed, <span className="key">{top.key}</span> {top.title}, has waited{' '}
          {top.waitingDays === null
            ? 'an amount of time that is not known'
            : `${top.atLeast ? 'at least ' : ''}${days(top.waitingDays)} unclaimed`}
          {top.since === null ? '' : ` (since ${top.since.slice(0, 10)})`}.
        </p>
      )}
      {passedOver.advice !== null && <p className="notice">{passedOver.advice}</p>}
      <Notes notes={passedOver.notes} />
    </>
  );
}

/**
 * The fortnight (retrospective and demonstration) and the slices passed over (program
 * prioritisation): both read-only, made from the history the measures read, never per person.
 */
export function RitualsSection({ onAdd }: { onAdd(text: string): void }) {
  const { query } = useTeam();
  const load = useCallback(() => api.getRituals(query), [query]);
  const { state, retry } = useLoad(load);
  if (state.status === 'loading') return <Loading>Reading the fortnight</Loading>;
  if (state.status === 'failed') return <LoadError error={state.error} onRetry={retry} />;
  const data: RitualsResponse = state.data;
  return (
    <>
      <section aria-labelledby="fortnight-heading">
        <h2 id="fortnight-heading">The fortnight</h2>
        <p className="muted">
          For the retrospective and the demonstration: what was proved, where work waited, what came back.
          Made from the history the measures read. It is never per person, and it is not a target.
        </p>
        {data.historyFrom && <p className="notice">{historyFromSays(data.historyFrom)}</p>}
        <Notes notes={data.missing} />
        {data.fortnight === null ? (
          <p className="muted">The fortnight is not known: what could not be read is said above.</p>
        ) : (
          <FortnightView fortnight={data.fortnight} onAdd={onAdd} />
        )}
      </section>
      <section aria-labelledby="passed-over-heading">
        <h2 id="passed-over-heading">Slices passed over</h2>
        <p className="muted">
          For program prioritisation: slices a team skipped to claim one ranked below it. Advice only:
          Rangefinder does not reorder Committed. It is never per person.
        </p>
        {data.passedOver === null ? (
          <p className="muted">Slices passed over are not known: what could not be read is said above.</p>
        ) : (
          <PassedOverView passedOver={data.passedOver} />
        )}
      </section>
    </>
  );
}
