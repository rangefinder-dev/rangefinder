import type { Plan, Slice } from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import {
  type AcceptanceChange,
  acceptanceChanges,
  acceptanceFinding,
  acceptanceLabelled,
} from './acceptance-changed.js';
import { type Classification, classifyDiff } from './classify.js';
import { parseDiff } from './diff.js';
import {
  type DisprovedFinding,
  type DisproveOptions,
  type DisprovePass,
  disproveFindings,
} from './disprove.js';
import { newMarker } from './fence.js';
import {
  type AlreadyThereFinding,
  type ExampleNote,
  type Finding,
  MAX_ALREADY_THERE,
  MAX_FINDINGS,
  parseReviewAnswer,
  rankFindings,
  withIds,
} from './findings.js';
import { buildReviewPrompt, type GuidanceFile } from './prompt.js';
import type { ReviewRoute } from './route.js';
import { type RulesEdited, rulesEditedIn } from './rules-edited.js';
import { type LensPick, selectedLensNames, selectLenses } from './select.js';
import { suppressionFindings, suppressionsIn } from './suppressions-added.js';
import {
  type ExampleCoverage,
  type HardRuleFinding,
  hardRuleFindings,
  matchExampleCoverage,
} from './test-matrix.js';
import { type TestChange, testsChangedIn } from './tests-changed.js';

/**
 * The review of one change. The deterministic part (parse, classify, test matrix, lens pick) always
 * runs and needs nothing but the diff. The model pass adds ranked findings when an agent is available;
 * when it is not, or it fails, or it answers badly, the result says so and the rest stands on its own.
 *
 * A review points things out. Nothing in its result approves, blocks, merges or moves anything, and
 * no field exists that could be read that way.
 */

/** The same shape as ModelPass in `@rangefinder-dev/plan`. */
export type ModelPass = { status: 'ran' } | { status: 'skipped' | 'failed'; reason: string };

export interface PullRequest {
  title: string;
  body?: string | null | undefined;
  number?: number | null | undefined;
  /** The commit under review. Recorded in the rendered comments so a later run can tell them stale. */
  headSha?: string | null | undefined;
}

export interface ReviewInput {
  /** A unified diff, as `git diff` or the code host gives it. */
  diff: string;
  pullRequest: PullRequest;
  /** The slice the change belongs to, when known. */
  slice?: Slice | undefined;
  /** The plan people agreed for that slice, when there is one. */
  plan?: Plan | undefined;
  guidance?: readonly GuidanceFile[] | undefined;
  /** Null when no agent is configured: the deterministic part still runs. */
  agent: AgentRuntime | null;
  /**
   * What the review asks of people, by the tier of the task the change belongs to: worked out
   * by whoever knows the tracker (`routeForReview`). Left out, the result says nothing of it.
   */
  route?: ReviewRoute | undefined;
  /**
   * The disproving pass (disprove.ts): one more model call for each finding, up to its cap. Left
   * out, it does not run. Whoever knows the configuration switches it on.
   */
  disprove?: DisproveOptions | undefined;
  /** Reads the new version of a file of the change, for the disproving pass. Null when it cannot. */
  readFile?: ((path: string) => Promise<string | null>) | undefined;
  /**
   * The lint and config files the change edits, as they stood before it (`rulesEditedBy` says
   * which). The model judges by these. Guidance files are in `guidance`, read at the base already.
   */
  rulesBefore?: readonly GuidanceFile[] | undefined;
  /**
   * What the slice's specification says is out of scope. Null: whoever asked looked and there is
   * no specification, and the review says so once. Left out: nothing is said either way.
   */
  specification?: ReviewSpecification | null | undefined;
  /**
   * Which slice the change was tied to and why, in one sentence written by whoever tied it: shown
   * so that a wrong tie (the author's text happened to name another slice first) can be seen.
   */
  sliceTie?: string | undefined;
  /**
   * Which version of the repo's guidance `guidance` holds: as it stood where the pull request
   * left its base ("merge-base"), or as it stands on the base branch now. Left out, nothing is
   * claimed of it.
   */
  guidanceAt?: 'merge-base' | 'base-branch' | undefined;
}

/** The part of a slice's specification the review holds a change against, beside the examples. */
export interface ReviewSpecification {
  outOfScope: readonly { id: string; text: string; why?: string | undefined }[];
}

/** What the review was held against: a specification, or none. */
export type SpecificationUse = { status: 'used'; outOfScope: number; examples: number } | { status: 'none' };

