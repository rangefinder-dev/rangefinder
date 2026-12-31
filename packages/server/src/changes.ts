import { type Deps, operateSettings } from '@rangefinder-dev/compose';
import {
  brief,
  type ChangeLine,
  type ChangesResponse,
  type ChangeWindow,
  changesCannotSee,
  changeWindowDays,
  changeWindowStart,
  DEPLOYMENT_STATE_WORDS,
  type Feature,
  MAX_CHANGE_TEXT,
  orderChanges,
  RUNG_WORDS,
  type Slice,
  type Task,
} from '@rangefinder-dev/core';
import {
  type FlagService,
  type FlagServiceChange,
  isRepo,
  MAX_MENTION_KEYS,
  PortUnavailableError,
  readsDeployments,
} from '@rangefinder-dev/ports';
import { readFlagName } from './flag-name.js';
import { FLAG_SERVICE_READS_AT_ONCE, MAX_FLAG_HISTORIES } from './flag-service-view.js';
import { releaseNotesOnce } from './proof.js';

/**
 * "What changed recently": when something goes wrong, the first question. A list, newest first,
 * of what the tracker and source control already say changed in a chosen window: merges to the
 * main line, releases, recorded flag steps, and moves to Released.
 *
 * It reads only, through the ports there already are, and every reading is bounded. It names no
 * person: who merged, who recorded a step and what they wrote in a note are read with each item
 * and left behind here. What it cannot see (deployments, configuration changed outside these
 * systems) it says, every time. A source that is not connected, or does not answer, costs its own
 * kind of line and no other.
 */

/** What the answer says when afresh was asked for sooner than the bound allows. */
export const FRESH_SOONER =
  'You asked to read afresh less than a minute after the last time, so this answer is from what was already held. Try again in a minute.';
/** How often one person may have what the tracker holds dropped: it is held for everyone. */
export const FRESH_EVERY_MS = 60_000;
/**
 * How many times in a minute what the tracker holds may be dropped, by everyone together. The
 * bound that holds whatever the number of people: one person's bound is kept in a map that
 * forgets people past a size, and this one does not depend on it.
 */
export const MAX_FRESH_A_MINUTE = 6;
/** What the answer says when everyone's bound refused it. */
export const FRESH_BUSY = `What is held was read afresh ${MAX_FRESH_A_MINUTE} times in the last minute, which is the most allowed for everyone together, so this answer is from what was already held. Try again in a minute.`;
const MAX_FRESH_PEOPLE = 500;

/** Which bound refused: the person's own minute, or everyone's. */
export type FreshRefused = 'person' | 'everyone';
export const freshRefusedNote = (why: FreshRefused): string =>
  why === 'everyone' ? FRESH_BUSY : FRESH_SOONER;

/**
 * Who asked afresh, and when: at most once in FRESH_EVERY_MS for one person, and at most
 * MAX_FRESH_A_MINUTE times in a minute for everyone together. Dropping what the tracker holds
 * costs everybody their next reading, so it is not to be had for the asking.
 */
