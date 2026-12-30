import {
  ActiveSlicesSchema,
  activeSlicesWords,
  BoardGatesSchema,
  type BoardIncidents,
  BoardIncidentsSchema,
  type BoardLearn,
  BoardLearnSchema,
  type BoardLinkChecks,
  BoardLinkChecksSchema,
  BoardSpecifySchema,
  ImprovementWaitingSchema,
  improvementWords,
  linkedSaid,
  ShapedAheadSchema,
  SliceNamesSchema,
  StageSchema,
  SymptomsSchema,
  shapedAheadWords,
  sliceNamesWords,
  TrackerProblemSchema,
} from '@rangefinder-dev/core/model';
import { type ReactNode, useCallback, useId } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { ApiError } from './api';
import { BoardSend } from './BoardSend';
import { remembered } from './cache';
import { LinkedText } from './LinkedText';
import { LoadError, Loading, Problems, TableRegion, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';

/**
 * The server's board summary. Declared here, not imported, because the package that computes it is
 * server-side code; the shape is checked on arrival like every other response.
 */
/** On an entry that is a defect and not a slice: it has no page here, only its ticket in the tracker. */
const DefectMarkSchema = z.object({ urgent: z.boolean(), url: z.string().nullable() }).optional();

const BoardResponseSchema = z.object({
  summary: z.object({
    asOf: z.string(),
    countBy: z.enum(['task', 'slice']),
    staleAfterDays: z.number(),
    columns: z.array(
      z.object({
        stage: StageSchema,
        count: z.number(),
        /** How many of the count are defects, and how many defects at the stage are not in it. */
        defects: z.number().optional(),
        defectsNotCounted: z.number().optional(),
        limit: z.number().nullable(),
        /** True when the limit is the book's suggestion and not one the team set. */
        limitSuggested: z.literal(true).optional(),
        state: z.enum(['under', 'at', 'over']),
      }),
    ),
    stuck: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        stage: StageSchema,
        daysSinceUpdate: z.number(),
        defect: DefectMarkSchema,
      }),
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
          defect: DefectMarkSchema,
        }),
      )
      .default([]),
    blockedMore: z.number().default(0),
    /** Absent when no flag was looked at (the release module is off); empty when all agrees. */
    flagDisagrees: z
      .array(z.object({ key: z.string(), title: z.string(), stage: StageSchema, message: z.string() }))
      .optional(),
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
  /** Only where the Specify module is on: the slices in Planning or later that are not ready by their specification. */
  specify: BoardSpecifySchema.optional(),
  /** Only where moves are on: the slices sitting past a gate with no comment recorded for it. */
  gates: BoardGatesSchema.optional(),
  /** Only when a team has more slices in Shaping and Specifying than the limit: those teams. */
  shaped: ShapedAheadSchema.optional(),
  /** Only with Specify on: linked documents never checked against the code or the system, or not lately. */
  links: BoardLinkChecksSchema.optional(),
  /** Only with the release module on: released, past the review date, and no Learn decision. */
  learn: BoardLearnSchema.optional(),
  /** Only with Operate on: the incidents closed lately that left nothing recorded. */
  incidents: BoardIncidentsSchema.optional(),
  /** Only when a team has more slices in build than its number: those teams. */
  activeSlices: ActiveSlicesSchema.optional(),
  /** Only when some slice in flight is not named in the form: how many, and the first few. */
  names: SliceNamesSchema.optional(),
  /** Only when an age is agreed: improvement work that has waited near the top longer than it. */
  improvement: ImprovementWaitingSchema.optional(),
  /** What the data shows of the book's symptoms, Read-only. */
  symptoms: SymptomsSchema.optional(),
});
type BoardResponse = z.infer<typeof BoardResponseSchema>;
type Column = BoardResponse['summary']['columns'][number];

/** Kept while moving between pages, and read again on Refresh, like everything else the boards show. */
function loadBoard(teamQuery: string): Promise<BoardResponse> {
  return remembered(`/api/board${teamQuery}`, () => readBoard(teamQuery));
}

async function readBoard(teamQuery: string): Promise<BoardResponse> {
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
  return `${countText(column)}${defectsText(column)}`;
}

