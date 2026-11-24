import {
  compareRank,
  type IssueNow,
  type MoveKind,
  moveAllowed,
  STAGES,
  type Stage,
} from '@rangefinder-dev/core';
import {
  type MoveDone,
  MoveRefusedError,
  type PersonCredential,
  type TrackerAccount,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { storeOf } from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';
import type { TrackerSeed } from './sample-data.js';

/** The priorities the sample data's defects may be given, and which of them mean "fix first". */
const PRIORITIES = ['Highest', 'High', 'Medium', 'Low'] as const;
const URGENT: readonly string[] = ['Highest', 'High'];

/**
 * The three moves, made on the sample data an InMemoryTracker reads: for tests and for the demo.
 * There is no account behind it and no workflow: any move between two columns of a board is made.
 * Nothing leaves this process.
 */
export class InMemoryTrackerMoves implements TrackerMoves {
  readonly #seed: TrackerSeed;

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryTrackerMoves needs the InMemoryTracker it moves the data of');
    this.#seed = store.seed;
  }

  /** There is no account to hold a token for: whatever is pasted stands for the sample data and is sent nowhere. */
  tokenCredential(_account: { email: string; token: string }): PersonCredential {
    return { authorization: async () => 'Basic c2FtcGxlOmRhdGE=' };
  }

  async whoAmI(_as: PersonCredential): Promise<TrackerAccount> {
    return { accountId: 'sample', displayName: 'the sample data', email: null };
  }

  async moveToStage(key: string, to: { stage: Stage }, _as: PersonCredential): Promise<MoveDone> {
    const found = this.#find(key);
    if (
      !(STAGES as readonly string[]).includes(to.stage) ||
      !moveAllowed(found.issue.stage, to.stage, found.kind)
    ) {
      throw new MoveRefusedError('stage_not_on_board');
    }
    found.issue.stage = to.stage;
    return { now: this.#now(key), written: `The sample data now has it at ${to.stage}.` };
  }

  async rank(
    key: string,
    where: { before: string } | { after: string },
    _as: PersonCredential,
  ): Promise<MoveDone> {
    const other = 'before' in where ? where.before : where.after;
    if (other === key) throw new MoveRefusedError('bad_issue_key');
    const slices = this.#seed.slices;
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
