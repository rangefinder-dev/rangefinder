import { z } from 'zod';
import type { Example } from './example.js';
import type { FlagLevel } from './flags.js';
import { LinkUrlSchema } from './slice.js';

/**
 * Proof: evidence that an acceptance example holds, keyed to the example's wording. It is decided
 * before the build and drawn from the examples, so everything here is said per example, and lapses
 * when the example's text changes. Nothing here decides anything: it says what has been shown.
 */

/** The marker of the one note on a slice's ticket that holds its evidence. */
export const PROOF_NOTE_MARKER = 'proof';

/** An environment as the config names it: test, pre-production, production. */
export const ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const EnvironmentSchema = z
  .string()
  .regex(ENVIRONMENT_NAME, 'must be a short name in lower case, such as pre-production');

/** Whether the slice's flag was on when the evidence was made. `n/a`: nobody said. */
export const FlagAtSchema = z.enum(['on', 'off', 'n/a']);
export type FlagAt = z.infer<typeof FlagAtSchema>;

export const EvidenceResultSchema = z.enum(['passed', 'failed', 'not-run']);
export type EvidenceResult = z.infer<typeof EvidenceResultSchema>;

/** A person's note: a sentence or two. It is kept in the data of a note that has to stay small. */
export const MAX_EVIDENCE_NOTE = 300;
export const MAX_EVIDENCE_NAME = 80;
/** One of each example, environment, flag state and kind: more than this is not a slice anyone could prove. */
export const MAX_EVIDENCE_ENTRIES = 400;
export const MAX_EVIDENCE_HISTORY = 60;
export const MAX_EVIDENCE_RUNS = 10;
export const MAX_SYSTEM_PROOFS = 40;
export const MAX_UNKNOWN_EXAMPLES = 20;
/** A result may be dated this far ahead of the reader's clock: two clocks are never quite alike. */
export const FUTURE_SKEW_MS = 5 * 60_000;
/**
 * A flag-off run with fewer than this share of the tests of the newest flag-on run is pointed
 * out: it may not be the whole suite it says it is.
 */
export const SMALL_OFF_RUN_SHARE = 0.5;

const Hash = z.string().regex(/^[0-9a-f]{12}$/);
const Commit = z.string().regex(/^[0-9a-f]{7,64}$/, 'must be a commit id');

/** Where a piece of evidence came from: a run (its commit, its link) or a person (their name, their note). */
const origin = {
  kind: z.enum(['automated', 'person']),
  at: z.iso.datetime(),
  commit: Commit.optional(),
  runUrl: LinkUrlSchema.optional(),
  by: z.string().min(1).max(MAX_EVIDENCE_NAME).optional(),
  note: z.string().max(MAX_EVIDENCE_NOTE).optional(),
  /** On a failure: when the pass it took the place of was made. It failed since it passed. */
  passedAt: z.iso.datetime().optional(),
  /**
   * A person's alone: proved by hand although the automated result is failing. The note is the
   * reason, and it is shown as an override wherever the result is shown.
   */
  override: z.literal(true).optional(),
};
interface Origin {
  kind: 'automated' | 'person';
  by?: string | undefined;
  commit?: string | undefined;
  runUrl?: string | undefined;
  override?: true | undefined;
  note?: string | undefined;
}
/** A person's evidence names the person; a run's names nobody. Neither can pass for the other. */
const namedRight = (value: Origin): boolean =>
  value.kind === 'person'
    ? value.by !== undefined &&
      value.commit === undefined &&
      value.runUrl === undefined &&
      (value.override === undefined || (value.note ?? '').trim() !== '')
    : value.by === undefined && value.override === undefined;
const NAMED_RIGHT = {
  message:
    "a person's evidence names the person and no run, and an override gives its reason; a run's names no person and overrides nothing",
};