export interface ReviewResult {
  version: 1;
  pullRequest: { title: string; number: number | null; headSha: string | null };
  sliceKey: string | null;
  diff: { files: number; additions: number; deletions: number; truncated: boolean };
  /** The pre-scan: file groups, test matrix and attention signals. */
  classification: Classification;
  lenses: LensPick[];
  /** Found by rule, with no model: today, tests with no assertion. */
  hardRules: HardRuleFinding[];
  /** Which examples of the slice a changed test names. Null without a slice. */
  exampleCoverage: ExampleCoverage | null;
  /**
   * Findings, most severe first: the model's, and the ones the rules raise (an acceptance test
   * changed). Without a model pass only the rules' are here.
   */
  findings: Finding[];
  /** The model's reading of which examples the changed tests check. */
  exampleNotes: ExampleNote[];
  modelPass: ModelPass;
  /** What had to be cut, dropped or ignored along the way. Shown to the person, never hidden. */
  problems: string[];
  /**
   * Who is asked to look, by the risk tier of the task: low, medium or high, or that the change
   * could not be tied to a task. Advice: nothing in it blocks or asks anybody for a review.
   */
  route?: ReviewRoute;
  /** Findings the disproving pass showed to be wrong, with why. Only present when that pass ran. */
  disproved?: DisprovedFinding[];
  /** How many calls the disproving pass made, and its cap. Only present when it ran. */
  disprovePass?: DisprovePass;
  /** Raised about code that was already so before the change. Not findings; present when there are any. */
  alreadyThere?: AlreadyThereFinding[];
  /** By rule: the guidance, lint and config files this change edits. Present when it edits any. */
  rulesEdited?: RulesEdited[];
  /**
   * The lint and config files among them whose earlier version was not given to the review: the
   * change was not judged by those as they stood before it, and nothing says it was.
   */
  rulesUnread?: string[];
  /** Of the guidance files the change edits, those it adds: there was no earlier version of them. */
  rulesNew?: string[];
  /** Whether the change was held against a specification. Left out when the caller did not say. */
  specification?: SpecificationUse;
  /** Which slice the change was tied to, and why. Left out when the caller did not say. */
  sliceTie?: string;
  /** Which version of the guidance the review was given. Left out when the caller did not say. */
  guidanceAt?: 'merge-base' | 'base-branch';
  /**
   * By rule, no model: tests that look changed so that they pass (tests-changed.ts). Present when
   * there are any. Each is worded as what it looks like, and asks to be told if it is not so.
   */
  testsChanged?: TestChange[];
  /**
   * How many of each list are not in it: a list here holds a bounded number, and what is past
   * the bound is counted and said, never dropped in silence. Present when anything was cut.
   */
  notShown?: NotShown;
}

/** For each list that was cut, how many it holds beyond those listed. */
export interface NotShown {
  disproved?: number;
  alreadyThere?: number;
  testsChanged?: number;
  rulesEdited?: number;
}

function notShownOf(counts: Record<keyof NotShown, number>): { notShown?: NotShown } {
  const cut = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0)) as NotShown;
  return Object.keys(cut).length > 0 ? { notShown: cut } : {};
}

export const MAX_TITLE_CHARS = 300;
export const MAX_BODY_CHARS = 20_000;
const MAX_REASON_CHARS = 200;
export const MAX_SLICE_TIE_CHARS = 400;
/** Out-of-scope lines given to the model. A specification holds few. */
export const MAX_OUT_OF_SCOPE_LINES = 50;

