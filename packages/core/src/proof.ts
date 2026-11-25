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

export const MAX_EVIDENCE_NOTE = 500;
export const MAX_EVIDENCE_NAME = 80;
/** One of each example, environment and flag state: more than this is not a slice anyone could prove. */
export const MAX_EVIDENCE_ENTRIES = 400;
export const MAX_EVIDENCE_HISTORY = 60;
export const MAX_EVIDENCE_RUNS = 10;
export const MAX_SYSTEM_PROOFS = 20;
export const MAX_UNKNOWN_EXAMPLES = 20;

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
};
/** A person's evidence names the person; a run's names nobody. Neither can pass for the other. */
const namedRight = (value: {
  kind: 'automated' | 'person';
  by?: string | undefined;
  commit?: string | undefined;
  runUrl?: string | undefined;
}) =>
  value.kind === 'person'
    ? value.by !== undefined && value.commit === undefined && value.runUrl === undefined
    : value.by === undefined;
const NAMED_RIGHT = { message: "a person's evidence names the person and no run; a run's names no person" };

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
  })
  .refine(namedRight, NAMED_RIGHT);
export type Evidence = z.infer<typeof EvidenceSchema>;

/**
 * A pass, or not, of the system as a whole in one environment with the slice's flag in one state.
 * What an all-or-nothing flag needs with the flag off: that nothing else broke.
 */
export const SystemProofSchema = z
  .strictObject({
    environment: EnvironmentSchema,
    flag: z.enum(['on', 'off']),
    result: z.enum(['passed', 'failed']),
    ...origin,
    /** Of a run: the tests that name none of the slice's examples, and how many of them failed. */
    tests: z.number().int().min(0).max(10_000_000).optional(),
    failed: z.number().int().min(0).max(10_000_000).optional(),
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
  /** Tags shaped like an example of this slice that are not one. */
  unknown: z.array(z.string().min(1).max(130)).max(MAX_UNKNOWN_EXAMPLES),
});
export type EvidenceRun = z.infer<typeof EvidenceRunSchema>;

/** Everything recorded as proof for one slice: what is kept on its ticket. */
export const SliceEvidenceSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  /** The newest evidence for each example, environment and flag state. */
  entries: z.array(EvidenceSchema).max(MAX_EVIDENCE_ENTRIES),
  /** The newest pass or failure of the whole system for each environment and flag state. */
  system: z.array(SystemProofSchema).max(MAX_SYSTEM_PROOFS),
  /** Evidence that newer evidence replaced, oldest first. Bounded: the oldest goes. */
  history: z.array(EvidenceSchema).max(MAX_EVIDENCE_HISTORY),
  /** The last runs reported, oldest first. */
  runs: z.array(EvidenceRunSchema).max(MAX_EVIDENCE_RUNS),
});
export type SliceEvidence = z.infer<typeof SliceEvidenceSchema>;

export const emptyEvidence = (sliceKey: string): SliceEvidence => ({
  version: 1,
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
      `There is evidence for more than ${MAX_EVIDENCE_ENTRIES} combinations of example, environment and flag state: nothing was added`,
    );
    this.name = 'EvidenceFullError';
  }
}

const entryKey = (e: Pick<Evidence, 'exampleId' | 'environment' | 'flag'>): string =>
  `${e.exampleId}\u0001${e.environment}\u0001${e.flag}`;
const systemKey = (s: Pick<SystemProof, 'environment' | 'flag'>): string => `${s.environment}\u0001${s.flag}`;

/**
 * Adds what one run, or one person, has just shown to what is held. Evidence is merged by example,
 * environment and flag state: the newest wins, and what it replaces goes to the history. Evidence
 * older than what is held is itself history. The history and the list of runs are bounded, the
 * oldest going first; the evidence in force is never dropped to make room (EvidenceFullError).
 */
