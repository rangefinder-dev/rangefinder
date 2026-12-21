import {
  compareRank,
  GROUP_MOVE_CAP,
  groupMemberPart,
  type IssueNow,
  isNotStarted,
  isReleased,
  type MoveKind,
  moveAllowed,
  platformTitle,
  STAGES,
  type Stage,
  sliceStage,
  stageIndex,
} from '@rangefinder-dev/core';
import {
  groupPlanDigest,
  type MoveDone,
  type MoveMember,
  MoveRefusedError,
  type MoveTo,
  type PersonCredential,
  type TrackerAccount,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { type MemoryStore, storeOf } from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';
import type { TrackerSeed } from './sample-data.js';

const isStageName = (value: string): value is Stage => (STAGES as readonly string[]).includes(value);

/** The priorities the sample data's defects may be given, and which of them mean "fix first". */
const PRIORITIES = ['Highest', 'High', 'Medium', 'Low'] as const;
const URGENT: readonly string[] = ['Highest', 'High'];

/**
 * The three moves, made on the sample data an InMemoryTracker reads: for tests and for the demo.
 * There is no account behind it and no workflow: any move between two columns of a board is made.
 * Nothing leaves this process.
 *
 * A slice the seed says is shown from several stories (`grouped.from`, each story a task of it)
 * moves as the Jira adapter moves one: its stories are whatever the seed says now, never what a
 * caller names; the list of what would change has to be confirmed; and a story is not moved on
 * its own.
 */
export class InMemoryTrackerMoves implements TrackerMoves {
  readonly oauth = null;
  readonly #seed: TrackerSeed;
  readonly #store: MemoryStore;
  readonly #comments: Array<{ key: string; text: string }> = [];

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryTrackerMoves needs the InMemoryTracker it moves the data of');
    this.#seed = store.seed;
    this.#store = store;
  }

  /** There is no account to hold a token for: whatever is pasted stands for the sample data and is sent nowhere. */
  tokenCredential(_account: { email: string; token: string }): PersonCredential {
    return { authorization: async () => 'Basic c2FtcGxlOmRhdGE=' };
  }

  async whoAmI(_as: PersonCredential): Promise<TrackerAccount> {
    return { accountId: 'sample', displayName: 'the sample data', email: null };
  }

  async moveToStage(key: string, to: MoveTo, _as: PersonCredential): Promise<MoveDone> {
    const slice = this.#seed.slices.find((held) => held.key === key);
    const stories = slice?.grouped?.from ?? [];
    if (slice && stories.length > 1) return this.#moveGroup(slice, stories, to);
    if (!slice && this.#sliceOfStory(key)) throw new MoveRefusedError('move_the_slice');
    const found = this.#find(key);
    // A slice has no Ready, In review or Handover: a move asked for one of them is to Planning, In build
    // or In testing, as a tracker reads the old names. A task and a defect keep theirs.
    const target = found.kind === 'slice' && isStageName(to.stage) ? sliceStage(to.stage) : to.stage;
    if (!isStageName(target) || !moveAllowed(found.issue.stage, target, found.kind)) {
      throw new MoveRefusedError('stage_not_on_board');
    }
    // A claim never writes over another team's setting.
    const ticket = found.kind === 'slice' ? this.#seed.slices.find((held) => held.key === key) : undefined;
    if (to.claim) {
      if (!ticket) throw new MoveRefusedError('not_movable');
      const held = ticket.owningTeam;
      if (!isNotStarted(ticket.stage)) {
        // A started slice cannot be claimed; where a team holds it, that team is named.
        throw new MoveRefusedError(
          'not_claimable',
          held ? { taken: { team: held, by: null, at: null } } : {},
        );
      }
      if (held && held.toLowerCase() !== to.claim.team.toLowerCase()) {
        throw new MoveRefusedError('owning_team_taken', { taken: { team: held, by: null, at: null } });
      }
    }
    // Held: everything was checked, and this is where it would be made.
    if (to.hold === true) throw new MoveRefusedError('comment_needed');
    if (to.claim && ticket) ticket.owningTeam = to.claim.team;
    this.#entered(key, found.kind, found.issue.stage, target);
    found.issue.stage = target;
    // An incident is closed in a done stage and open in any other, with when, as a tracker says it.
    const incident = (this.#seed.incidents ?? []).find((held) => held.key === key);
    if (incident) {
      const at = new Date(this.#store.now()).toISOString();
      incident.open = !isReleased(target);
      incident.closedAt = incident.open ? null : at;
      incident.updatedAt = at;
    }
    return { now: this.#now(key), written: `The sample data now has it at ${target}.` };
  }

  async rank(
    key: string,
    where: { before: string } | { after: string },
    _as: PersonCredential,
  ): Promise<MoveDone> {
    const other = 'before' in where ? where.before : where.after;
    if (other === key) throw new MoveRefusedError('bad_issue_key');
    const slices = this.#seed.slices;
    // A slice here has one rank, however many stories it is shown from: only a story on its own is refused.
    for (const each of [key, other]) {
      if (!slices.some((slice) => slice.key === each) && this.#sliceOfStory(each)) {
        throw new MoveRefusedError('move_the_slice');
      }
    }
    const moving = slices.find((slice) => slice.key === key);
    const anchor = slices.find((slice) => slice.key === other);
    if (!moving || !anchor) throw new MoveRefusedError('issue_not_found');
    // The same rank tokens, dealt out again in the new order: every token stays one the seed had.
    const ranked = slices.filter((slice) => slice.rank !== null).sort((a, b) => compareRank(a.rank, b.rank));
    const tokens = ranked.map((slice) => slice.rank);
    if (!ranked.includes(moving) || !ranked.includes(anchor)) throw new MoveRefusedError('rank_unavailable');
    const order = ranked.filter((slice) => slice !== moving);
    order.splice(order.indexOf(anchor) + ('before' in where ? 0 : 1), 0, moving);
    order.forEach((slice, at) => {
      slice.rank = tokens[at] ?? null;
    });
    return { now: this.#now(key), written: 'The sample data has it in its new place.' };
  }

  async priorities(
    key: string,
    _as: PersonCredential,
  ): Promise<{ current: string | null; allowed: string[] }> {
    return { current: this.#defect(key).priority, allowed: [...PRIORITIES] };
  }

  async setPriority(key: string, priority: string, _as: PersonCredential): Promise<MoveDone> {
    const defect = this.#defect(key);
    if (!(PRIORITIES as readonly string[]).includes(priority))
      throw new MoveRefusedError('priority_not_allowed');
    defect.priority = priority;
    defect.urgent = URGENT.includes(priority);
    return { now: this.#now(key), written: `The sample data now has its priority as ${priority}.` };
  }

  /** Kept with the sample data, apart from the notes its writer keeps: the person's own. */
  async addGateNote(key: string, text: string, _as: PersonCredential): Promise<void> {
    this.#find(key);
    // Who and when are the tracker's to say, as a real one says them of a comment: the one
    // account the sample data has, and its own clock.
    this.#store.personGateNotes.push({
      key,
      text,
      author: (await this.whoAmI(_as)).displayName,
      at: new Date(this.#store.now()).toISOString(),
    });
  }

  /**
   * A slice or a defect entered a stage: said in the sample data's history, with when, as a
   * real tracker's changelog would say it. A task has no history here.
   */
  #entered(key: string, kind: MoveKind, from: Stage, to: Stage): void {
    // A task has no history here, nor has a feature, and an incident is in no history of slices and defects.
    if (kind === 'task' || kind === 'incident' || kind === 'feature') return;
    const at = this.#store.now();
    this.#seed.history ??= [];
    const history = this.#seed.history;
    let item = history.find((held) => held.key === key);
    if (!item) {
      const ticket =
        this.#seed.slices.find((held) => held.key === key) ??
        (this.#seed.defects ?? []).find((held) => held.key === key);
      item = {
        key,
        kind,
        owningTeam: ticket?.owningTeam ?? null,
        transitions: [{ stage: from, at: ticket?.updatedAt ?? new Date(at).toISOString() }],
        partial: true,
      };
      history.push(item);
    } else if (item.transitions.at(-1)?.stage !== from) {
      // Where it stood was not what the history ended with: said first, so the steps are whole.
      item.transitions.push({ stage: from, at: item.transitions.at(-1)?.at ?? new Date(at).toISOString() });
    }
    const last = Date.parse(item.transitions.at(-1)?.at ?? '');
    // Never before the step it follows: a history is in order of time.
    item.transitions.push({
      stage: to,
      at: new Date(Number.isFinite(last) ? Math.max(last, at) : at).toISOString(),
    });
  }

  /** Kept with the sample data, in memory: there is no account to write it as. */
  async addComment(key: string, text: string, _as: PersonCredential): Promise<void> {
    this.#find(key);
    this.#comments.push({ key, text });
  }

  /** The comments added to a ticket, oldest first. For tests and the demo: a copy. */
  comments(key: string): string[] {
    return this.#comments.filter((held) => held.key === key).map((held) => held.text);
  }

  /** The slice a task is one of the stories of, when it is one. */
  #sliceOfStory(key: string): string | null {
    const task = this.#seed.tasks.find((held) => held.key === key);
    const slice = task && this.#seed.slices.find((held) => held.key === task.sliceKey);
    return slice?.grouped?.from.includes(key) ? slice.key : null;
  }

  /** Every story of a slice shown from several, together: listed to be confirmed, then all moved. */
  #moveGroup(slice: { key: string; stage: Stage }, stories: readonly string[], to: MoveTo): MoveDone {
    if (stories.length > GROUP_MOVE_CAP) throw new MoveRefusedError('group_too_large');
    // A slice is at Planning, In build or In testing, whatever name the move asked for.
    const target = isStageName(to.stage) ? sliceStage(to.stage) : to.stage;
    const tasks = stories.flatMap((key) => {
      const task = this.#seed.tasks.find((held) => held.key === key && held.sliceKey === slice.key);
      return task ? [task] : [];
    });
    if (!isStageName(target)) throw new MoveRefusedError('stage_not_on_board');
    // Where the slice is shown is where the least advanced of its stories stands: that, against
    // the stage asked for, is the direction of the move, and no story is moved against it.
    const shown = tasks.reduce<Stage | null>(
      (least, task) => (least === null || stageIndex(task.stage) < stageIndex(least) ? task.stage : least),
      null,
    );
    if (shown === null) throw new MoveRefusedError('issue_not_found');
    if (shown !== target && !moveAllowed(shown, target)) throw new MoveRefusedError('stage_not_on_board');
    const members = tasks.map(
      (task): MoveMember => ({
        key: task.key,
        // By the seed's platforms where it names them, as every tracker reads a title; failing
        // that, the sample's stories say their platform as a title in brackets: "[iOS] ...".
        platform:
          platformTitle(
            task.title,
            Object.entries(this.#seed.platforms ?? {}).map(([platform, { prefixes }]) => ({
              platform,
              prefixes,
            })),
          )?.platform ??
          task.title.match(/^\[([A-Za-z][A-Za-z0-9_-]{0,29})\]/)?.[1]?.toLowerCase() ??
          null,
        title: task.title.slice(0, 300),
        status: null,
        from: task.stage,
        to: target,
        outcome: groupMemberPart(shown, task.stage, target),
        reason: null,
        why: null,
        written: '',
        url: null,
        choices: [],
        labels: null,
      }),
    );
    if (!members.some((member) => member.outcome === 'will_move')) {
      throw new MoveRefusedError('nothing_to_move', { members });
    }
    const plan = groupPlanDigest(members.map((member) => ({ ...member, transitionId: null })));
    const confirmed = to.confirmMembers ?? [];
    const sameTickets =
      to.confirmMembers !== undefined &&
      confirmed.length === members.length &&
      members.every((member) => confirmed.includes(member.key));
    if (!sameTickets || to.confirmPlan !== plan) {
      throw new MoveRefusedError('confirm_group', { members, plan });
    }
    if (to.hold === true) throw new MoveRefusedError('comment_needed', { members, plan });
    for (const [at, task] of tasks.entries()) if (members[at]?.outcome === 'will_move') task.stage = target;
    // The slice then stands where the least advanced of its stories does.
    const stands = tasks.reduce<Stage>(
      (least, task) => (stageIndex(task.stage) < stageIndex(least) ? task.stage : least),
      tasks[0]?.stage ?? target,
    );
    if (stands !== slice.stage) this.#entered(slice.key, 'slice', slice.stage, stands);
    slice.stage = stands;
    return {
      now: this.#now(slice.key),
      written: 'The sample data now has the stories that were to move at that stage.',
      members: members.map((member) =>
        member.outcome === 'will_move'
          ? { ...member, outcome: 'moved', written: `The sample data now has it at ${target}.` }
          : member,
      ),
    };
  }

  #defect(key: string) {
    const defect = (this.#seed.defects ?? []).find((d) => d.key === key);
    if (defect) return defect;
    this.#find(key);
    throw new MoveRefusedError('not_a_defect');
  }

  #find(key: string): { issue: { stage: Stage }; kind: MoveKind } {
    const slice = this.#seed.slices.find((held) => held.key === key);
    if (slice) return { issue: slice, kind: 'slice' };
    const task = this.#seed.tasks.find((held) => held.key === key);
    if (task) return { issue: task, kind: 'task' };
    const defect = (this.#seed.defects ?? []).find((held) => held.key === key);
    if (defect) return { issue: defect, kind: 'defect' };
    // A feature that says where it stands: one that does not has no stage to move.
    const feature = this.#seed.features.find((held) => held.key === key);
    if (feature && feature.stage !== undefined)
      return { issue: feature as { stage: Stage }, kind: 'feature' };
    // An incident stands in a stage like anything else, where it has one; a toil item is not moved from here.
    const incident = (this.#seed.incidents ?? []).find((held) => held.key === key);
    if (incident && incident.stage !== null) {
      return { issue: incident as { stage: Stage }, kind: 'incident' };
    }
    throw new MoveRefusedError('issue_not_found');
  }

  #now(key: string): IssueNow {
    const slice = this.#seed.slices.find((s) => s.key === key);
    const defect = (this.#seed.defects ?? []).find((d) => d.key === key);
    return {
      key,
      stage: this.#find(key).issue.stage,
      status: null,
      priority: defect?.priority ?? null,
      rank: slice?.rank ?? null,
    };
  }
}