export class FreshAsks {
  readonly #last = new Map<string, number>();
  /** When each of the latest allowed askings was, whoever asked: never more than the bound. */
  #allowed: number[] = [];
  /** True when this person may have it now: saying yes counts as their asking. Otherwise which bound refused. */
  allow(person: string, now: number): true | FreshRefused {
    // Everyone's bound first, and it rests on nothing that can be pushed out.
    this.#allowed = this.#allowed.filter((at) => now - at < FRESH_EVERY_MS && at <= now);
    if (this.#allowed.length >= MAX_FRESH_A_MINUTE) return 'everyone';
    const last = this.#last.get(person);
    if (last !== undefined && now - last < FRESH_EVERY_MS) return 'person';
    this.#allowed.push(now);
    this.#last.delete(person);
    this.#last.set(person, now);
    // Bounded: the person who asked longest ago is forgotten first.
    while (this.#last.size > MAX_FRESH_PEOPLE) {
      const oldest = this.#last.keys().next().value;
      if (oldest === undefined) break;
      this.#last.delete(oldest);
    }
    return true;
  }
}

type ChangesDeps = Pick<
  Deps,
  'tracker' | 'config' | 'clock' | 'sourceControl' | 'releases' | 'flags' | 'deployments'
> &
  Pick<Partial<Deps>, 'flagService'>;

/** How many repos are searched for merges. More, and the answer says how many were not. */
const MAX_REPOS = 10;
const REPOS_AT_ONCE = 3;
/** How many slices have their recorded flag steps read: the most lately changed first. */
export const MAX_FLAGS_READ = 40;
const FLAGS_AT_ONCE = FLAG_SERVICE_READS_AT_ONCE;
/** The most changes asked for of one flag. */
const MAX_FLAG_CHANGES = 20;
const MAX_FEATURES_READ = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many slices that moved to Released and are in neither list are asked for by key. */
const MAX_SLICES_ASKED = 20;

const cut = (text: string): string => brief(text, MAX_CHANGE_TEXT) || '(no title)';
const unavailable = (error: unknown): boolean => error instanceof PortUnavailableError;

export async function buildChanges(
  deps: ChangesDeps,
  team: string | null,
  window: ChangeWindow,
  options: {
    /**
     * The person asked for everything again (Refresh): what the tracker holds of earlier readings
     * is dropped first. The tracker cannot forget only what this page reads, so it forgets all it
     * holds, and the caller bounds how often one person may ask (`FreshAsks`).
     */
    fresh?: boolean;
    /** Afresh was asked for and not given: which bound refused it. The answer says so. */
    freshRefused?: FreshRefused | null;
  } = {},
): Promise<ChangesResponse> {
  if (options.fresh === true) deps.tracker.forget?.();
  const now = deps.clock.now();
  const sooner = options.freshRefused ? [freshRefusedNote(options.freshRefused)] : [];
  // The one reading that may be older than this answer: the tracker's history, where it holds one.
  let oldest = now.getTime();
  let heldMinutes: number | null = null;
  const since = changeWindowStart(window, now);
  const notes: string[] = [];
  const lines: ChangeLine[] = [];
  const of = team === null ? {} : { owningTeam: team };
  const inWindow = (at: string): boolean => {
    const ms = Date.parse(at);
    return Number.isFinite(ms) && ms >= since.getTime() && ms <= now.getTime();
  };

  // The slices a change can be about: those in flight, and those released within the window.
  // Read once; everything below is told of a slice from this list.
  let slices: Slice[] = [];
  try {
    const [flight, released] = await Promise.all([
      deps.tracker.listSlices(of),
      deps.tracker.listSlices({ ...of, released: { withinDays: changeWindowDays(window) } }),
    ]);
    slices = [...new Map([...flight.slices, ...released.slices].map((slice) => [slice.key, slice])).values()];
  } catch (error) {
    if (!unavailable(error)) throw error;
    notes.push('The tracker could not be read, so merges, flag steps and moves to Released are not listed.');
  }
  const byKey = new Map(slices.map((slice) => [slice.key, slice]));
  const features = await featureTitles(deps, slices);
  const sliceWords = (slice: Slice): string => {
    const feature = slice.featureKey ? features.get(slice.featureKey) : undefined;
    return cut(`${slice.title} (${slice.key})${feature ? `, part of ${feature}` : ''}`);
  };
  const pageOf = (slice: Slice): string => `/slices/${encodeURIComponent(slice.key)}`;

  // --- moves to Released, by the tracker's own record of changes ---
  if (!notes.some((note) => note.startsWith('The tracker could not be read'))) {
    if (!deps.tracker.stageHistory) {
      notes.push(
        'This tracker keeps no record of when a slice changed stage, so moves to Released are not listed.',
      );
    } else {
      try {
        const history = await deps.tracker.stageHistory(of, { since });
        const readAt = history.readAt === undefined ? Number.NaN : Date.parse(history.readAt);
        if (Number.isFinite(readAt)) oldest = Math.min(oldest, readAt);
        if (history.heldForMs !== undefined && history.heldForMs > 0) {
          heldMinutes = Math.min(600, Math.max(1, Math.ceil(history.heldForMs / 60_000)));
        }
        let asked = 0;
        for (const item of history.items) {
          if (item.kind === 'defect' || item.kind === 'task') continue;
          // The first entry says where it stood when first seen: only what follows is a move.
          for (const move of item.transitions.slice(1)) {
            if (move.stage === 'released' && inWindow(move.at)) {
              // A slice the lists above did not hold (closed since, say) is asked for by its key,
              // a bounded number of times; past that it is said by its key alone.
              let slice = byKey.get(item.key) ?? null;
              if (!slice && asked < MAX_SLICES_ASKED) {
                asked += 1;
                slice = await deps.tracker.getSlice(item.key);
                if (slice) byKey.set(slice.key, slice);
              }
              if (!slice) {
                lines.push({
                  at: new Date(move.at).toISOString(),
                  kind: 'released',
                  what: 'Moved to Released',
                  about: cut(item.key),
                  url: `/slices/${encodeURIComponent(item.key)}`,
                });
                continue;
              }
              lines.push({
                at: new Date(move.at).toISOString(),
                kind: 'released',
                what: 'Moved to Released',
                about: sliceWords(slice),
                url: pageOf(slice),
              });
            }
          }
        }
      } catch (error) {
        if (!unavailable(error)) throw error;
        notes.push("The tracker's history could not be read, so moves to Released are not listed.");
      }
    }
  }

  // --- releases: the tracker's versions marked released on a day inside the window ---
  if (!deps.releases) {
    notes.push('No tracker here names releases, so releases are not listed.');
  } else {
    try {
      const { versions } = await deps.releases.listVersions();
      // A release has a day and no time, and the day is the tracker site's own local day: on a
      // site east of UTC "today" is already tomorrow here, and west of it still yesterday. So the
      // window is widened by a day on each side, and no release is missed in any time zone.
      const firstDay = new Date(since.getTime() - DAY_MS).toISOString().slice(0, 10);
      const lastDay = new Date(now.getTime() + DAY_MS).toISOString().slice(0, 10);
      let listed = 0;
      for (const version of versions) {
        if (!version.released || version.releaseDate === null) continue;
        if (version.releaseDate < firstDay || version.releaseDate > lastDay) continue;
        listed += 1;
        lines.push({
          // Only to place it in the list: the start of its day, held inside the window. What is
          // shown is the day.
          at: new Date(
            Math.min(
              now.getTime(),
              Math.max(Date.parse(`${version.releaseDate}T00:00:00.000Z`), since.getTime()),
            ),
          ).toISOString(),
          dayOnly: true,
          day: version.releaseDate,
          kind: 'release',
          what: cut(`Release ${version.name} marked released in the tracker on ${version.releaseDate}`),
          about: null,
          url: `/releases/${encodeURIComponent(version.id)}`,
        });
      }
      if (listed > 0) {
        notes.push(
          "A release has a day and no time, and the day is the tracker site's own: releases dated from a day before the window to a day after now are listed, so that none is missed in any time zone.",
        );
      }
      if (team !== null) {
        notes.push("Releases are the whole project's: they are listed whichever team is chosen.");
      }
    } catch (error) {
      if (!unavailable(error)) throw error;
      notes.push('The releases could not be read, so releases are not listed.');
    }
  }

  // --- deployments, read from the service the config names (GitHub, GitLab), where there is one ---
  const deployed = readsDeployments(deps.deployments) ? deps.deployments : null;
  let deploymentsRead = false;
  if (deployed) {
    try {
      const read = await deployed.listFacts({ since });
      deploymentsRead = true;
      let elsewhere = 0;
      for (const fact of read.facts) {
        if (!fact.production) {
          elsewhere += 1;
          continue;
        }
        if (!inWindow(fact.at)) continue;
        lines.push({
          at: new Date(fact.at).toISOString(),
          kind: 'deployment',
          // Said as read: the source is named on the line, and no person is.
          what: cut(
            `Deployment to ${fact.environment} ${DEPLOYMENT_STATE_WORDS[fact.state]}, read from ${deployed.source}: ${fact.repo} ${fact.ref}${fact.sha ? ` (${fact.sha})` : ''}`,
          ),
          about: null,
          url: fact.url,
        });
      }
      notes.push(...read.notes.slice(0, 5).map((note) => cut(note)));
      notes.push(
        `Deployments are read from ${deployed.source}. A deployment and a release marked in the tracker may be the same event: both are listed, and neither replaces the other.`,
      );
      if (elsewhere > 0) {
        notes.push(
          `${elsewhere} deployment${elsewhere === 1 ? '' : 's'} to an environment not named as production ${elsewhere === 1 ? 'is' : 'are'} not listed.`,
        );
      }
      if (team !== null) {
        notes.push("Deployments are the whole project's: they are listed whichever team is chosen.");
      }
    } catch (error) {
      if (!unavailable(error)) throw error;
      notes.push(`${deployed.source} could not be read, so deployments are not listed.`);
    }
  }

  // --- recorded flag steps: read from the slices, the most lately changed first ---
  if (deps.config.modules.release === true && deps.flags) {
    const flags = deps.flags;
    // A flag may be stepped at any stage (work goes to production dark while it is built).
    const candidates = [...slices].sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? 1 : -1));
    const looked = candidates.slice(0, MAX_FLAGS_READ);
    if (candidates.length > looked.length) {
      notes.push(
        `Flag steps were read for the ${looked.length} slices changed most lately: ${candidates.length - looked.length} were not read, so a step on one of those is not shown.`,
      );
    }
    let read = 0;
    try {
      for (let i = 0; i < looked.length; i += FLAGS_AT_ONCE) {
        const batch = looked.slice(i, i + FLAGS_AT_ONCE);
        // Each ticket's notes are read once: the flag's steps, and its name where a step is shown.
        const reader = releaseNotesOnce(deps);
        const readings = await Promise.all(batch.map((slice) => flags.read(slice.key, reader)));
        const names = await Promise.all(
          batch.map((slice, at) =>
            (readings[at]?.steps ?? []).some((step) => inWindow(step.at))
              ? readFlagName(reader, slice).then(
                  (named) => named.said.name,
                  () => null,
                )
              : null,
          ),
        );
        readings.forEach((reading, at) => {
          const slice = batch[at] as Slice;
          const name = names[at] ?? null;
          for (const step of reading.steps) {
            if (!inWindow(step.at)) continue;
            lines.push({
              at: new Date(step.at).toISOString(),
              kind: 'flag-step',
              // The rung and nothing else: who recorded it and their note stay on the slice's page.
              what: `Flag ${name === null ? '' : `${brief(name, 120)} `}recorded as ${RUNG_WORDS[step.rung]}`,
              about: sliceWords(slice),
              url: pageOf(slice),
            });
          }
        });
        read += batch.length;
      }
    } catch (error) {
      if (!unavailable(error)) throw error;
      notes.push(
        `The flag steps of ${looked.length - read} of ${looked.length} slices could not be read, so some may be missing.`,
      );
    }
  } else {
    notes.push('Flag steps are recorded with the release module, which is off here: none are listed.');
  }

  // --- flag changes read from the flag service: the history of each flag a slice here names ---
  if (deps.config.modules.release === true && deps.flagService) {
    lines.push(
      ...(await flagChanges(deps, deps.flagService, slices, { since, inWindow, sliceWords, pageOf, notes })),
    );
  }

  // --- merges to the main line: the merged pull requests that name a slice or one of its tasks ---
  if (!deps.sourceControl) {
    notes.push('Source control is not connected here, so merges are not listed.');
  } else if (slices.length > 0) {
    lines.push(...(await merges(deps, deps.sourceControl, slices, { inWindow, sliceWords, notes })));
  }

  const ordered = orderChanges(lines, { since, until: now });
  return {
    team,
    window,
    since: since.toISOString(),
    generatedAt: now.toISOString(),
    oldestReadingAt: new Date(oldest).toISOString(),
    historyHeldMinutes: heldMinutes,
    lines: ordered.lines,
    notShown: ordered.notShown,
    cannotSee: changesCannotSee(
      deployed && deploymentsRead ? deployed.source : null,
      deps.flagService?.name ?? null,
    ),
    notes: [...sooner, ...notes].slice(0, 20),
  };
}