function countText(column: Column): string {
  if (column.limit === null) return `${column.count}, no limit`;
  const base = `${column.count} of ${column.limit}`;
  // A limit nobody set is the book's suggestion, and is called that.
  const limit = column.limitSuggested ? 'suggested limit' : 'limit';
  if (column.state === 'over') return `${base}, over the ${limit}`;
  if (column.state === 'at') return `${base}, at the ${limit}`;
  return column.limitSuggested ? `${base}, ${limit}` : base;
}

/** What the count holds of defects and what it leaves out, as the Team board's headings say it. */
function defectsText(column: Column): string {
  const counted = column.defects ?? 0;
  const not = column.defectsNotCounted ?? 0;
  if (counted === 0 && not === 0) return '';
  if (counted === 0) return ` (${not} ${not === 1 ? 'defect' : 'defects'} with no team, not counted)`;
  const defects = `${counted} ${counted === 1 ? 'defect' : 'defects'}`;
  return not === 0 ? ` (${defects})` : ` (${defects}; ${not} with no team, not counted)`;
}

/**
 * The key of a slice or of a defect. A slice has a page here; a defect has only its ticket in the
 * tracker, and says that it is a defect, and an urgent one, in words.
 */
function WorkKey({
  work,
}: {
  work: { key: string; defect?: { urgent: boolean; url: string | null } | undefined };
}) {
  if (!work.defect) return <Link to={`/slices/${encodeURIComponent(work.key)}`}>{work.key}</Link>;
  return (
    <>
      {work.defect.urgent ? 'Urgent defect ' : 'Defect '}
      <TrackerLink url={work.defect.url} name={`Open ${work.key}`}>
        {work.key}
      </TrackerLink>
    </>
  );
}

const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** Where the summary sits decides how deep its headings are: under a page's h1, or under a panel's h2. */
type Level = 2 | 3;
function Heading({ level, id, children }: { level: Level; id?: string; children: ReactNode }) {
  return level === 2 ? <h2 id={id}>{children}</h2> : <h3 id={id}>{children}</h3>;
}

/** "in Planning", "in build": a stage as it reads after "in", whatever its name begins with. */
const inStage = (label: string): string => `in ${label.startsWith('In ') ? label.slice(3) : label}`;

/**
 * Slices in Planning or later whose specification does not meet the ready conditions. Words and
 * links only: it advises, and there is nothing in it to press.
 */
