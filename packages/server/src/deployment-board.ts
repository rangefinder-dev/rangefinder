import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  type DeploymentBoardResponse,
  type DeploymentCard,
  deploymentCanGo,
  deploymentRiskAdvice,
  isTeamDone,
  placeOnDeploymentBoard,
  type ReadDeployment,
  type ReleaseTicket,
  refNamesVersion,
  type Stage,
  type Task,
} from '@rangefinder-dev/core';
import { PortUnavailableError, readsDeployments } from '@rangefinder-dev/ports';
import { readStoredPlan } from './plan-page.js';
import { ReleaseRequestError } from './proof.js';

/** How far back deployments are read to find those of a fix version. */
export const DEPLOYMENT_READ_DAYS = 30;
const MAX_READ_SHOWN = 50;

/** The slices whose plans are read for the advice: more are not read, and it is said. */
export const MAX_PLANS_FOR_ADVICE = 30;

const DRAWN_FROM =
  'the tickets that carry the deployment in the tracker (its fix version), the tasks and defects as the tracker lists them';

/**
 * The deployment board for one deployment: a fix version's tasks and defects, each in a column by
 * how far it has come and in a row by what it is held up by. Reads: the versions, the version's
 * tickets, the open tasks of the slices they belong to (for what blocks them) and the defects:
 * four reads, however many tickets there are. Nothing is moved, and "can go" is advice.
 */