/** Evidence for one example. */
export const EvidenceSchema = z
  .strictObject({
    exampleId: z.string().min(1).max(100),
    /** The example's wording when the evidence was made: against any other wording it is void. */
    exampleHash: Hash,
    result: EvidenceResultSchema,
    environment: EnvironmentSchema,
    flag: FlagAtSchema,
    ...origin,
    /** How many tests of the run named the example. A run's evidence only. */
    tests: z.number().int().min(1).max(100_000).optional(),
    /** A run's: the test's tag carried this wording's hash, so the test says which wording it proves. */
    tagged: z.literal(true).optional(),
    /**
     * A run's: the example was reworded after the test last proved it, and the tag carries no
     * hash, so the test is not shown to have changed with the wording. It proves nothing until a
     * person confirms the test still fits.
     */
    unconfirmed: z.literal(true).optional(),
    /** Who confirmed that the test still fits the wording, and when. Their act, in their name. */
    confirmedBy: z.string().min(1).max(MAX_EVIDENCE_NAME).optional(),
    confirmedAt: z.iso.datetime().optional(),
  })
  .refine(namedRight, NAMED_RIGHT);
export type Evidence = z.infer<typeof EvidenceSchema>;

/**
 * A pass, or not, of the system as a whole in one environment with the slice's flag in one state.
 * What an all-or-nothing flag needs with the flag off: that nothing else broke. A run's is of a
 * declared whole suite, and carries its numbers.
 */
export const SystemProofSchema = z
  .strictObject({
    environment: EnvironmentSchema,
    flag: z.enum(['on', 'off']),
    result: z.enum(['passed', 'failed']),
    ...origin,
    /** Of a run: every test in it, how many failed and how many were skipped. */
    tests: z.number().int().min(0).max(10_000_000).optional(),
    failed: z.number().int().min(0).max(10_000_000).optional(),
    skipped: z.number().int().min(0).max(10_000_000).optional(),
  })
  .refine(namedRight, NAMED_RIGHT);
export type SystemProof = z.infer<typeof SystemProofSchema>;

/** What one reported run held, in counts. Tests naming no example are counted, never guessed at. */
export const EvidenceRunSchema = z.strictObject({
  at: z.iso.datetime(),
  environment: EnvironmentSchema,
  flag: FlagAtSchema,
  commit: Commit.optional(),
  runUrl: LinkUrlSchema.optional(),
  tests: z.number().int().min(0).max(10_000_000),
  /** Tests naming at least one of the slice's examples. */
  tagged: z.number().int().min(0).max(10_000_000),
  untagged: z.number().int().min(0).max(10_000_000),
  failedUntagged: z.number().int().min(0).max(10_000_000),
  skipped: z.number().int().min(0).max(10_000_000),
  /** The build said this was the whole suite. */
  wholeSuite: z.boolean(),
  /** Tags shaped like an example of this slice that are not one. */
  unknown: z.array(z.string().min(1).max(130)).max(MAX_UNKNOWN_EXAMPLES),
  /** Examples a test named with the hash of wording they no longer have. */
  oldWording: z.array(z.string().min(1).max(100)).max(MAX_UNKNOWN_EXAMPLES),
});
export type EvidenceRun = z.infer<typeof EvidenceRunSchema>;

const evidenceLists = {
  /** The newest evidence for each example, environment, flag state and kind. */
  entries: z.array(EvidenceSchema).max(MAX_EVIDENCE_ENTRIES),
  /** The newest pass or failure of the whole system for each environment, flag state and kind. */
  system: z.array(SystemProofSchema).max(MAX_SYSTEM_PROOFS),
  /** Evidence that newer evidence replaced, oldest first. Bounded: the oldest goes. */
  history: z.array(EvidenceSchema).max(MAX_EVIDENCE_HISTORY),
  /** The last runs reported, oldest first. */
  runs: z.array(EvidenceRunSchema).max(MAX_EVIDENCE_RUNS),
};