const CHANGE_WORDS: Record<FlagServiceChange['kind'], string> = {
  created: 'was created',
  switched: 'was switched on or off',
  targeting: 'had its targeting changed',
  archived: 'was archived',
  removed: 'was removed',
  other: 'was changed',
};

/**
 * What the flag service's history says changed, for the flags the slices here name: a time, a
 * kind and an environment, and never who. Read only. A service that cannot be asked costs these
 * lines and says so; the recorded steps above are untouched.
 */
async function flagChanges(
  deps: ChangesDeps,
  service: FlagService,
  slices: readonly Slice[],
  how: {
    since: Date;
    inWindow: (at: string) => boolean;
    sliceWords: (slice: Slice) => string;
    pageOf: (slice: Slice) => string;
    notes: string[];
  },
): Promise<ChangeLine[]> {
  const { since, inWindow, sliceWords, pageOf, notes } = how;
  const out: ChangeLine[] = [];
  const candidates = [...slices].sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? 1 : -1));
  const looked = candidates.slice(0, MAX_FLAGS_READ);
  let asked = 0;
  let failed = 0;
  let unnamed = 0;
  let capped = 0;
  for (let i = 0; i < looked.length; i += FLAGS_AT_ONCE) {
    const batch = looked.slice(i, i + FLAGS_AT_ONCE);
    const reader = releaseNotesOnce(deps);
    const names = await Promise.all(
      batch.map((slice) =>
        readFlagName(reader, slice).then(
          (named) => named.said.name,
          () => null,
        ),
      ),
    );
    const named = batch.flatMap((slice, at) => {
      const name = names[at] ?? null;
      if (name === null) unnamed += 1;
      return name === null ? [] : [{ slice, name }];
    });
    const room = named.slice(0, Math.max(0, MAX_FLAG_HISTORIES - asked));
    capped += named.length - room.length;
    asked += room.length;
    const histories = await Promise.all(
      room.map(async ({ slice, name }) => {
        try {
          return { slice, name, changes: await service.history(name, since, MAX_FLAG_CHANGES) };
        } catch (error) {
          if (!unavailable(error)) throw error;
          failed += 1;
          return { slice, name, changes: [] };
        }
      }),
    );
    for (const { slice, name, changes } of histories) {
      for (const change of changes) {
        if (!inWindow(change.at)) continue;
        const words =
          change.kind === 'switched' && change.direction !== null
            ? `was switched ${change.direction}`
            : CHANGE_WORDS[change.kind];
        out.push({
          at: new Date(change.at).toISOString(),
          kind: 'flag-change',
          what: brief(
            `Flag ${brief(name, 120)} ${words}${change.environment ? ` in ${brief(change.environment, 60)}` : ''} (read from ${service.name})`,
            MAX_CHANGE_TEXT,
          ),
          about: sliceWords(slice),
          url: pageOf(slice),
        });
      }
    }
  }
  if (candidates.length > looked.length) {
    notes.push(
      `Flag changes in ${service.name} were asked for among the ${looked.length} slices changed most lately: ${candidates.length - looked.length} were not asked about.`,
    );
  }
  if (capped > 0) {
    notes.push(
      `${service.name} was asked about ${asked} flags at most: ${capped} more were not asked about.`,
    );
  }
  if (failed > 0) {
    notes.push(
      `${service.name} could not be asked about ${failed} of ${asked} flags, so some flag changes may be missing. The recorded steps are unaffected.`,
    );
  }
  if (unnamed > 0 && asked === 0) {
    notes.push(`${service.name} is connected, but no slice here names its flag, so none was asked about.`);
  }
  return out;
}