export async function buildDeploymentBoard(
  deps: Pick<Deps, 'releases' | 'tracker' | 'config' | 'clock' | 'deployments'>,
  options: { versionId?: string | null; deployment?: string | null } = {},
): Promise<DeploymentBoardResponse> {
  const releases = deps.releases;
  if (!releases) throw new ReleaseRequestError('release_not_found', 404);
  const settings = releaseSettings(deps.config);
  const notes: string[] = [];
  const list = await releases.listVersions();
  notes.push(...list.notes);
  const picked =
    options.versionId != null
      ? list.versions.find((version) => version.id === options.versionId)
      : (list.versions.find((version) => !version.released) ?? list.versions[0]);
  if (options.versionId != null && !picked) throw new ReleaseRequestError('release_not_found', 404);
  const tickets = picked ? await releases.listTickets(picked.id) : null;
  if (picked && !tickets) throw new ReleaseRequestError('release_not_found', 404);
  if (tickets?.cut) {
    notes.push(
      `The deployment holds more tickets than are read: only the first ${tickets.tickets.length} are here.`,
    );
  }

  const all = tickets?.tickets ?? [];
  const named = [...new Set(all.flatMap((one) => (one.deployment ? [one.deployment] : [])))].sort();
  const byField = named.length > 0;
  const chosen =
    byField && options.deployment != null && named.includes(options.deployment) ? options.deployment : null;
  const inScope = chosen === null ? all : all.filter((one) => one.deployment === chosen);

  const sliceStages = new Map<string, Stage>(
    all.flatMap((one) => (one.kind === 'slice' && one.stage ? [[one.key, one.stage] as const] : [])),
  );
  const work = inScope.filter((one) => (one.kind === 'task' || one.kind === 'defect') && one.stage !== null);

  // What is in the way: from the tracker's own lists, never guessed. A reading that fails says so.
  const blockers = new Map<string, { what: string; waitingOn?: string; since?: string }>();
  try {
    const parents = [...new Set(work.flatMap((one) => (one.parentKey ? [one.parentKey] : [])))].slice(0, 100);
    const tasks: Task[] = parents.length > 0 ? (await deps.tracker.listTasksFor(parents)).tasks : [];
    for (const task of tasks) {
      const first = task.blockers[0];
      if (first) blockers.set(task.key, blockedBy(first));
    }
    if (work.some((one) => one.kind === 'defect') && deps.tracker.listDefects) {
      for (const defect of (await deps.tracker.listDefects({})).defects) {
        const first = defect.blockers[0];
        if (first) blockers.set(defect.key, blockedBy(first));
      }
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('What blocks each ticket could not be read, so none is shown as blocked.');
  }

  // Plans already record what each task touches: read only where the deployment has work, capped.
  const advice: string[] = [];
  if (deps.config.modules.plan === true) {
    const parents = [...new Set(work.flatMap((one) => (one.parentKey ? [one.parentKey] : [])))];
    try {
      const plans = [];
      for (const key of parents.slice(0, MAX_PLANS_FOR_ADVICE)) {
        const kept = (await readStoredPlan(deps, { key })).stored;
        if (kept) {
          plans.push({ sliceKey: key, touches: kept.plan.tasks.flatMap((task) => task.touches) });
        }
      }
      const line = deploymentRiskAdvice(plans);
      if (line) advice.push(line);
      if (parents.length > MAX_PLANS_FOR_ADVICE) {
        notes.push(`The plans of only the first ${MAX_PLANS_FOR_ADVICE} slices were read for the advice.`);
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push('The plans could not be read, so there is no advice on what the deployment changes.');
    }
  }

  const placed = work.map((one): DeploymentCard => {
    const blocked = blockers.get(one.key) ?? null;
    const sliceStage = one.parentKey ? (sliceStages.get(one.parentKey) ?? null) : null;
    const kind = one.kind === 'defect' ? 'defect' : 'task';
    const where = placeOnDeploymentBoard({
      kind,
      stage: one.stage as Stage,
      sliceStage,
      dark: one.dark,
      urgent: one.urgent,
      blocked: blocked !== null,
    });
    return {
      key: one.key,
      kind,
      title: brief(one.title, 500),
      url: one.url,
      stage: one.stage as Stage,
      column: where.column,
      row: where.row,
      marker: one.dark ? 'dark' : sliceStage !== null && isTeamDone(sliceStage) ? 'proved' : null,
      sliceKey: one.parentKey,
      priority: one.priority,
      blocked,
      deployment: one.deployment ?? null,
    };
  });
  const onBoard = placed.filter((card) => card.column !== null);
  const read = await readBesideBoard(deps, picked, onBoard, notes);
  const sayCanGo = deploymentCanGo(onBoard);
  const groupedWords = byField
    ? `Grouped by the deployment recorded on each ticket (tracker.deployment) within the fix version ${picked?.name ?? ''}${chosen === null ? ': all of them are shown' : `: only ${chosen} is shown`}.`
    : 'Grouped by fix version: no deployment is recorded on the tickets here (tracker.deployment is not set, or none carries one), so each fix version is one deployment.';
  return {
    drawn: { at: deps.clock.now().toISOString(), from: DRAWN_FROM },
    versions: list.versions.slice(0, 100),
    version: picked ?? null,
    groupedBy: byField ? 'deployment-field' : 'fix-version',
    groupedWords: brief(groupedWords, 400),
    markerLabel: settings.deploymentMarker,
    cards: onBoard.slice(0, 1000),
    notOnBoard: placed.length - onBoard.length,
    canGo: sayCanGo.canGo,
    canGoWords: sayCanGo.words,
    deployments: named.slice(0, 100),
    advice,
    notes: notes.slice(0, 20).map((note) => brief(note, 600)),
    ...(read ? { read } : {}),
  };
}

/**
 * Where a source of deployments is connected: the deployments it reports whose ref names this fix
 * version, shown beside the board as read. The columns stay the tracker's: nothing here moves a
 * card, and where the two differ it says so and leaves it to a person.
 */
async function readBesideBoard(
  deps: Pick<Deps, 'clock' | 'deployments'>,
  version: { name: string } | undefined,
  cards: ReadonlyArray<{ column: string | null }>,
  notes: string[],
): Promise<NonNullable<DeploymentBoardResponse['read']> | null> {
  const source = readsDeployments(deps.deployments) ? deps.deployments : null;
  if (!source) return null;
  if (!version)
    return { source: source.source, words: `Deployments are read from ${source.source}.`, deployments: [] };
  const since = new Date(deps.clock.now().getTime() - DEPLOYMENT_READ_DAYS * 24 * 3_600_000);
  let facts: Awaited<ReturnType<typeof source.listFacts>>;
  try {
    facts = await source.listFacts({ since });
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push(`${source.source} could not be read, so no deployment is shown beside the board.`);
    return null;
  }
  notes.push(...facts.notes.slice(0, 3).map((note) => brief(note, 500)));
  const matched: ReadDeployment[] = facts.facts
    .filter((fact) => refNamesVersion(fact.ref, version.name))
    .slice(0, MAX_READ_SHOWN)
    .map(({ production: _production, ...rest }) => rest);
  const production = new Set(facts.facts.filter((fact) => fact.production).map((fact) => fact.environment));
  const succeededInProduction = matched.some(
    (one) => production.has(one.environment) && one.state === 'success',
  );
  const trackerDeployed = cards.length > 0 && cards.every((card) => card.column === 'deployed');
  const trackerNone = cards.every((card) => card.column !== 'deployed');
  const lead = `Read from ${source.source} (the last ${DEPLOYMENT_READ_DAYS} days), by the deployment's ref being the fix version's name, with or without a leading "v". The columns above are the tracker's and are not changed by this.`;
  let words: string;
  if (matched.length === 0) {
    words = `${lead} No deployment was found for ${version.name}.`;
  } else if (succeededInProduction && cards.length > 0 && trackerNone) {
    words = `${lead} It reports a successful deployment to production of ${version.name}, while no card here is at Deployed in the tracker: the tickets may be behind, for a person to move.`;
  } else if (!succeededInProduction && trackerDeployed) {
    words = `${lead} The tracker has every card at Deployed, and it reports no successful deployment to production of ${version.name}: it may have gone another way, or not been reported there.`;
  } else {
    words = lead;
  }
  return { source: source.source, words: brief(words, 600), deployments: matched };
}

function blockedBy(blocker: Task['blockers'][number]): { what: string; waitingOn?: string; since?: string } {
  return {
    what: brief(blocker.key ? `${blocker.key} ${blocker.title}` : blocker.title, 300),
    // Only where the tracker states them: none is guessed.
    ...(blocker.waitingOn ? { waitingOn: blocker.waitingOn } : {}),
    ...(blocker.since ? { since: blocker.since } : {}),
  };
}

export type { ReleaseTicket };
