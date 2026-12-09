import { z } from 'zod';
import { historySteps, type StageHistory } from './flow.js';
import { compareRank } from './rank.js';
import { LinkUrlSchema, type Slice } from './slice.js';
import { type Stage, stageIndex } from './stage.js';

/**
 * Slices passed over (the book's chapters 4 and 17): the slices a team skipped to claim one ranked
 * below it, and how long the top slice in Committed has waited unclaimed. It is advice and nothing
 * else: Rangefinder never reorders Committed, and the advice is to move people, not the order.
 *
 * Worked out from claims (a move out of Committed into Specifying or beyond) in the history
 * already read, with the ranks the tracker gives now. It is for teams and never for a person: a
 * claim is the team that owns the slice, and there is no field for who made it. A team's page shows
 * no other team's titles: a slice since claimed by another team is counted, not named.
 */

export const PASSED_OVER_ADVICE =
  'If the same slices keep being passed over, the teams may no longer match the work: move people, not the order. Nothing here reorders Committed or says who chose.';
/** The most slices listed; the rest are counted. */
export const MAX_PASSED_OVER = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const When = z.iso.datetime();
const round1 = (value: number): number => Math.round(value * 10) / 10;
const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const SkippedSliceSchema = z.strictObject({
  key: z.string().min(1).max(100),
  /** As the tracker gave it: untrusted. */
  title: z.string().max(300),
  url: LinkUrlSchema.nullable(),
  /** How many claims in the window passed it over. */
  timesPassedOver: z.number().int().min(1),
  /** When it was last passed over. */
  lastAt: When,
  /** Where it stands now: still in Committed, or claimed. */
  now: z.enum(['waiting', 'claimed-by-this-team', 'claimed']),
  /** The team that claimed it, on a page that shows every team. Null otherwise. */
  claimedBy: z.string().max(200).nullable(),
});

export const PassedOverSchema = z.strictObject({
  /** Null when there is something to say; otherwise "n/a: ..." and the reason. */
  why: z.string().max(600).nullable(),
  /** Claims in the history read, by the team shown (or by every team). */
  claims: z.number().int().min(0),
  skipped: z.array(SkippedSliceSchema).max(MAX_PASSED_OVER),
  /** Skipped slices not listed past the most the list holds. */
  skippedNotShown: z.number().int().min(0),
  /** On one team's page: slices it passed over that another team has since claimed. Counted, never named. */
  claimedByOthers: z.number().int().min(0),
  /** The top of Committed that no team owns: how long it has waited. Null where there is none, or the order is not known. */
  top: z
    .strictObject({
      key: z.string().min(1).max(100),
      title: z.string().max(300),
      url: LinkUrlSchema.nullable(),
      /** Days in Committed now. Null where the history does not hold the slice. */
      waitingDays: z.number().min(0).nullable(),
      since: When.nullable(),
      /** True when the tracker's record begins after the slice was committed: it has waited at least this long. */
      atLeast: z.boolean(),
    })
    .nullable(),
  /** The advice, only where a slice was passed over. */
  advice: z.string().max(400).nullable(),
  notes: z.array(z.string().max(600)).max(8),
});
export type PassedOver = z.infer<typeof PassedOverSchema>;

export interface PassedOverInput {
  /** The history of every team: a slice no team owns yet is in it too. */
  history: readonly StageHistory[];
  slices: ReadonlyArray<Pick<Slice, 'key' | 'title' | 'url' | 'stage' | 'rank' | 'owningTeam'>>;
  /** The team shown, or null for every team. */
  team: string | null;
  now: Date;
  /** The start of the history read: no claim before it is seen. */
  since: Date;
}