/** The titles of the features the slices belong to, by key. One listing where the tracker has one. */
async function featureTitles(deps: ChangesDeps, slices: readonly Slice[]): Promise<Map<string, string>> {
  const wanted = [...new Set(slices.flatMap((slice) => (slice.featureKey ? [slice.featureKey] : [])))];
  const titles = new Map<string, string>();
  if (wanted.length === 0) return titles;
  try {
    // One listing names the features not finished; one that is finished is asked for by its key.
    if (deps.tracker.listFeatures) {
      for (const { feature } of (await deps.tracker.listFeatures()).features) {
        titles.set(feature.key, feature.title);
      }
    }
    const missing = wanted.filter((key) => !titles.has(key)).slice(0, MAX_FEATURES_READ);
    const found: Array<Feature | null> = await Promise.all(
      missing.map((key) => deps.tracker.getFeature(key)),
    );
    for (const feature of found) if (feature) titles.set(feature.key, feature.title);
  } catch (error) {
    // A slice is then said without its feature: nothing else is lost.
    if (!unavailable(error)) throw error;
  }
  return titles;
}

async function merges(
  deps: ChangesDeps,
  sourceControl: NonNullable<ChangesDeps['sourceControl']>,
  slices: readonly Slice[],
  with_: { inWindow(at: string): boolean; sliceWords(slice: Slice): string; notes: string[] },
): Promise<ChangeLine[]> {
  const { notes } = with_;
  const mainLine = new Set(operateSettings(deps.config).mainLine);
  const byKey = new Map(slices.map((slice) => [slice.key, slice]));
  let tasks: Task[] = [];
  try {
    tasks = (await deps.tracker.listTasksFor(slices.map((slice) => slice.key))).tasks;
  } catch (error) {
    if (!unavailable(error)) throw error;
    notes.push('The tasks could not be read, so merges are not listed.');
    return [];
  }
  const taskByKey = new Map(tasks.map((task) => [task.key, task]));
  // The configured repos: those the tasks of these slices name.
  const repos = [
    ...new Set(tasks.flatMap((task) => (task.repo && isRepo(task.repo) ? [task.repo] : []))),
  ].sort();
  if (repos.length > MAX_REPOS) {
    notes.push(
      `The tasks name ${repos.length} repos; merges were looked for in ${MAX_REPOS} of them, so ${repos.length - MAX_REPOS} were not searched.`,
    );
    repos.length = MAX_REPOS;
  }
  // What a merge may name: the tasks in that repo and their slices.
  const keysIn = (repo: string): string[] => {
    const own = tasks.filter((task) => task.repo === repo);
    const keys = [...new Set([...own.map((task) => task.key), ...own.map((task) => task.sliceKey)])];
    if (keys.length > MAX_MENTION_KEYS) {
      notes.push(
        `${repo} has ${keys.length} tickets to look for; ${MAX_MENTION_KEYS} were looked for, so a merge naming one of the other ${keys.length - MAX_MENTION_KEYS} is not shown.`,
      );
    }
    return keys.slice(0, MAX_MENTION_KEYS);
  };
  const lines: ChangeLine[] = [];
  /** Merges source control gave no merge time for. */
  let unknown = 0;
  try {
    for (let i = 0; i < repos.length; i += REPOS_AT_ONCE) {
      const batch = repos.slice(i, i + REPOS_AT_ONCE);
      const found = await Promise.all(
        batch.map((repo) => sourceControl.findPullRequests(repo, { mentions: keysIn(repo) })),
      );
      found.forEach((list, at) => {
        const repo = batch[at] as string;
        if (list === null) {
          notes.push(`${repo} is not a repo Rangefinder is set up to read, so its merges are not listed.`);
          return;
        }
        if (list.truncated) {
          notes.push(
            `${repo} has more pull requests than were looked through, so an older merge may be missing.`,
          );
        }
        for (const { pullRequest, mentions } of list.matches) {
          if (pullRequest.state !== 'merged' || !mainLine.has(pullRequest.baseRef)) continue;
          // Placed by when it was merged. Where source control gave no time for that, by when
          // the pull request last changed, and the line itself says so: never silently.
          const at = pullRequest.mergedAt ?? pullRequest.updatedAt;
          if (!with_.inWindow(at)) continue;
          const when = new Date(at).toISOString();
          if (pullRequest.mergedAt === undefined) unknown += 1;
          const named = mentions[0];
          const task = named ? taskByKey.get(named) : undefined;
          const slice = named ? byKey.get(task?.sliceKey ?? named) : undefined;
          lines.push({
            at: when,
            kind: 'merge',
            what: cut(
              `Merged to ${pullRequest.baseRef} in ${pullRequest.repo}${
                pullRequest.mergedAt === undefined
                  ? ` at a time not known; last changed ${when.slice(0, 10)} ${when.slice(11, 16)} UTC`
                  : ''
              }: pull request #${pullRequest.number}, "${brief(pullRequest.title, 120)}"`,
            ),
            about: slice
              ? cut(task ? `${task.key}, a task of ${with_.sliceWords(slice)}` : with_.sliceWords(slice))
              : null,
            url: pullRequest.url.startsWith('https://') ? pullRequest.url.slice(0, 2000) : null,
          });
        }
      });
    }
    if (unknown > 0) {
      notes.push(
        `${unknown} merge${unknown === 1 ? ' is' : 's are'} listed at the time ${unknown === 1 ? 'its' : 'their'} pull request last changed, and ${unknown === 1 ? 'says' : 'say'} so: source control gave no time for the merge itself.`,
      );
    }
  } catch (error) {
    if (!unavailable(error)) throw error;
    notes.push('Source control could not be reached, so merges are not listed.');
    return [];
  }
  return lines;
}