export function mergeEvidence(
  held: SliceEvidence | null,
  sliceKey: string,
  incoming: { entries?: readonly Evidence[]; system?: readonly SystemProof[]; run?: EvidenceRun },
): SliceEvidence {
  const entries = new Map((held?.entries ?? []).map((entry) => [entryKey(entry), entry]));
  const history = [...(held?.history ?? [])];
  for (const entry of incoming.entries ?? []) {
    const key = entryKey(entry);
    const before = entries.get(key);
    if (before === undefined) entries.set(key, entry);
    else if (entry.at >= before.at) {
      history.push(before);
      entries.set(key, entry);
    } else history.push(entry);
  }
  if (entries.size > MAX_EVIDENCE_ENTRIES) throw new EvidenceFullError();
  const system = new Map((held?.system ?? []).map((proof) => [systemKey(proof), proof]));
  for (const proof of incoming.system ?? []) {
    const before = system.get(systemKey(proof));
    if (before === undefined || proof.at >= before.at) system.set(systemKey(proof), proof);
  }
  if (system.size > MAX_SYSTEM_PROOFS) throw new EvidenceFullError();
  const runs = [...(held?.runs ?? []), ...(incoming.run ? [incoming.run] : [])];
  return {
    version: 1,
    sliceKey,
    entries: [...entries.values()],
    system: [...system.values()],
    history: history.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-MAX_EVIDENCE_HISTORY),
    runs: runs.slice(-MAX_EVIDENCE_RUNS),
  };
}

/**
 * One example in one environment. `void`: there is evidence, but for other wording: the example
 * has changed since. `none`: nothing is recorded. `not-run`: a run named it and did not run it.
 */
export const ProofStateSchema = z.enum(['passed', 'failed', 'not-run', 'none', 'void']);
export type ProofState = z.infer<typeof ProofStateSchema>;

export const ProofCellSchema = z.strictObject({
  environment: EnvironmentSchema,
  state: ProofStateSchema,
  /** The evidence the state is read from: with the flag on where there is such, else as recorded. */
  shown: EvidenceSchema.nullable(),
  /** The other evidence in force for the cell: the other flag states. */
  others: z.array(EvidenceSchema).max(2),
});
export type ProofCell = z.infer<typeof ProofCellSchema>;

export const ProofRowSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  cells: z.array(ProofCellSchema).max(20),
});
export type ProofRow = z.infer<typeof ProofRowSchema>;

/** Which of a cell's evidence speaks for it: the feature's own proof is the one with the flag on. */
const FLAG_ORDER: readonly FlagAt[] = ['on', 'n/a', 'off'];

/** The examples against the environments, in the order each was given. */
export function proofGrid(
  examples: readonly Pick<Example, 'id' | 'hash'>[],
  evidence: SliceEvidence | null,
  environments: readonly string[],
): ProofRow[] {
  const entries = evidence?.entries ?? [];
  return examples.map((example) => ({
    exampleId: example.id,
    cells: environments.map((environment) => {
      const here = entries.filter((e) => e.exampleId === example.id && e.environment === environment);
      const current = here
        .filter((e) => e.exampleHash === example.hash)
        .sort((a, b) => FLAG_ORDER.indexOf(a.flag) - FLAG_ORDER.indexOf(b.flag));
      const [shown, ...others] = current;
      if (shown === undefined)
        return { environment, state: here.length > 0 ? 'void' : 'none', shown: null, others: [] };
      return { environment, state: shown.result, shown, others: others.slice(0, 2) };
    }),
  }));
}

export const ProvedSchema = z.strictObject({
  environment: EnvironmentSchema,
  /** `n/a`: it cannot be known, and `reasons` says why. Never a guess. */
  state: z.enum(['proved', 'not-proved', 'n/a']),
  counts: z.strictObject({
    total: z.number().int().min(0),
    /** Passing, with the flag on, against the example as it is worded now. */
    passed: z.number().int().min(0),
    failed: z.number().int().min(0),
    /** Nothing recorded, or named by a run that did not run it. */
    none: z.number().int().min(0),
    /** Only evidence for other wording: the example changed. */
    void: z.number().int().min(0),
    /** Passing, but nobody recorded whether the flag was on. */
    flagUnknown: z.number().int().min(0),
  }),
  /** The system with the flag off, where the flag level asks for it. */
  flagOff: z.enum(['passed', 'failed', 'none', 'not-needed']),
  /** Why it is not proved, or why it cannot be known. Empty when proved. Plain sentences. */
  reasons: z.array(z.string().max(600)).max(10),
});
export type Proved = z.infer<typeof ProvedSchema>;