/** Everything recorded as proof for one slice in ONE environment: what one note on its ticket holds. */
export const EvidenceNoteSchema = z
  .strictObject({
    version: z.literal(2),
    sliceKey: z.string().min(1).max(100),
    environment: EnvironmentSchema,
    ...evidenceLists,
  })
  .refine(
    (note) =>
      [...note.entries, ...note.system, ...note.history, ...note.runs].every(
        (held) => held.environment === note.environment,
      ),
    { message: "everything in a note is of the note's own environment" },
  );
export type EvidenceNote = z.infer<typeof EvidenceNoteSchema>;

/** A slice's proof across its environments, as it is read: the notes put together. */
export interface SliceEvidence {
  sliceKey: string;
  entries: Evidence[];
  system: SystemProof[];
  history: Evidence[];
  runs: EvidenceRun[];
}

export const emptyEvidence = (sliceKey: string): SliceEvidence => ({
  sliceKey,
  entries: [],
  system: [],
  history: [],
  runs: [],
});

/** Thrown when evidence would no longer fit what is kept: it is refused, never cut. */
export class EvidenceFullError extends Error {
  constructor() {
    super(
      `There is evidence for more than ${MAX_EVIDENCE_ENTRIES} combinations of example, environment, flag state and kind: nothing was added`,
    );
    this.name = 'EvidenceFullError';
  }
}

const entryKey = (e: Pick<Evidence, 'exampleId' | 'environment' | 'flag' | 'kind'>): string =>
  `${e.exampleId}\u0001${e.environment}\u0001${e.flag}\u0001${e.kind}`;
const systemKey = (s: Pick<SystemProof, 'environment' | 'flag' | 'kind'>): string =>
  `${s.environment}\u0001${s.flag}\u0001${s.kind}`;
const byTime = (a: { at: string }, b: { at: string }): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/** A failure that takes the place of a pass, or of a failure that did, remembers when the pass was. */
function sincePass<T extends { result: string; at: string; passedAt?: string | undefined }>(
  next: T,
  before: T,
): T {
  if (next.result !== 'failed') return next;
  const passedAt = before.result === 'passed' ? before.at : before.passedAt;
  return passedAt === undefined ? next : { ...next, passedAt };
}

/**
 * Adds what one run, or one person, has just shown to what is held. Evidence is merged by example,
 * environment, flag state and kind: the newest of each wins, and what it replaces goes to the
 * history. A run never overwrites a person's result, nor a person's a run's. Evidence older than
 * what is held is itself history. The history and the list of runs are bounded, the oldest going
 * first; the evidence in force is never dropped to make room (EvidenceFullError).
 */
export function mergeEvidence(
  held: SliceEvidence | null,
  sliceKey: string,
  incoming: { entries?: readonly Evidence[]; system?: readonly SystemProof[]; run?: EvidenceRun | undefined },
): SliceEvidence {
  const entries = new Map((held?.entries ?? []).map((entry) => [entryKey(entry), entry]));
  const history = [...(held?.history ?? [])];
  for (const entry of incoming.entries ?? []) {
    const key = entryKey(entry);
    const before = entries.get(key);
    if (before === undefined) entries.set(key, entry);
    else if (entry.at >= before.at) {
      // The same result told twice is one result: it is not its own history.
      if (before.at !== entry.at || before.result !== entry.result) history.push(before);
      entries.set(key, before.exampleHash === entry.exampleHash ? sincePass(entry, before) : entry);
    } else history.push(entry);
  }
  if (entries.size > MAX_EVIDENCE_ENTRIES) throw new EvidenceFullError();
  const system = new Map((held?.system ?? []).map((proof) => [systemKey(proof), proof]));
  for (const proof of incoming.system ?? []) {
    const before = system.get(systemKey(proof));
    if (before === undefined) system.set(systemKey(proof), proof);
    else if (proof.at >= before.at) system.set(systemKey(proof), sincePass(proof, before));
  }
  if (system.size > MAX_SYSTEM_PROOFS) throw new EvidenceFullError();
  const runs = [...(held?.runs ?? [])];
  if (
    incoming.run &&
    !runs.some(
      (run) =>
        run.at === incoming.run?.at &&
        run.environment === incoming.run?.environment &&
        run.flag === incoming.run?.flag,
    )
  ) {
    runs.push(incoming.run);
  }
  return {
    sliceKey,
    entries: [...entries.values()],
    system: [...system.values()],
    history: history.sort(byTime).slice(-MAX_EVIDENCE_HISTORY),
    runs: runs.sort(byTime).slice(-MAX_EVIDENCE_RUNS),
  };
}

