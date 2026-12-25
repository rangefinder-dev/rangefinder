import { type Deps, operateSettings } from '@rangefinder-dev/compose';
import { type BoardTopRow, brief, MAX_TOP_ROW_INCIDENTS, MAX_TOP_ROW_REPOS } from '@rangefinder-dev/core';
import { isRepo, MAX_MAIN_LINE_COMMITS, PortUnavailableError, tenantConsole } from '@rangefinder-dev/ports';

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

/** How long a repo's build state is held on the server before the code host is asked again. */
export const BUILD_HELD_MS = 120_000;
/** How long, in all, one Team board view waits for the code host. Past it the board draws without. */
export const BUILD_BUDGET_MS = 2_000;
/** How many repos are asked at once. */
const REPOS_AT_ONCE = 3;

/**
 * The build state of each repo, held on the server for BUILD_HELD_MS so that a view of the Team
 * board does not ask the code host again, and read in the background so that the board never
 * waits on the code host past one overall budget. A repo being read is read once, however many
 * views ask meanwhile. `forget` drops what is held (Refresh, under the bound on reading afresh).
 */
export class BuildStates {
  readonly #held = new Map<string, { at: number; build: RepoBuild }>();
  #reading: Promise<void> | null = null;
  #generation = 0;

  forget(): void {
    this.#held.clear();
    // A reading begun before this is not kept when it lands.
    this.#generation += 1;
  }