const listed = (ids: readonly string[]): string => {
  const first = ids.slice(0, 5).join(', ');
  return ids.length > 5 ? `${first} and ${ids.length - 5} more` : first;
};

/**
 * Whether a slice is proved in one environment. Every example needs passing evidence, by a run or
 * by a person, made with the flag ON, against the example as it is worded now. With an
 * all-or-nothing flag the system must also have a recorded pass with the flag OFF there: the only
 * proof that shipping it dark breaks nothing. A slice with no examples has nothing to be proved
 * against, and the answer is `n/a` with the reason.
 */
export function provedIn(
  examples: readonly Pick<Example, 'id' | 'hash'>[],
  evidence: SliceEvidence | null,
  environment: string,
  level: FlagLevel,
): Proved {
  const counts = { total: examples.length, passed: 0, failed: 0, none: 0, void: 0, flagUnknown: 0 };
  if (examples.length === 0) {
    return {
      environment,
      state: 'n/a',
      counts,
      flagOff: level === 'all-or-nothing' ? 'none' : 'not-needed',
      reasons: ['n/a: the slice has no acceptance examples, so there is nothing to prove it against.'],
    };
  }
  const by = {
    failed: [] as string[],
    none: [] as string[],
    void: [] as string[],
    flagUnknown: [] as string[],
  };
  const entries = (evidence?.entries ?? []).filter((e) => e.environment === environment);
  for (const example of examples) {
    const here = entries.filter((e) => e.exampleId === example.id);
    const current = here.filter((e) => e.exampleHash === example.hash);
    const on = current.find((e) => e.flag === 'on');
    if (on?.result === 'passed') counts.passed += 1;
    else if (on?.result === 'failed') by.failed.push(example.id);
    else if (current.some((e) => e.flag === 'n/a' && e.result === 'passed')) by.flagUnknown.push(example.id);
    else if (current.some((e) => e.flag === 'n/a' && e.result === 'failed')) by.failed.push(example.id);
    else if (current.length === 0 && here.length > 0) by.void.push(example.id);
    else by.none.push(example.id);
  }
  counts.failed = by.failed.length;
  counts.none = by.none.length;
  counts.void = by.void.length;
  counts.flagUnknown = by.flagUnknown.length;

  const reasons: string[] = [];
  if (by.failed.length > 0) reasons.push(`Failing in ${environment}: ${listed(by.failed)}.`);
  if (by.void.length > 0) {
    reasons.push(`The example changed after it was proved, so its evidence is void: ${listed(by.void)}.`);
  }
  if (by.none.length > 0)
    reasons.push(`No passing evidence in ${environment} with the flag on: ${listed(by.none)}.`);
  if (by.flagUnknown.length > 0) {
    reasons.push(
      `Passing in ${environment}, but whether the flag was on was not recorded: ${listed(by.flagUnknown)}.`,
    );
  }
  let flagOff: Proved['flagOff'] = 'not-needed';
  if (level === 'all-or-nothing') {
    const off = (evidence?.system ?? []).find((s) => s.environment === environment && s.flag === 'off');
    flagOff = off === undefined ? 'none' : off.result;
    if (flagOff === 'none') {
      reasons.push(`No pass of the system with the flag off is recorded in ${environment}.`);
    } else if (flagOff === 'failed') {
      reasons.push(`The system failed with the flag off in ${environment}.`);
    }
  }
  return { environment, state: reasons.length === 0 ? 'proved' : 'not-proved', counts, flagOff, reasons };
}