/** Evidence dated further ahead than two clocks could differ is not believed: it would win every merge. */
export function withoutFuture(
  evidence: SliceEvidence,
  now: Date,
  skewMs = FUTURE_SKEW_MS,
): { evidence: SliceEvidence; ignored: number } {
  const limit = new Date(now.getTime() + skewMs).toISOString();
  const kept = <T extends { at: string }>(list: T[]): T[] => list.filter((one) => one.at <= limit);
  const entries = kept(evidence.entries);
  const system = kept(evidence.system);
  return {
    evidence: { ...evidence, entries, system, history: kept(evidence.history), runs: kept(evidence.runs) },
    ignored: evidence.entries.length - entries.length + (evidence.system.length - system.length),
  };
}

/**
 * How a run's new evidence for an example stands towards the example's wording, given the
 * automated evidence already held for that example (in any environment) and the hash its tag
 * carried, if any.
 *
 * - The tag carries this wording's hash: the test itself says which wording it proves.
 * - Nothing says the wording changed under the test: it proves as it is.
 * - Evidence for other wording is held and the tag has no hash: the test is not shown to have
 *   changed with the wording. It is recorded, marked, and proves nothing until a person confirms
 *   the test still fits; once someone has, for this wording, later runs carry that confirmation.
 */
export function wordingStanding(
  heldAutomated: readonly Evidence[],
  hash: string,
  tagHash: string | null,
): Pick<Evidence, 'tagged' | 'unconfirmed' | 'confirmedBy' | 'confirmedAt'> {
  if (tagHash !== null && hash.startsWith(tagHash)) return { tagged: true };
  const same = heldAutomated.filter((entry) => entry.exampleHash === hash);
  const confirmed = same.find((entry) => entry.confirmedBy !== undefined && entry.confirmedAt !== undefined);
  if (confirmed) {
    return { unconfirmed: true, confirmedBy: confirmed.confirmedBy, confirmedAt: confirmed.confirmedAt };
  }
  if (same.some((entry) => entry.unconfirmed !== true)) return {};
  return same.length > 0 || heldAutomated.length > 0 ? { unconfirmed: true } : {};
}

/**
 * One example in one environment.
 *
 * - `passed`: every kind that has spoken passes, with the flag in a state that proves.
 * - `overridden`: the run is failing, and a person has since proved it by hand, giving a reason.
 * - `failed`: failing, and it never passed.
 * - `failed-since-passed`: it passed, and a newer result failed.
 * - `disagree`: a run and a person say different things, and the failing one has not passed since.
 * - `unconfirmed`: a run passes, but its test is not shown to have changed with the wording.
 * - `flag-unknown`: it passes, but nobody said whether the flag was on.
 * - `void`: there is evidence, but for other wording: the example has changed since.
 * - `not-run`: a run named it and did not run it. `none`: nothing is recorded.
 */
export const ProofStateSchema = z.enum([
  'passed',
  'overridden',
  'failed',
  'failed-since-passed',
  'disagree',
  'unconfirmed',
  'flag-unknown',
  'not-run',
  'none',
  'void',
]);
export type ProofState = z.infer<typeof ProofStateSchema>;

export const ProofCellSchema = z.strictObject({
  environment: EnvironmentSchema,
  state: ProofStateSchema,
  /**
   * Every result held for the cell, newest first: the latest of each kind and flag state, those
   * for other wording among them. A page draws them all: none is hidden behind another.
   */
  results: z.array(EvidenceSchema).max(6),
});
export type ProofCell = z.infer<typeof ProofCellSchema>;