export async function reviewDiff(input: ReviewInput): Promise<ReviewResult> {
  const problems: string[] = [];
  const pullRequest = {
    title: text(input.pullRequest?.title).slice(0, MAX_TITLE_CHARS),
    body: text(input.pullRequest?.body).slice(0, MAX_BODY_CHARS),
  };
  const number = input.pullRequest?.number;
  const headSha = input.pullRequest?.headSha;

  const parsed = parseDiff(input.diff);
  if (parsed.truncated) problems.push('The diff was too large to read whole. Part of it was not reviewed.');

  const slice = input.slice;
  let plan = input.plan;
  if (plan && slice && plan.sliceKey !== slice.key) {
    problems.push('The plan supplied is for a different slice and was not used.');
    plan = undefined;
  }
  const guidance = input.guidance ?? [];

  const classification = classifyDiff(parsed.files, pullRequest);
  const lenses = selectLenses({
    classification,
    pullRequest,
    guidanceCount: guidance.length,
    hasSlice: Boolean(slice),
    hasPlan: Boolean(plan),
  });
  const exampleIds = slice ? slice.examples.map((e) => e.id) : [];
  const exampleCoverage = slice ? matchExampleCoverage(exampleIds, classification.testMatrix) : null;

  const rules = rulesEditedIn(parsed.files);
  const rulesEdited = rules.rules;
  const tests = testsChangedIn(parsed.files);
  // An acceptance test changed is a finding in itself: a changed test that names an example of the
  // slice, found by rule. The labelled ones are listed first among the tests changed.
  const acceptance: AcceptanceChange[] = slice ? acceptanceChanges(tests.changes, exampleIds) : [];
  const acceptanceSet = new Set(acceptance.map((a) => a.change));
  const changedTests = [
    ...acceptance.map(acceptanceLabelled),
    ...tests.changes
      .filter((change) => !acceptanceSet.has(change))
      .map(({ testName: _name, ...rest }) => rest),
  ];
  if (slice && tests.total > tests.changes.length) {
    problems.push(
      `${tests.total - tests.changes.length} more changed tests were past the ${tests.changes.length} listed, and were not checked for naming an example of the slice (an acceptance test).`,
    );
  }
  // A changed test the diff does not name (its title is out of the hunk or too far above, or it is a
  // snapshot): whether it is an acceptance test is not known, and is said so, not silently passed over.
  if (slice) {
    const unnamed = tests.changes.filter((change) => change.testName === undefined).length;
    if (unnamed > 0) {
      problems.push(
        `${unnamed} changed ${unnamed === 1 ? 'test' : 'tests'} could not be named from the diff, so whether ${unnamed === 1 ? 'it is an acceptance test' : 'they are acceptance tests'} is not known.`,
      );
    }
  }
  // A rule switched off in the change (a lint ignore, a type-check ignore): found by rule too.
  const suppressed = suppressionsIn(parsed.files);
  if (suppressed.total > suppressed.found.length) {
    problems.push(
      `${suppressed.total - suppressed.found.length} more rules switched off in the change were past the ${suppressed.found.length} listed.`,
    );
  }
  const ruleFindings = [
    ...acceptance.map((one) => acceptanceFinding(one, input.route?.tier ?? null)),
    ...suppressionFindings(suppressed.found, input.route?.tier ?? null),
  ];
  /** The rule findings and the model's, ranked together and numbered afresh. What is past the cap is said. */
  const withRuleFindings = (model: readonly Finding[]): Finding[] => {
    if (ruleFindings.length === 0) return [...model];
    const ranked = rankFindings([...ruleFindings, ...model.map(({ id: _id, ...rest }) => rest)]);
    if (ranked.length > MAX_FINDINGS) {
      problems.push(
        `${ranked.length - MAX_FINDINGS} findings past the ${MAX_FINDINGS} most serious were not kept.`,
      );
    }
    return withIds(ranked.slice(0, MAX_FINDINGS));
  };
  const given = new Set((input.rulesBefore ?? []).map((g) => g.name));
  const rulesUnread = rulesEdited
    .filter((r) => r.kind === 'lint or config' && !given.has(r.file))
    .map((r) => r.file);
  const addedFiles = new Set(parsed.files.filter((f) => f.status === 'added').map((f) => f.path));
  const rulesNew = rulesEdited
    .filter((r) => r.kind === 'guidance' && addedFiles.has(r.file))
    .map((r) => r.file);
  const cutByRule = {
    testsChanged: tests.total - changedTests.length,
    rulesEdited: rules.total - rulesEdited.length,
  };
  const everyOutOfScope = input.specification?.outOfScope ?? [];
  const outOfScope = everyOutOfScope.slice(0, MAX_OUT_OF_SCOPE_LINES);
  if (everyOutOfScope.length > outOfScope.length) {
    problems.push(
      `The specification has ${everyOutOfScope.length} out-of-scope lines; only the first ${MAX_OUT_OF_SCOPE_LINES} were given to the model.`,
    );
  }
  const specification: SpecificationUse | undefined =
    input.specification === undefined
      ? undefined
      : input.specification === null
        ? { status: 'none' }
        : { status: 'used', outOfScope: outOfScope.length, examples: slice ? slice.examples.length : 0 };
  const base = {
    version: 1 as const,
    pullRequest: {
      title: pullRequest.title,
      number: typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null,
      headSha:
        typeof headSha === 'string' && /^[0-9a-f]{7,64}$/i.test(headSha) ? headSha.toLowerCase() : null,
    },
    sliceKey: slice ? slice.key : null,
    diff: {
      files: parsed.files.length,
      additions: parsed.files.reduce((sum, f) => sum + f.additions, 0),
      deletions: parsed.files.reduce((sum, f) => sum + f.deletions, 0),
      truncated: parsed.truncated,
    },
    classification,
    lenses,
    hardRules: hardRuleFindings(classification.testMatrix),
    exampleCoverage,
    ...(input.route ? { route: input.route } : {}),
    ...(rulesEdited.length > 0 ? { rulesEdited } : {}),
    ...(rulesUnread.length > 0 ? { rulesUnread } : {}),
    ...(rulesNew.length > 0 ? { rulesNew } : {}),
    ...(input.guidanceAt ? { guidanceAt: input.guidanceAt } : {}),
    ...(specification ? { specification } : {}),
    ...(typeof input.sliceTie === 'string' && input.sliceTie.trim() !== ''
      ? { sliceTie: input.sliceTie.replace(/\s+/g, ' ').trim().slice(0, MAX_SLICE_TIE_CHARS) }
      : {}),
    ...(changedTests.length > 0 ? { testsChanged: changedTests } : {}),
  };
  const without = (modelPass: ModelPass): ReviewResult => ({
    ...base,
    findings: withRuleFindings([]),
    exampleNotes: [],
    modelPass,
    problems,
    ...notShownOf({ disproved: 0, alreadyThere: 0, ...cutByRule }),
  });

  if (parsed.files.length === 0)
    return without({ status: 'skipped', reason: 'The diff has no changes in it.' });
  if (!input.agent) return without({ status: 'skipped', reason: 'No agent is configured.' });

  // Made here and used for both the fences and the answer: see ParseContext.marker.
  const marker = newMarker();
  let answer: string;
  try {
    const prompt = buildReviewPrompt({
      classification,
      lenses,
      pullRequest,
      slice,
      plan,
      guidance,
      exampleCoverage,
      truncated: parsed.truncated,
      marker,
      rulesEdited,
      rulesBefore: input.rulesBefore,
      rulesUnread,
      outOfScope,
    });
    answer = (await input.agent.run({ prompt })).text;
  } catch (error) {
    // Whatever went wrong with the agent, the deterministic result is still worth having. Only a
    // port's own short cause is repeated; any other error's message could hold anything.
    const why =
      error instanceof PortUnavailableError
        ? error.cause instanceof Error
          ? error.cause.message.replace(/\s+/g, ' ').slice(0, MAX_REASON_CHARS)
          : 'no reason given'
        : 'it failed unexpectedly';
    return without({ status: 'failed', reason: `The agent could not be run: ${why}` });
  }

  const read = parseReviewAnswer(answer, {
    files: parsed.files,
    lenses: selectedLensNames(lenses),
    exampleIds,
    planTaskIds: plan ? plan.tasks.map((t) => t.id) : [],
    outOfScope,
    marker,
  });
  if (!read.ok) return without({ status: 'failed', reason: read.reason });
  problems.push(...read.problems);
  if (input.disprove?.enabled) {
    const checked = await disproveFindings({
      findings: read.findings,
      files: parsed.files,
      agent: input.disprove.agent ?? input.agent,
      differentModel: input.disprove.agent !== undefined,
      cap: input.disprove.cap,
      readFile: input.readFile,
    });
    problems.push(...checked.problems);
    const already = [...read.alreadyThere, ...checked.alreadyThere].slice(0, MAX_ALREADY_THERE);
    const alreadyTotal = read.alreadyThereTotal + checked.alreadyThereTotal;
    return {
      ...base,
      findings: withRuleFindings(checked.findings),
      exampleNotes: read.examples,
      modelPass: { status: 'ran' },
      problems,
      disproved: checked.disproved,
      disprovePass: checked.pass,
      ...(already.length > 0 ? { alreadyThere: already } : {}),
      ...notShownOf({
        disproved: checked.disprovedTotal - checked.disproved.length,
        alreadyThere: alreadyTotal - already.length,
        ...cutByRule,
      }),
    };
  }
  return {
    ...base,
    findings: withRuleFindings(read.findings),
    exampleNotes: read.examples,
    modelPass: { status: 'ran' },
    problems,
    ...(read.alreadyThere.length > 0 ? { alreadyThere: read.alreadyThere } : {}),
    ...notShownOf({
      disproved: 0,
      alreadyThere: read.alreadyThereTotal - read.alreadyThere.length,
      ...cutByRule,
    }),
  };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