const bykey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function passedOverView(input: PassedOverInput): PassedOver {
  const now = input.now.getTime();
  const since = input.since.getTime();
  const committed = stageIndex('committed');
  const rows = new Map(input.slices.map((slice) => [slice.key, slice]));
  const histories = [...input.history]
    .filter((item) => item.kind === 'slice')
    .sort((a, b) => bykey(a.key, b.key))
    .map((item) => ({ item, steps: historySteps(item) }));

  const waiting = input.slices.filter((slice) => slice.stage === 'committed');
  const unranked = waiting.filter((slice) => (slice.rank ?? null) === null).length;
  const notes = [
    'Ranks are as they stand now, not as they stood when each claim was made: a slice moved up or down since may read as passed over, or not. A claim is a move out of Committed into Specifying or beyond, counted for the team that owns the slice now.',
  ];

  // --- claims: each slice's first move out of Committed, forward ---
  const claims: Array<{ key: string; at: number; team: string | null }> = [];
  for (const { item, steps } of histories) {
    for (let index = 1; index < steps.length; index += 1) {
      const before = steps[index - 1] as (typeof steps)[number];
      const step = steps[index] as (typeof steps)[number];
      if (stageIndex(before.stage) !== committed || stageIndex(step.stage) <= committed) continue;
      if (step.at >= since && step.at < now)
        claims.push({ key: item.key, at: step.at, team: item.owningTeam });
      break;
    }
  }
  const mine = claims.filter((claim) => input.team === null || claim.team === input.team);

  // --- the top of Committed that no team owns, and how long it has waited ---
  let top: PassedOver['top'] = null;
  const open = waiting.filter((slice) => slice.owningTeam === null);
  if (unranked === 0 && open.length > 0) {
    const first = [...open].sort(
      (a, b) => compareRank(a.rank ?? null, b.rank ?? null) || bykey(a.key, b.key),
    )[0] as (typeof open)[number];
    const held = histories.find((one) => one.item.key === first.key);
    const last = held?.steps.at(-1);
    const stands = last !== undefined && stageIndex(last.stage) === committed;
    top = {
      key: first.key,
      title: first.title.slice(0, 300),
      url: first.url,
      waitingDays: stands ? round1(Math.max(0, now - last.at) / DAY_MS) : null,
      since: stands ? new Date(last.at).toISOString() : null,
      atLeast: stands && held !== undefined && held.item.partial === true && held.steps.length === 1,
    };
    if (!stands) {
      notes.push(
        `${first.key}, the top of Committed, is not in the history read, so how long it has waited is not known.`,
      );
    }
  }

  if (unranked > 0) {
    return {
      why: `n/a: ${noun(unranked, 'slice')} in Committed ${unranked === 1 ? 'has' : 'have'} no rank, so the order the slices were meant to be taken in is not known, and nothing can be said to have been passed over.`,
      claims: mine.length,
      skipped: [],
      skippedNotShown: 0,
      claimedByOthers: 0,
      top: null,
      advice: null,
      notes,
    };
  }

  // --- passed over: committed when another was claimed, and ranked above it ---
  const passed = new Map<string, { times: number; last: number }>();
  let noRank = 0;
  const unrankedSkipped = new Set<string>();
  for (const claim of mine) {
    const claimed = rows.get(claim.key);
    if (claimed === undefined || (claimed.rank ?? null) === null) {
      noRank += 1;
      continue;
    }
    for (const { item, steps } of histories) {
      if (item.key === claim.key) continue;
      let standing: Stage | null = null;
      for (const step of steps) {
        if (step.at > claim.at) break;
        standing = step.stage;
      }
      if (standing === null || stageIndex(standing) !== committed) continue;
      const row = rows.get(item.key);
      if (row === undefined) continue;
      if ((row.rank ?? null) === null) {
        unrankedSkipped.add(item.key);
        continue;
      }
      if (compareRank(row.rank ?? null, claimed.rank ?? null) >= 0) continue;
      const held = passed.get(item.key);
      passed.set(item.key, { times: (held?.times ?? 0) + 1, last: Math.max(held?.last ?? 0, claim.at) });
    }
  }
  if (noRank > 0) {
    notes.push(
      `${noun(noRank, 'claim')} could not be compared: ${noRank === 1 ? 'the slice claimed has' : 'the slices claimed have'} no rank, or the tracker no longer lists ${noRank === 1 ? 'it' : 'them'}.`,
    );
  }

  if (unrankedSkipped.size > 0) {
    notes.push(
      `${noun(unrankedSkipped.size, 'slice')} waiting when a claim was made ${unrankedSkipped.size === 1 ? 'has' : 'have'} no rank now, so ${unrankedSkipped.size === 1 ? 'it was' : 'they were'} not compared and may have been passed over.`,
    );
  }

  const owner = new Map(histories.map(({ item }) => [item.key, item.owningTeam]));
  let claimedByOthers = 0;
  const listed = [...passed.entries()].flatMap(([key, one]) => {
    const row = rows.get(key);
    if (row === undefined) return [];
    const waits = row.stage === 'committed';
    const team = owner.get(key) ?? row.owningTeam;
    if (input.team !== null && team !== null && team !== input.team) {
      // Another team's slice: a team's page never shows its title.
      claimedByOthers += 1;
      return [];
    }
    return [
      {
        key,
        title: row.title.slice(0, 300),
        url: row.url,
        timesPassedOver: one.times,
        lastAt: new Date(one.last).toISOString(),
        now: waits
          ? ('waiting' as const)
          : input.team !== null
            ? ('claimed-by-this-team' as const)
            : ('claimed' as const),
        claimedBy: !waits && input.team === null ? (team ?? null) : null,
        rank: row.rank ?? null,
      },
    ];
  });
  listed.sort(
    (a, b) => b.timesPassedOver - a.timesPassedOver || compareRank(a.rank, b.rank) || bykey(a.key, b.key),
  );
  const skipped = listed.slice(0, MAX_PASSED_OVER).map(({ rank: _rank, ...line }) => line);
  const total = listed.length + claimedByOthers;
  if (claimedByOthers > 0) {
    notes.push(
      `${noun(claimedByOthers, 'slice')} this team passed over ${claimedByOthers === 1 ? 'has' : 'have'} since been claimed by another team: counted here, and not named on this page.`,
    );
  }
  return {
    why: null,
    claims: mine.length,
    skipped,
    skippedNotShown: Math.max(0, listed.length - skipped.length),
    claimedByOthers,
    top,
    advice: total > 0 ? PASSED_OVER_ADVICE : null,
    notes,
  };
}