export const ProofRowSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  /** The wording's hash as it is now. Its first six characters are what a test's tag may carry. */
  hash: Hash,
  cells: z.array(ProofCellSchema).max(20),
});
export type ProofRow = z.infer<typeof ProofRowSchema>;

const KINDS = ['automated', 'person'] as const;
const newest = <T extends { at: string }>(list: readonly T[]): T | undefined =>
  list.reduce<T | undefined>((best, one) => (best === undefined || one.at > best.at ? one : best), undefined);

/** Where one example stands in one environment, from every result held for it there. */
export function exampleStanding(results: readonly Evidence[], hash: string, level: FlagLevel): ProofState {
  const current = results.filter((entry) => entry.exampleHash === hash);
  if (current.length === 0) return results.length > 0 ? 'void' : 'none';
  // With no flag at all, a run that names no flag state proves. Behind a flag only "on" does.
  const proving = level === 'none' ? ['on', 'n/a'] : ['on'];
  // A failure dents whether the run said the flag was on or said nothing. Off says nothing of the example.
  const denting = ['on', 'n/a'];
  const fits = (entry: Evidence) => entry.unconfirmed !== true || entry.confirmedBy !== undefined;
  const pass: Partial<Record<(typeof KINDS)[number], Evidence>> = {};
  const fail: Partial<Record<(typeof KINDS)[number], Evidence>> = {};
  for (const kind of KINDS) {
    const of = current.filter((entry) => entry.kind === kind);
    const p = newest(of.filter((e) => e.result === 'passed' && proving.includes(e.flag) && fits(e)));
    const f = newest(of.filter((e) => e.result === 'failed' && denting.includes(e.flag)));
    if (p) pass[kind] = p;
    if (f) fail[kind] = f;
  }
  // A kind is failing while its newest failure is not older than its newest pass: a failure sticks.
  const failing = KINDS.filter((kind) => {
    const f = fail[kind];
    const p = pass[kind];
    return f !== undefined && (p === undefined || f.at >= p.at);
  });
  const passing = KINDS.filter((kind) => pass[kind] !== undefined && !failing.includes(kind));
  // An override is a person's, of a failing run, and stands only while it is newer than that failure.
  const override = pass.person?.override === true ? pass.person : undefined;
  const runFailure = fail.automated;
  const overridden =
    override !== undefined &&
    failing.length === 1 &&
    failing[0] === 'automated' &&
    runFailure !== undefined &&
    override.at > runFailure.at;
  if (overridden) return 'overridden';
  if (failing.length > 0) {
    if (passing.length > 0) return 'disagree';
    const passedOnce = failing.some((kind) => pass[kind] !== undefined || fail[kind]?.passedAt !== undefined);
    return passedOnce ? 'failed-since-passed' : 'failed';
  }
  if (passing.length > 0) return 'passed';
  const passes = current.filter((entry) => entry.result === 'passed');
  if (passes.some((entry) => proving.includes(entry.flag) && !fits(entry))) return 'unconfirmed';
  if (passes.some((entry) => entry.flag === 'n/a')) return 'flag-unknown';
  if (current.some((entry) => entry.result === 'not-run')) return 'not-run';
  return 'none';
}

/** The examples against the environments, in the order each was given. */
export function proofGrid(
  examples: readonly Pick<Example, 'id' | 'hash'>[],
  evidence: SliceEvidence | null,
  environments: readonly string[],
  level: FlagLevel,
): ProofRow[] {
  const entries = evidence?.entries ?? [];
  return examples.map((example) => ({
    exampleId: example.id,
    hash: example.hash,
    cells: environments.map((environment) => {
      const results = entries
        .filter((e) => e.exampleId === example.id && e.environment === environment)
        .sort((a, b) => byTime(b, a))
        .slice(0, 6);
      return { environment, state: exampleStanding(results, example.hash, level), results };
    }),
  }));
}