  /** What is held and still fresh for these repos; those with nothing fresh are begun, and waited on within the budget. */
  async read(
    names: readonly string[],
    now: () => number,
    readOne: (repo: string) => Promise<RepoBuild>,
    budgetMs: number,
  ): Promise<Map<string, { at: number; build: RepoBuild }>> {
    const fresh = (repo: string): boolean => {
      const held = this.#held.get(repo);
      return held !== undefined && now() - held.at < BUILD_HELD_MS;
    };
    const wanted = names.filter((repo) => !fresh(repo));
    if (wanted.length > 0 && this.#reading === null) {
      const generation = this.#generation;
      const run = async (): Promise<void> => {
        for (let i = 0; i < wanted.length; i += REPOS_AT_ONCE) {
          await Promise.all(
            wanted.slice(i, i + REPOS_AT_ONCE).map(async (repo) => {
              const build = await readOne(repo);
              if (generation === this.#generation) this.#held.set(repo, { at: now(), build });
            }),
          );
        }
      };
      this.#reading = run()
        .catch(() => undefined)
        .finally(() => {
          this.#reading = null;
        });
    }
    if (wanted.length > 0 && this.#reading !== null) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs);
        timer.unref?.();
      });
      await Promise.race([this.#reading, late]).finally(() => clearTimeout(timer));
    }
    const found = new Map<string, { at: number; build: RepoBuild }>();
    for (const repo of names) {
      const held = this.#held.get(repo);
      if (held && fresh(repo)) found.set(repo, held);
    }
    return found;
  }
}

/** A few plain words on why the code host gave nothing. Never its own text, and never a secret. */
const whyFailed = (error: unknown): string =>
  error instanceof PortUnavailableError
    ? 'the code host could not be reached, or refused the request'
    : 'reading it from the code host failed';

async function buildOf(
  deps: TopRowDeps,
  logError: (error: unknown) => void,
  states: BuildStates,
  budgetMs: number,
): Promise<Build> {
  const sourceControl = deps.sourceControl;
  const notKnown = (why: string): Build => ({
    state: 'not-known',
    words: `The state of the build is not known: ${why}`,
    repos: [],
    asOf: null,
  });
  if (!sourceControl) return notKnown('source control is not connected.');
  if (!sourceControl.mainLineBuild || !sourceControl.listRepos) {
    return notKnown('this source control cannot say how a build went.');
  }
  const every = sourceControl.listRepos().filter(isRepo).sort();
  if (every.length === 0) return notKnown('no repository is configured.');
  const names = every.slice(0, MAX_TOP_ROW_REPOS);
  const branches = operateSettings(deps.config).mainLine;
  const readOne = async (repo: string): Promise<RepoBuild> => {
    try {
      for (const branch of branches) {
        const build = await sourceControl.mainLineBuild?.(repo, branch);
        if (build === null || build === undefined) continue;
        return {
          repo,
          branch: brief(branch, 200),
          state: build.state === 'unknown' ? 'not-known' : build.state,
          ...(build.state === 'red' && build.redSince !== null
            ? { redSince: build.redSince, redSinceAtLeast: build.redSinceAtLeast }
            : {}),
          // A title and a time: who made the commit is read by nobody here.
          mergedWhileRed: build.mergedWhileRed
            .slice(0, MAX_MAIN_LINE_COMMITS)
            .map((one) => ({ title: brief(one.title, 200) || '(no title)', at: one.at })),
        };
      }
      return {
        repo,
        branch: null,
        state: 'not-known',
        mergedWhileRed: [],
        why: 'no main-line branch was found',
      };
    } catch (error) {
      // A code host that does not answer: not known for this repo, and never green.
      logError(error);
      return { repo, branch: null, state: 'not-known', mergedWhileRed: [], why: whyFailed(error) };
    }
  };
  const now = (): number => deps.clock.now().getTime();
  const held = await states.read(names, now, readOne, budgetMs);
  const repos: RepoBuild[] = names.map(
    (repo) =>
      held.get(repo)?.build ?? { repo, branch: null, state: 'not-known', mergedWhileRed: [], pending: true },
  );
  // The oldest reading the row rests on: what "as of" says.
  const ats = [...held.values()].map((one) => one.at);
  const asOf = ats.length > 0 ? new Date(Math.min(...ats)).toISOString() : null;
  const red = repos.filter((one) => one.state === 'red');
  const pending = repos.filter((one) => one.pending === true);
  const unknown = repos.filter((one) => one.state === 'not-known' && one.pending !== true);
  const green = repos.length - red.length - unknown.length - pending.length;
  const more =
    every.length > names.length
      ? ` ${count(every.length - names.length, 'more repo')} ${every.length - names.length === 1 ? 'was' : 'were'} not looked at.`
      : '';
  const yet =
    pending.length > 0
      ? ` It is not known yet in ${count(pending.length, 'repo')} (${pending.map((one) => one.repo).join(', ')}): the code host has not answered in time. It is still being read.`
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
    const after = red.reduce((sum, one) => sum + one.mergedWhileRed.length, 0);
    // Commits, as the code host lists them: a merge may be one commit or several.
    const afterSaid =
      after === 0
        ? ' No commit reached it while it was red.'
        : ` ${count(after, 'commit')} reached it while it was red. This is advice: nothing is prevented.`;
    const others = unknown.length > 0 ? ` It is not known in ${count(unknown.length, 'other repo')}.` : '';
    return {
      state: 'red',
      words: brief(
        `The build of the main line is red in ${said}.${afterSaid} ${REQUIRED_NOT_KNOWN}${others}${yet}${more}`,
        900,
      ),
      repos,
      asOf,
    };
  }
  if (pending.length > 0 && unknown.length === 0 && green === 0) {
    return {
      state: 'not-known',
      words: brief(
        `The state of the build is not known yet in ${pending.length} of ${count(repos.length, 'repo')} (${pending.map((one) => one.repo).join(', ')}): the code host has not answered in time. It is still being read.${more}`,
        900,
      ),
      repos,
      asOf,
    };
  }
  if (unknown.length > 0 || pending.length > 0) {
    const where =
      unknown.length > 0
        ? `The state of the build is not known in ${unknown.length} of ${count(repos.length, 'repo')} (${unknown
            .map((one) => `${one.repo}${one.why ? `: ${one.why}` : ''}`)
            .join('; ')})${green > 0 ? `; it is green in the other ${green}` : ''}.`
        : `The build of the main line is green in ${count(green, 'repo')}.`;
    return { state: 'not-known', words: brief(`${where}${yet}${more}`, 900), repos, asOf };
  }
  return {
    state: 'green',
    words: `The build of the main line is green in ${count(repos.length, 'repo')}.${more}`,
    repos,
    asOf,
  };
}

/** Said whenever a build is called red: which checks are required is not something the reading says. */
export const REQUIRED_NOT_KNOWN =
  'Any failing check counts: Rangefinder cannot tell which checks are required.';

export async function buildBoardTopRow(
  deps: TopRowDeps,
  team: string | null,
  options: {
    logError?: (error: unknown) => void;
    /** The build states held between views. Left out, nothing is held: every call reads. */
    builds?: BuildStates;
    budgetMs?: number;
  } = {},
): Promise<BoardTopRow> {
  const logError = options.logError ?? ((error: unknown) => tenantConsole.error(error));
  const [incidents, build] = await Promise.all([
    incidentsOf(deps, team),
    buildOf(deps, logError, options.builds ?? new BuildStates(), options.budgetMs ?? BUILD_BUDGET_MS),
  ]);
  return { asOf: deps.clock.now().toISOString(), incidents, build };
}
