import { type Deps, operateSettings } from '@rangefinder-dev/compose';
import { type BoardTopRow, brief, MAX_TOP_ROW_INCIDENTS, MAX_TOP_ROW_REPOS } from '@rangefinder-dev/core';
import { isRepo, MAX_MAIN_LINE_COMMITS, PortUnavailableError } from '@rangefinder-dev/ports';

/**
 * The Team board's top row, above the lanes: the open production incidents, and the state of the
 * main line's latest build. Read beside the board, so a failure costs only this row: one reading
 * of incidents (where the tracker recognises them), and for each repo (at most
 * MAX_TOP_ROW_REPOS) the code host's reading of the first main-line branch that is there.
 * Advice only: nothing is prevented. It names no person.
 */

type TopRowDeps = Pick<Deps, 'tracker' | 'config' | 'clock' | 'sourceControl'>;
type Build = BoardTopRow['build'];
type RepoBuild = Build['repos'][number];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "21 Nov 2026 10:00 UTC": a time everyone reads the same. */
const utc = (at: string): string => {
  const when = new Date(at);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${when.getUTCDate()} ${MONTHS[when.getUTCMonth()]} ${when.getUTCFullYear()} ${two(when.getUTCHours())}:${two(when.getUTCMinutes())} UTC`;
};
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

async function incidentsOf(deps: TopRowDeps, team: string | null): Promise<BoardTopRow['incidents']> {
  const none = { recognised: true, count: 0, listed: [], notListed: 0 };
  if (!deps.tracker.listIncidents) {
    return {
      ...none,
      recognised: false,
      notes: ['Incidents are not recognised here: tracker.incidents is not set.'],
    };
  }
  try {
    const read = await deps.tracker.listIncidents(team === null ? {} : { owningTeam: team });
    const open = read.incidents.filter((one) => one.open);
    const listed = open.slice(0, MAX_TOP_ROW_INCIDENTS).map((one) => ({
      key: one.key,
      title: brief(one.title, 300) || '(no title)',
      url: one.url,
      stage: one.stage,
      noTeam: one.owningTeam === null,
    }));
    return {
      recognised: true,
      count: open.length,
      listed,
      notListed: open.length - listed.length,
      notes: read.problems.map((problem) => brief(problem.message, 400)).slice(0, 5),
    };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return { ...none, notes: ['The incidents could not be read, so none are shown.'] };
  }
}

async function buildOf(deps: TopRowDeps, logError: (error: unknown) => void): Promise<Build> {
  const sourceControl = deps.sourceControl;
  const notKnown = (why: string): Build => ({
    state: 'not-known',
    words: `The state of the build is not known: ${why}`,
    repos: [],
  });
  if (!sourceControl) return notKnown('source control is not connected.');
  if (!sourceControl.mainLineBuild || !sourceControl.listRepos) {
    return notKnown('this source control cannot say how a build went.');
  }
  const every = sourceControl.listRepos().filter(isRepo).sort();
  if (every.length === 0) return notKnown('no repository is configured.');
  const names = every.slice(0, MAX_TOP_ROW_REPOS);
  const branches = operateSettings(deps.config).mainLine;
  const repos: RepoBuild[] = [];
  for (const repo of names) {
    let found: RepoBuild = { repo, branch: null, state: 'not-known', mergedWhileRed: [] };
    try {
      for (const branch of branches) {
        const build = await sourceControl.mainLineBuild(repo, branch);
        if (build === null) continue;
        found = {
          repo,
          branch: brief(branch, 200),
          state: build.state === 'unknown' ? 'not-known' : build.state,
          ...(build.state === 'red' && build.redSince !== null
            ? { redSince: build.redSince, redSinceAtLeast: build.redSinceAtLeast }
            : {}),
          // A title and a time: who merged is read by nobody here.
          mergedWhileRed: build.mergedWhileRed
            .slice(0, MAX_MAIN_LINE_COMMITS)
            .map((one) => ({ title: brief(one.title, 200) || '(no title)', at: one.at })),
        };
        break;
      }
    } catch (error) {
      // A code host that does not answer: not known for this repo, and never green.
      logError(error);
    }
    repos.push(found);
  }
  const red = repos.filter((one) => one.state === 'red');
  const unknown = repos.filter((one) => one.state === 'not-known');
  const green = repos.length - red.length - unknown.length;
  const more =
    every.length > names.length
      ? ` ${count(every.length - names.length, 'more repo')} ${every.length - names.length === 1 ? 'was' : 'were'} not looked at.`
      : '';
  if (red.length > 0) {
    const said = red
      .map(
        (one) =>
          `${one.repo}, since ${one.redSinceAtLeast ? 'at least ' : ''}${one.redSince ? utc(one.redSince) : 'a time that is not known'}${
            one.redSinceAtLeast ? ` (no green build among the ${MAX_MAIN_LINE_COMMITS} newest commits)` : ''
          }`,
      )
      .join('; ');
    const merged = red.reduce((sum, one) => sum + one.mergedWhileRed.length, 0);
    const mergedSaid =
      merged === 0
        ? ' Nothing was merged while it was red.'
        : ` ${count(merged, 'merge')} ${merged === 1 ? 'was' : 'were'} made while it was red. This is advice: nothing is prevented.`;
    const others = unknown.length > 0 ? ` It is not known in ${count(unknown.length, 'other repo')}.` : '';
    return {
      state: 'red',
      words: brief(`The build of the main line is red in ${said}.${mergedSaid}${others}${more}`, 900),
      repos,
    };
  }
  if (unknown.length > 0) {
    const where = `${unknown.length} of ${count(repos.length, 'repo')} (${unknown.map((one) => one.repo).join(', ')})`;
    return {
      state: 'not-known',
      words: brief(
        `The state of the build is not known in ${where}${green > 0 ? `; it is green in the other ${green}` : ''}.${more}`,
        900,
      ),
      repos,
    };
  }
  return {
    state: 'green',
    words: `The build of the main line is green in ${count(repos.length, 'repo')}.${more}`,
    repos,
  };
}

export async function buildBoardTopRow(
  deps: TopRowDeps,
  team: string | null,
  options: { logError?: (error: unknown) => void } = {},
): Promise<BoardTopRow> {
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const [incidents, build] = await Promise.all([incidentsOf(deps, team), buildOf(deps, logError)]);
  return { asOf: deps.clock.now().toISOString(), incidents, build };
}