/** The system with the flag off in one environment, from the run's record and the person's. */
export const FlagOffSchema = z.enum(['passed', 'overridden', 'failed', 'disagree', 'none', 'not-needed']);
export type FlagOff = z.infer<typeof FlagOffSchema>;

export function flagOffStanding(
  system: readonly SystemProof[],
  environment: string,
): Exclude<FlagOff, 'not-needed'> {
  const off = system.filter((proof) => proof.environment === environment && proof.flag === 'off');
  const run = off.find((proof) => proof.kind === 'automated');
  const person = off.find((proof) => proof.kind === 'person');
  const failed = [run, person].filter((proof) => proof?.result === 'failed');
  const passed = [run, person].filter((proof) => proof?.result === 'passed');
  if (failed.length === 0) return passed.length > 0 ? 'passed' : 'none';
  if (passed.length === 0) return 'failed';
  // A run that fails and a person who says it passed: an override only when they say so, after the failure.
  if (run?.result === 'failed' && person?.override === true && person.at > run.at) return 'overridden';
  return 'disagree';
}

export const ProvedSchema = z.strictObject({
  environment: EnvironmentSchema,
  /** `n/a`: it cannot be known, and `reasons` says why. Never a guess. */
  state: z.enum(['proved', 'not-proved', 'n/a']),
  counts: z.strictObject({
    total: z.number().int().min(0),
    /** Proved, against the example as it is worded now. Those proved by an override are among them. */
    passed: z.number().int().min(0),
    /** Of `passed`: the run is failing and a person overrode it. */
    overridden: z.number().int().min(0),
    /** Failing, failed since it passed, or a run and a person disagreeing. */
    failed: z.number().int().min(0),
    /** Nothing recorded, or named by a run that did not run it. */
    none: z.number().int().min(0),
    /** Only evidence for other wording: the example changed. */
    void: z.number().int().min(0),
    /** Passing, but nobody recorded whether the flag was on. */
    flagUnknown: z.number().int().min(0),
    /** A run passes, but its test is not shown to have changed with the wording. */
    unconfirmed: z.number().int().min(0),
  }),
  /** The system with the flag off, where the flag level asks for it. */
  flagOff: FlagOffSchema,
  /** Why it is not proved, or why it cannot be known. Empty when proved. Plain sentences. */
  reasons: z.array(z.string().max(600)).max(12),
  /** Worth a look, and no bar to being proved: plain sentences. */
  pointedOut: z.array(z.string().max(600)).max(6),
});
export type Proved = z.infer<typeof ProvedSchema>;

const listed = (ids: readonly string[]): string => {
  const first = ids.slice(0, 5).join(', ');
  return ids.length > 5 ? `${first} and ${ids.length - 5} more` : first;
};

/** What to point out about the flag-off run: another commit than the newest flag-on run, or far smaller. */
function offRunNotes(evidence: SliceEvidence | null, environment: string): string[] {
  const off = (evidence?.system ?? []).find(
    (proof) => proof.environment === environment && proof.flag === 'off' && proof.kind === 'automated',
  );
  const on = newest(
    (evidence?.runs ?? []).filter((run) => run.environment === environment && run.flag === 'on'),
  );
  if (!off || !on) return [];
  const notes: string[] = [];
  if (off.commit !== undefined && on.commit !== undefined && off.commit !== on.commit) {
    notes.push(
      `The run with the flag off was of commit ${off.commit.slice(0, 7)}; the newest run with the flag on was of ${on.commit.slice(0, 7)}.`,
    );
  }
  if (off.tests !== undefined && off.tests < on.tests * SMALL_OFF_RUN_SHARE) {
    notes.push(
      `The run with the flag off held ${off.tests.toLocaleString('en')} tests, fewer than half of the ${on.tests.toLocaleString('en')} in the newest run with the flag on.`,
    );
  }
  return notes;
}