function NotReady({ specify, level }: { specify: NonNullable<BoardResponse['specify']>; level: Level }) {
  if (specify.notReady.length === 0 && specify.unspecified === 0) return null;
  return (
    <section>
      <Heading level={level}>Not ready by their specification</Heading>
      {specify.notReady.length > 0 && (
        <ul className="plain-list">
          {specify.notReady.map((slice) => (
            <li key={slice.key}>
              <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
              <LinkedText text={slice.title} />: {inStage(stageLabel(slice.stage))}, but{' '}
              <LinkedText text={slice.why} />.
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        {specify.notReadyMore > 0 && `And ${specify.notReadyMore} more. `}
        {specify.unspecified > 0 &&
          `${specify.unspecified} ${specify.unspecified === 1 ? 'slice' : 'slices'} in Planning or later ${specify.unspecified === 1 ? 'has' : 'have'} no specification. `}
        {specify.notLookedAt > 0 && `${specify.notLookedAt} more were not looked at. `}
        This advises: nothing is blocked or moved by it.
      </p>
    </section>
  );
}

/**
 * Teams with more slices in Shaping and Specifying than the limit: the book's "shaping far ahead is
 * waste". Words and links only: it advises, it is no gate, and there is nothing in it to press.
 */
function ShapedAhead({ shaped, level }: { shaped: NonNullable<BoardResponse['shaped']>; level: Level }) {
  const limit = shaped.limit;
  if (limit === null || shaped.teams.length === 0) return null;
  return (
    <section>
      <Heading level={level}>Shaping limit</Heading>
      <ul className="plain-list">
        {shaped.teams.map((one) => (
          <li key={one.team ?? ''}>
            {shapedAheadWords(one, limit, true)}{' '}
            {one.keys.map((key) => (
              <span key={key}>
                <Link to={`/slices/${encodeURIComponent(key)}`}>{key}</Link>{' '}
              </span>
            ))}
            {one.count > one.keys.length && `and ${one.count - one.keys.length} more.`}
          </li>
        ))}
      </ul>
      <p className="muted">
        {shaped.notLookedAt > 0 &&
          `${shaped.notLookedAt} more ${shaped.notLookedAt === 1 ? 'slice' : 'slices'} before Planning were not looked at. `}
        This advises: it is not a gate, and nothing is blocked or moved by it.
      </p>
    </section>
  );
}

/**
 * Slices sitting where a move through Rangefinder would have asked for a comment, with none
 * recorded: what was moved in Jira itself. Words and links only: there is nothing in it to press.
 */
function PastGates({ gates, level }: { gates: NonNullable<BoardResponse['gates']>; level: Level }) {
  // A spike or enabling work in Planning was not asked the ready conditions: counted, and no more.
  const exempt = gates.exempt ?? 0;
  const exemptLine =
    exempt > 0 ? (
      <p className="muted">
        {exempt === 1
          ? '1 item in Planning is a spike or enabling work: the ready conditions were not asked of it.'
          : `${exempt} items in Planning are a spike or enabling work: the ready conditions were not asked of them.`}
      </p>
    ) : null;
  if (gates.sitting.length === 0 && (gates.unknown ?? []).length === 0) return exemptLine;
  const label = (stage: string): string => {
    const known = StageSchema.safeParse(stage);
    return known.success ? inStage(stageLabel(known.data)) : `in ${stage}`;
  };
  return (
    <section>
      <Heading level={level}>Past a gate with no comment recorded</Heading>
      <ul className="plain-list">
        {gates.sitting.map((slice) => (
          <li key={`${slice.key}:${slice.gate.id}`}>
            <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
            <LinkedText text={slice.title} />: {label(slice.stage)}. {slice.gate.name}:{' '}
            <LinkedText text={slice.gate.reason} />
          </li>
        ))}
        {/* A column past a gate where which slice went past it is not known: no slice is named. */}
        {gates.unknown.map((column) => (
          <li key={`${column.stage}:${column.gate.id}`}>
            {column.gate.name}: <LinkedText text={column.gate.reason} />
          </li>
        ))}
      </ul>
      <p className="muted">
        {gates.more > 0 && `And ${gates.more} more. `}
        {gates.notLookedAt > 0 &&
          `${gates.notLookedAt} more ${gates.notLookedAt === 1 ? 'slice was' : 'slices were'} not looked at. `}
        A move made in Jira itself is not seen when it is made. This advises: nothing is blocked or moved by
        it.
      </p>
      {exemptLine}
    </section>
  );
}

/**
 * Incidents closed lately with nothing recorded of what they left behind, oldest closed first.
 * An incident that leaves nothing behind will happen again. It advises: nothing is moved or
 * reopened by it, and no person is named.
 */
function IncidentsLeftNothing({ incidents, level }: { incidents: BoardIncidents; level: Level }) {
  if (incidents.count === 0 && incidents.notLookedAt === 0 && incidents.notes.length === 0) return null;
  const { count, days } = incidents;
  return (
    <section>
      <Heading level={level}>Incidents closed with nothing left behind</Heading>
      <p>
        {count === 0
          ? `No incident closed in the last ${days} days that was looked at has nothing recorded.`
          : `${count} ${count === 1 ? 'incident' : 'incidents'} closed in the last ${days} days ${count === 1 ? 'has' : 'have'} nothing recorded of what ${count === 1 ? 'it' : 'they'} left behind.`}
      </p>
      {incidents.listed.length > 0 && (
        <ul className="plain-list">
          {incidents.listed.map((one) => (
            <li key={one.key}>
              <Link to={`/incidents/${encodeURIComponent(one.key)}`}>{one.key}</Link>{' '}
              <LinkedText text={one.title} />:{' '}
              {one.closedAt === null ? 'closed on a day not known' : `closed ${one.closedAt.slice(0, 10)}`}.
              {one.unreadable && ' Its note of what it left behind cannot be read.'}
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        {incidents.more > 0 && `And ${incidents.more} more. `}
        {incidents.notLookedAt > 0 &&
          `${incidents.notLookedAt} more closed ${incidents.notLookedAt === 1 ? 'incident was' : 'incidents were'} not looked at. `}
        {incidents.notes.map((note) => `${note} `)}A test, an alert, a changed instruction, a toil item or a
        slice, or the reason for nothing, is recorded on the incident{'\u2019'}s page. This advises: nothing
        is moved or reopened by it.
      </p>
    </section>
  );
}

/**
 * Released and not decided: the slices past their review date with no Learn decision, oldest
 * first. Released is not done. It advises: nothing is moved or closed by it.
 */
function ReleasedNotDecided({ learn, level }: { learn: BoardLearn; level: Level }) {
  const { notReached, passed, noDate } = learn.counts;
  const total = notReached + passed + noDate;
  if (total === 0) return null;
  return (
    <section>
      <Heading level={level}>Released and not decided</Heading>
      <ul className="plain-list">
        {learn.passed.map((slice) => (
          <li key={slice.key}>
            <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
            <LinkedText text={slice.title} />: the review date, {slice.reviewOn},{' '}
            {slice.days === 0 ? 'is today' : `passed ${slice.days} day${slice.days === 1 ? '' : 's'} ago`}.
          </li>
        ))}
      </ul>
      <p className="muted">
        {learn.more > 0 && `And ${learn.more} more. `}
        {`${total} ${total === 1 ? 'slice is' : 'slices are'} released with no Learn decision: ${passed} at or past the review date, ${notReached} not yet at it, ${noDate} with no review date. `}
        {learn.notRead > 0 &&
          `${learn.notRead} more released ${learn.notRead === 1 ? 'slice was' : 'slices were'} not looked at. `}
        Released is not done: look, and decide to continue, change or stop. This advises: nothing is moved or
        closed by it.
      </p>
    </section>
  );
}

/**
 * Teams with more slices in build than their number: the book's "a team has one or two active
 * slices". It advises; the gate asks at the move, and nothing is prevented.
 */
function ActiveSlicesOver({
  active,
  level,
}: {
  active: NonNullable<BoardResponse['activeSlices']>;
  level: Level;
}) {
  if (active.teams.length === 0) return null;
  return (
    <section>
      <Heading level={level}>Active slices</Heading>
      <ul className="plain-list">
        {active.teams.map((one) => (
          <li key={one.team ?? ''}>
            {activeSlicesWords(one, active.limit, true)}{' '}
            {one.keys.map((key) => (
              <span key={key}>
                <Link to={`/slices/${encodeURIComponent(key)}`}>{key}</Link>{' '}
              </span>
            ))}
            {one.count > one.keys.length && `and ${one.count - one.keys.length} more.`}
          </li>
        ))}
      </ul>
      <p className="muted">
        This advises. A move into In build that would make one more asks for a comment, and nothing is
        prevented.
      </p>
    </section>
  );
}

/**
 * The slices named by number (the book names a slice for what the user can do), or, with a template
 * of the team's own, not named in it: how many, the first few by key and title, and the rest
 * counted. It advises only.
 */
function NamedOff({ names, level }: { names: NonNullable<BoardResponse['names']>; level: Level }) {
  return (
    <section>
      <Heading level={level}>{names.by === 'number' ? 'Named by number' : 'Not named in the form'}</Heading>
      <p>{sliceNamesWords(names)}</p>
      <ul className="plain-list">
        {names.slices.map((one) => (
          <li key={one.key}>
            <Link to={`/slices/${encodeURIComponent(one.key)}`}>{one.key}</Link> {one.title}
          </li>
        ))}
      </ul>
      <p className="muted">
        {names.more > 0 && `and ${names.more} more. `}
        This advises: nothing is renamed, blocked or moved by it.
      </p>
    </section>
  );
}

/**
 * Linked documents (a design, a solution design, a journey, a decision record) that nobody has
 * recorded as checked against the code or the system, or not lately. Rangefinder reads no link:
 * what is listed is what people recorded, or did not. Words and links only.
 */
function LinksNotChecked({ links, level }: { links: BoardLinkChecks; level: Level }) {
  const problems = links.reach?.problems ?? [];
  if (
    links.lines.length === 0 &&
    links.fresh.length === 0 &&
    links.notLookedAt === 0 &&
    problems.length === 0
  ) {
    return null;
  }
  const where = (line: BoardLinkChecks['lines'][number]) => (
    <>
      <Link to={`/${line.on === 'feature' ? 'features' : 'slices'}/${encodeURIComponent(line.key)}`}>
        {line.key}
      </Link>
      {line.on === 'feature' ? ' (a feature)' : ''}: the {line.what}, {line.name},{' '}
      {linkedSaid(line.linkedDaysAgo)},
    </>
  );
  return (
    <section>
      <Heading level={level}>Linked documents not checked lately</Heading>
      {problems.length > 0 && links.reach && (
        <>
          <ul className="plain-list" aria-label="Links that do not answer">
            {problems.map((line) => (
              <li key={`${line.key}:${line.what}:${line.name}`}>
                <Link
                  to={`/${line.on === 'feature' ? 'features' : 'slices'}/${encodeURIComponent(line.key)}`}
                >
                  {line.key}
                </Link>
                {line.on === 'feature' ? ' (a feature)' : ''}: the {line.what}, {line.name}. {line.words}
              </li>
            ))}
          </ul>
          <p className="muted">
            {links.reach.more > 0 && `And ${links.reach.more} more. `}
            Rangefinder read {links.reach.read} {links.reach.read === 1 ? 'link' : 'links'}
            {links.reach.notRead > 0 ? ` and left ${links.reach.notRead} unread` : ''}, only on hosts the
            config lists, with no sign-in. A page that refuses may still be fine for you. This advises:
            nothing is blocked by it.
          </p>
        </>
      )}
      {links.lines.length > 0 && (
        <ul className="plain-list" aria-label="Links overdue for a check">
          {links.lines.map((line) => (
            <li key={`${line.key}:${line.what}:${line.name}`}>
              {where(line)}{' '}
              {line.checkedOn === null
                ? 'was never checked against the code or the system.'
                : `was last checked on ${line.checkedOn}.`}
            </li>
          ))}
        </ul>
      )}
      <p className="muted">
        {links.more > 0 && `And ${links.more} more. `}
        {links.notLookedAt > 0 &&
          `The links of ${links.notLookedAt} ${links.notLookedAt === 1 ? 'slice or feature' : 'slices or features'} were not looked at. `}
        A link is overdue when it was last checked more than {links.days} days ago, or was linked more than{' '}
        {links.days} days ago and never checked. A person records a check on the slice’s page. This advises:
        nothing is blocked by it.
      </p>
      {links.fresh.length > 0 && (
        <>
          {/* A link added lately is not one neglected: listed apart, under a smaller heading, in muted words. */}
          {level === 2 ? <h3>New links not yet checked</h3> : <h4>New links not yet checked</h4>}
          <ul className="plain-list muted" aria-label="New links not yet checked">
            {links.fresh.map((line) => (
              <li key={`${line.key}:${line.what}:${line.name}`}>{where(line)} never checked.</li>
            ))}
          </ul>
          {links.freshMore > 0 && (
            <p className="muted">
              And {links.freshMore} more new {links.freshMore === 1 ? 'link' : 'links'}.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Board({
  summary,
  problems,
  specify,
  gates,
  shaped,
  links,
  learn,
  incidents,
  names,
  improvement,
  symptoms,
  activeSlices,
  level,
}: BoardResponse & { level: Level }) {
  const nothingNewId = useId();
  // A board is read from the right: what is nearest to done comes first.
  const columns = [...summary.columns].reverse();
  const unit = summary.countBy === 'task' ? 'tasks' : 'slices';
  return (
    <>
      <p className="headline">{summary.headline}</p>
      <Problems problems={problems} headingLevel={level} />

      {summary.startNothingNew && (
        <section className="notice notice-warning" aria-labelledby={nothingNewId}>
          <Heading level={level} id={nothingNewId}>
            Start nothing new
          </Heading>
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
          <Heading level={level}>Blocked</Heading>
          <p className="muted">
            A blocked slice keeps its slot. It is freed only by a decision: someone unblocks it or drops it.
            Rangefinder moves nothing.
          </p>
          <ul className="plain-list">
            {summary.blocked.map((slice) => (
              <li key={slice.key}>
                <WorkKey work={slice} /> <LinkedText text={slice.title} />{' '}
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
          {summary.blockedMore > 0 && (
            <p className="muted">
              And {summary.blockedMore} more blocked{' '}
              {summary.blocked.some((work) => work.defect) ? 'slices or defects' : 'slices'}.
            </p>
          )}
        </section>
      )}

      {shaped && <ShapedAhead shaped={shaped} level={level} />}
      {links && <LinksNotChecked links={links} level={level} />}
      {activeSlices && <ActiveSlicesOver active={activeSlices} level={level} />}
      {improvement && (improvement.waiting.length > 0 || improvement.ageUnknown > 0) && (
        <section>
          <Heading level={level}>Improvement work waiting</Heading>
          {improvement.waiting.map((line) => (
            <p key={line.key}>
              <strong>{line.key}</strong> {improvementWords(line, improvement)}
            </p>
          ))}
          {improvement.ageUnknown > 0 && (
            <p>
              {improvement.ageUnknown} improvement {improvement.ageUnknown === 1 ? 'slice' : 'slices'} near
              the top could not be dated from the tracker's history.
            </p>
          )}
        </section>
      )}
      {names && names.count > 0 && <NamedOff names={names} level={level} />}
      {specify && <NotReady specify={specify} level={level} />}
      {gates && <PastGates gates={gates} level={level} />}
      {learn && <ReleasedNotDecided learn={learn} level={level} />}
      {incidents && <IncidentsLeftNothing incidents={incidents} level={level} />}

      <section>
        <Heading level={level}>Columns, nearest to done first</Heading>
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
        <p className="muted">
          Counting {unit}
          {summary.columns.some((column) => (column.defects ?? 0) > 0) &&
            ', and each defect once at its stage'}
          .
        </p>
      </section>

      <section>
        <Heading level={level}>Nearly done: finish these first</Heading>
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
        <Heading level={level}>Not updated in {days(summary.staleAfterDays)} or more</Heading>
        {summary.stuck.length === 0 ? (
          <p className="muted">Nothing is stuck.</p>
        ) : (
          <ul className="plain-list">
            {summary.stuck.map((slice) => (
              <li key={slice.key}>
                <WorkKey work={slice} /> <LinkedText text={slice.title} />{' '}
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

      {symptoms && (
        <section>
          <Heading level={level}>Symptoms seen in your data</Heading>
          <ul className="plain-list">
            {symptoms.rows.map((row) => (
              <li key={row.id}>
                <strong>{row.label}</strong>: {row.says}
              </li>
            ))}
          </ul>
          <p className="muted">{symptoms.note}</p>
        </section>
      )}

      {summary.statusDisagrees !== undefined && (
        <section>
          <Heading level={level}>Status disagrees with the evidence</Heading>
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

      {/* Only where there is something to point out: with every flag in step the section is not there. */}
      {summary.flagDisagrees !== undefined && summary.flagDisagrees.length > 0 && (
        <section>
          <Heading level={level}>Status disagrees with the flag</Heading>
          <ul className="plain-list">
            {summary.flagDisagrees.map((slice) => (
              <li key={slice.key}>
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.message}{' '}
                <span className="muted">
                  <LinkedText text={slice.title} />
                </span>
              </li>
            ))}
          </ul>
          <p className="muted">Whichever is behind is for its owner to put right. Nothing is moved.</p>
        </section>
      )}
    </>
  );
}

/**
 * The morning summary itself: asked for when it is shown, and failing on its own. The page at /walk
 * and the panel beside the Team board are both this, so the two can never read differently.
 */
export function WalkSummary({
  level = 2,
  focusAfterRetry,
}: {
  level?: Level;
  /** Where the keyboard goes after Retry, when the summary is not the page: see `LoadError`. */
  focusAfterRetry?: () => HTMLElement | null;
}) {
  const { query } = useTeam();
  const load = useCallback(() => loadBoard(query), [query]);
  const { state, retry } = useLoad(load);
  return (
    <>
      {state.status === 'loading' && <Loading>Loading the board</Loading>}
      {state.status === 'failed' &&
        (state.error.status === 404 ? (
          // The module is off: there is nothing to retry, and nothing has gone wrong.
          <p className="muted">Walk the board is not switched on for this deployment.</p>
        ) : (
          <LoadError error={state.error} onRetry={retry} focusAfterRetry={focusAfterRetry} />
        ))}
      {state.status === 'loaded' && <Board {...state.data} level={level} />}
    </>
  );
}

export function BoardPage() {
  usePageTitle('Walk the board');
  const { query } = useTeam();
  return (
    <>
      <h1>Walk the board</h1>
      <WalkSummary />
      <BoardSend teamQuery={query} />
      <p className="muted">
        <Link to="/audit">Audit: tickets that may not need to be open</Link>
      </p>
    </>
  );
}