/**
 * Whether a slice is proved in one environment. Every example must stand as passed (or as
 * overridden by a person, with a reason): passing with the flag ON, against the example as it is
 * worded now, with no newer failure from a run or a person. A failure sticks until the kind that
 * failed passes again. With an all-or-nothing flag the system must also have a recorded pass with
 * the flag OFF there. With no flag at all (`none`), a pass that names no flag state proves. A
 * slice with no examples has nothing to be proved against, and the answer is `n/a` with the reason.
 */
export function provedIn(
  examples: readonly Pick<Example, 'id' | 'hash'>[],
  evidence: SliceEvidence | null,
  environment: string,
  level: FlagLevel,
): Proved {
  const counts = {
    total: examples.length,
    passed: 0,
    overridden: 0,
    failed: 0,
    none: 0,
    void: 0,
    flagUnknown: 0,
    unconfirmed: 0,
  };
  const needsOff = level === 'all-or-nothing';
  if (examples.length === 0) {
    return {
      environment,
      state: 'n/a',
      counts,
      flagOff: needsOff ? 'none' : 'not-needed',
      reasons: ['n/a: the slice has no acceptance examples, so there is nothing to prove it against.'],
      pointedOut: [],
    };
  }
  const by: Record<Exclude<ProofState, 'passed' | 'overridden'>, string[]> = {
    failed: [],
    'failed-since-passed': [],
    disagree: [],
    unconfirmed: [],
    'flag-unknown': [],
    'not-run': [],
    none: [],
    void: [],
  };
  const entries = (evidence?.entries ?? []).filter((e) => e.environment === environment);
  for (const example of examples) {
    const state = exampleStanding(
      entries.filter((e) => e.exampleId === example.id),
      example.hash,
      level,
    );
    if (state === 'passed' || state === 'overridden') {
      counts.passed += 1;
      if (state === 'overridden') counts.overridden += 1;
    } else by[state].push(example.id);
  }
  counts.failed = by.failed.length + by['failed-since-passed'].length + by.disagree.length;
  counts.none = by.none.length + by['not-run'].length;
  counts.void = by.void.length;
  counts.flagUnknown = by['flag-unknown'].length;
  counts.unconfirmed = by.unconfirmed.length;

  const reasons: string[] = [];
  const say = (ids: string[], words: string) => {
    if (ids.length > 0) reasons.push(`${words}: ${listed(ids)}.`);
  };
  say(by['failed-since-passed'], `Failed since it passed in ${environment}`);
  say(by.failed, `Failing in ${environment}`);
  say(
    by.disagree,
    `A run and a person disagree in ${environment}, and the one that failed has not passed since`,
  );
  say(by.void, 'The example changed after it was proved, so its evidence is void');
  say(
    by.unconfirmed,
    `Passing in ${environment}, but the test is not shown to have changed with the wording`,
  );
  say(
    by['flag-unknown'],
    level === 'none'
      ? `Passing in ${environment}, but not in a way that proves`
      : `Passing in ${environment}, but whether the flag was on was not said`,
  );
  say(
    [...by.none, ...by['not-run']],
    `No passing evidence in ${environment}${level === 'none' ? '' : ' with the flag on'}`,
  );
  let flagOff: FlagOff = 'not-needed';
  if (needsOff) {
    flagOff = flagOffStanding(evidence?.system ?? [], environment);
    if (flagOff === 'none')
      reasons.push(`No pass of the system with the flag off is recorded in ${environment}.`);
    if (flagOff === 'failed') reasons.push(`The system failed with the flag off in ${environment}.`);
    if (flagOff === 'disagree') {
      reasons.push(`A run and a person disagree about the system with the flag off in ${environment}.`);
    }
  }
  return {
    environment,
    state: reasons.length === 0 ? 'proved' : 'not-proved',
    counts,
    flagOff,
    reasons,
    pointedOut: needsOff ? offRunNotes(evidence, environment) : [],
  };
}
