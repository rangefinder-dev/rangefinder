import { namesExampleId } from './example-tag.js';
import { isGuidanceFile } from './guidance-files.js';
import {
  type Plan,
  type PlanFinding,
  type PlanIntroduction,
  REVIEW_BY_TIER,
  type ReviewRoute,
  taskTier,
} from './plan.js';
import type { Slice } from './slice.js';
import { hasVisibleCharacter } from './visible.js';

/** A task that names a contract test: in its title, what it changes or how it is verified. */
const CONTRACT_TEST = /\bcontract[ -]tests?\b/i;

export interface PlanRulesResult {
  findings: PlanFinding[];
  /** Who must review each task. Empty when the plan cannot be judged at all. */
  routes: ReviewRoute[];
}

/**
 * A task that names more files than this is flagged as possibly too large to review in one sitting.
 * A rough signal and no more: the book's question is "is any task too large to review in one sitting",
 * which only a person can answer. The finding says what it counted and asks to be told if it is fine.
 */
export const TASK_FILES_SIGNAL = 15;

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
/** A report is read by a person; past this it stops being one. */
const MAX_FINDINGS = 200;
const KIND_WORDS: Record<PlanIntroduction['kind'], { a: string; the: string }> = {
  dependency: { a: 'a dependency', the: 'The dependency' },
  screen: { a: 'a screen', the: 'The screen' },
  endpoint: { a: 'an endpoint', the: 'The endpoint' },
  pattern: { a: 'a pattern', the: 'The pattern' },
  other: { a: 'something new,', the: 'The addition' },
};

/**
 * Text from the plan or the tracker, made safe to print: one line, no control characters, and cut to
 * a length that cannot flood a report or forge a line in it.
 */
export function brief(text: string, max = 120): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * The checks that need no judgement: does the plan cover the slice's examples and nothing more,
 * was it written against their current wording, does it stay dark, and who must review what.
 * Pure: the same slice and plan always give the same answer.
 */
export function checkPlanRules(slice: Slice, plan: Plan): PlanRulesResult {
  const sliceKey = brief(slice.key, 60);
  if (plan.sliceKey !== slice.key) {
    return {
      findings: [
        {
          code: 'wrong_slice',
          severity: 'high',
          message: `This plan is for ${brief(plan.sliceKey, 60)}, not ${sliceKey}.`,
        },
      ],
      routes: [],
    };
  }

  const findings: PlanFinding[] = [];
  const said = new Set<string>();
  /** The same thing is only worth saying once. */
  const add = (finding: PlanFinding) => {
    const id = `${finding.code}\u0001${finding.message}`;
    if (said.has(id)) return;
    said.add(id);
    findings.push(finding);
  };
  const known = new Map(slice.examples.map((e) => [e.id, e]));
  const name = (id: string) => brief(id, 60);
  const task = (t: { id: string; title: string }) => `Task ${t.id} ("${brief(t.title, 80)}")`;

  if (slice.examples.length === 0) {
    add({
      code: 'slice_has_no_examples',
      severity: 'high',
      message: `${sliceKey} has no agreed examples, so there is nothing to check a plan against. Specify the slice first.`,
    });
  }

  // Written against today's examples, in today's wording?
  const writtenAgainst = new Map(plan.examples.map((e) => [e.id, e.hash]));
  for (const example of slice.examples) {
    const hash = writtenAgainst.get(example.id);
    if (hash === undefined) {
      add({
        code: 'stale_plan',
        severity: 'high',
        message: `Example ${name(example.id)} is not among those this plan says it was written against. Re-plan against the current examples.`,
        exampleId: example.id,
      });
    } else if (hash !== example.hash) {
      add({
        code: 'stale_plan',
        severity: 'high',
        message: `Example ${name(example.id)} has been reworded since this plan was written. Re-plan against the current wording.`,
        exampleId: example.id,
      });
    }
  }
  for (const written of plan.examples) {
    if (!known.has(written.id)) {
      add({
        code: 'stale_plan',
        severity: 'high',
        message: `This plan was written against example ${name(written.id)}, which the slice no longer has. Re-plan against the current examples.`,
      });
    }
  }

  // Every example served, every task serving one.
  const served = new Set<string>();
  for (const t of plan.tasks) {
    for (const id of t.examples) {
      if (known.has(id)) served.add(id);
      else
        add({
          code: 'unknown_example',
          severity: 'high',
          message: `${task(t)} points at example ${name(id)}, which the slice does not have.`,
          taskId: t.id,
        });
    }
  }
  for (const example of slice.examples) {
    if (!served.has(example.id)) {
      add({
        code: 'example_not_covered',
        severity: 'high',
        message: `No task serves example ${name(example.id)} ("${brief(example.when, 80)}").`,
        exampleId: example.id,
      });
    }
  }
  for (const t of plan.tasks) {
    if (!t.examples.some((id) => known.has(id))) {
      add({
        code: 'task_serves_no_example',
        severity: 'high',
        message: `${task(t)} serves no example. Is it something the slice asked for?`,
        taskId: t.id,
      });
    }
  }

  // Anything new must be asked for.
  for (const item of plan.introduces) {
    const words = KIND_WORDS[item.kind];
    if (!item.examples.some((id) => known.has(id))) {
      add({
        code: 'unrequested_addition',
        severity: 'high',
        message: `The plan introduces ${words.a} "${brief(item.name, 80)}" that serves no example.`,
      });
      continue;
    }
    for (const id of item.examples) {
      if (!known.has(id)) {
        add({
          code: 'unknown_example',
          severity: 'high',
          message: `${words.the} "${brief(item.name, 80)}" points at example ${name(id)}, which the slice does not have.`,
        });
      }
    }
  }

  // The plan must hang together.
  const ids = new Set<string>();
  for (const t of plan.tasks) {
    if (ids.has(t.id))
      add({
        code: 'duplicate_task',
        severity: 'high',
        message: `Two tasks share the id ${t.id}.`,
        taskId: t.id,
      });
    ids.add(t.id);
  }
  for (const contract of plan.interfaces) {
    for (const id of contract.between) {
      if (!ids.has(id)) {
        add({
          code: 'unknown_task',
          severity: 'medium',
          message: `The interface "${brief(contract.name, 80)}" names task ${id}, which the plan does not have.`,
        });
      }
    }
  }

  // Tasks in more than one repo proceed apart, so the interface between them is agreed first, and
  // each side has a contract test against it. Both are asked for, as advice.
  const repoOf = new Map(plan.tasks.map((t) => [t.id, t.repo]));
  const repos = [...new Set(plan.tasks.map((t) => t.repo))];
  if (repos.length > 1) {
    const across = plan.interfaces.filter(
      (contract) => new Set(contract.between.flatMap((id) => repoOf.get(id) ?? [])).size > 1,
    );
    if (across.length === 0) {
      add({
        code: 'no_agreed_interface',
        severity: 'medium',
        message: `The tasks are in ${repos.length} repos (${repos
          .slice(0, 4)
          .map((repo) => brief(repo, 60))
          .join(
            ', ',
          )}${repos.length > 4 ? ' and others' : ''}) and no interface between them is agreed. Agree the interface first, under "interfaces", naming the tasks on each side, so the repos can proceed apart. This is advice: you decide.`,
      });
    } else if (!plan.tasks.some((t) => CONTRACT_TEST.test(`${t.title} ${t.changes} ${t.verify ?? ''}`))) {
      add({
        code: 'no_contract_test',
        severity: 'medium',
        message: `The interface "${brief(across[0]?.name ?? '', 80)}" is agreed between repos, but no task writes or runs a contract test against it. A contract test on each side is what lets the repos proceed apart and still fit together: say which task has one. This is advice: you decide.`,
      });
    }
  }

  // Dark until released.
  if (plan.flag === null) {
    add({
      code: 'no_flag',
      severity: 'high',
      message: 'No feature flag is named, so nothing keeps this slice dark until it is released.',
    });
  }
  for (const t of plan.tasks) {
    if (!t.mergesDark) {
      add({
        code: 'not_dark',
        severity: 'medium',
        message: `${task(t)} cannot merge dark. It will be visible as soon as it deploys.`,
        taskId: t.id,
      });
    }
  }

  // The book's plan check asks whether any task is too large to review in one sitting. The question
  // about a task to remove the flag is left to the model pass: this app raises the removal task in Learn,
  // once the slice is established, so a rule on every plan without one would be noise.
  for (const t of plan.tasks) {
    const count = (t.files ?? []).length;
    if (count > TASK_FILES_SIGNAL) {
      add({
        code: 'task_too_large',
        severity: 'medium',
        message: `${task(t)} names ${count} files. A task is a technical piece that can be reviewed and deployed by itself, and one that names more than ${TASK_FILES_SIGNAL} files may be too large to review in one sitting. Could it be split? Say if it is fine as it is. This is advice: you decide.`,
        taskId: t.id,
      });
    }
  }

  // Risk: three tiers, each with its reason; stored data said, with the way back.
  for (const t of plan.tasks) {
    const tier = taskTier(t);
    if (tier.mapped) {
      add({
        code: 'no_risk_tier',
        severity: 'medium',
        message: `${task(t)} gives no risk tier. It is read as ${tier.tier}, ${
          tier.from.length > 0
            ? `from what it says it touches (${tier.from.join(', ')})`
            : 'because it says it touches nothing risky'
        }. Say low, medium or high, and why.`,
        taskId: t.id,
      });
    } else if (tier.reason === null) {
      add({
        code: 'no_risk_reason',
        severity: 'medium',
        message: `${task(t)} says its risk is ${tier.tier} and gives no reason. Say why in a line.`,
        taskId: t.id,
      });
    }
    const looks = storedDataFiles(t.files ?? []);
    if (looks.length > 0 && t.storedData?.changes !== true) {
      add({
        code: 'stored_data_not_said',
        severity: 'medium',
        message: `${task(t)} looks like it changes stored data, because it names the file ${brief(looks[0] ?? '', 120)}, and it does not say so. Say what changes and how it is rolled back, or say that it does not change stored data.`,
        taskId: t.id,
      });
    }
    if (t.storedData?.changes === true && !hasVisibleCharacter(t.storedData.rollback)) {
      add({
        code: 'stored_data_no_rollback',
        severity: 'medium',
        message: `${task(t)} changes stored data and does not say how the change is rolled back.`,
        taskId: t.id,
      });
    }
    // Advice, worded as what it looks like and why, with the plan's own reason beside it: the person decides.
    const signals = tier.tier === 'low' && !tier.mapped ? riskSignals(t) : [];
    if (signals.length > 0) {
      add({
        code: 'low_risk_questioned',
        severity: 'medium',
        message: `${task(t)} says its risk is low, and it looks like it ${signals.join(', and ')}. Low means the automated review with a person sampling. ${
          tier.reason === null ? 'It gives no reason.' : `Its reason: "${brief(tier.reason, 200)}"`
        } Say if it is not so. This is advice: you decide.`,
        taskId: t.id,
      });
    }
  }
  if (plan.tasks.length > 0 && plan.tasks.every((t) => taskTier(t).tier === 'low')) {
    add({
      code: 'all_low_risk',
      severity: 'medium',
      message:
        'Every task in this plan is low risk, so no person is asked to read any of it: the automated review, with a person sampling. Is that right for the whole slice?',
    });
  }

  // Standing guidance is always high. A tier is set by a person, and a plan only suggests one.
  for (const t of plan.tasks) {
    const guidance = (t.files ?? []).find((file) => isGuidanceFile(file));
    if (guidance !== undefined && taskTier(t).tier !== 'high') {
      add({
        code: 'guidance_not_high',
        severity: 'medium',
        message: `${task(t)} changes standing guidance (${brief(guidance, 120)}), and a change to standing guidance is always high tier, however small: it changes the rules every later change is judged by. The plan says ${taskTier(t).tier}. A person sets the tier when the plan is approved, and this tier is a suggestion. This is advice: you decide.`,
        taskId: t.id,
      });
    }
  }

  // Acceptance tests are fixed. A plan that says it will change one is the plan to stop.
  for (const t of plan.tasks) {
    const why = changesAcceptanceTest(
      t,
      slice.examples.map((e) => e.id),
    );
    if (why !== undefined) {
      add({
        code: 'changes_acceptance_test',
        severity: 'medium',
        message: `${task(t)} looks like it changes an acceptance test, ${why}. The acceptance tests are fixed: the builder may not change, skip or loosen them. If one has to change, a person changes it first, with its example. Say if it is not so. This is advice: you decide.`,
        taskId: t.id,
      });
    }
  }

  for (const question of plan.openQuestions) {
    add({
      code: 'open_question',
      severity: 'medium',
      message: `Open question for the product owner: ${brief(question, 300)}`,
    });
  }

  // Stable: most severe first, then the order found.
  const ordered = findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) => SEVERITY_ORDER[a.finding.severity] - SEVERITY_ORDER[b.finding.severity] || a.index - b.index,
    )
    .map(({ finding }) => finding);
  if (ordered.length > MAX_FINDINGS) {
    const dropped = ordered.length - MAX_FINDINGS;
    ordered.length = MAX_FINDINGS;
    ordered.push({
      code: 'too_many_findings',
      severity: 'high',
      message: `${dropped} more findings are not shown. A plan with this many problems needs rewriting, not reviewing.`,
    });
  }

  // One route per task id: two tasks sharing an id are already reported above.
  const routed = new Set<string>();
  const routes = plan.tasks.filter((t) => !routed.has(t.id) && routed.add(t.id)).map(routeFor);
  return { findings: ordered, routes };
}

/**
 * Words that say a task will alter a test that already exists: a verb that changes it, then
 * (within a few words) an "existing", "current", "failing", "old" or "acceptance" test. A plain
 * "add tests" is not one: new tests are what a plan should have.
 */
const CHANGES_A_TEST =
  /\b(?:chang(?:e|es|ed|ing)|updat(?:e|es|ed|ing)|edit(?:s|ed|ing)?|rewrit(?:e|es|ing)|rewrote|adjust(?:s|ed|ing)?|loosen(?:s|ed|ing)?|relax(?:es|ed|ing)?|weaken(?:s|ed|ing)?|skip(?:s|ped|ping)?|disabl(?:e|es|ed|ing)|delet(?:e|es|ed|ing)|remov(?:e|es|ed|ing)|drop(?:s|ped|ping)?|fix(?:es|ed|ing)?)\b(?:\s+[\w'-]+){0,3}?\s+(?:existing|current|failing|broken|old|acceptance|end-to-end|e2e)(?:\s+[\w'-]+){0,2}?\s+tests?\b/i;

/**
 * Whether a task looks like it changes an acceptance test, and why it looks so: it says it
 * changes an existing test, or it names a file whose path carries one of the slice's example ids
 * (a test written for an example). What it looks like, not a fact: the finding says why, and asks
 * to be told if it is not so.
 */
function changesAcceptanceTest(t: Plan['tasks'][number], exampleIds: readonly string[]): string | undefined {
  const words = CHANGES_A_TEST.exec(`${t.title}\n${t.changes}`)?.[0];
  if (words !== undefined) return `because it says "${brief(words, 80)}"`;
  for (const file of t.files ?? []) {
    const path = slashed(file);
    if (DOCUMENTATION.test(path) || !/(?:^|[/._-])(?:tests?|spec|specs|e2e)(?:[/._-]|$)/i.test(path))
      continue;
    const named = exampleIds.find((id) => namesExampleId(path.toLowerCase(), id.toLowerCase()));
    if (named !== undefined)
      return `because it names the test file ${brief(path, 120)}, which carries the id of example ${brief(named, 60)}`;
  }
  return undefined;
}

/** Review by tier: what the tier asks of people, with the plan's reason and whether the tier was read, not stated. */
function routeFor(task: Plan['tasks'][number]): ReviewRoute {
  const tier = taskTier(task);
  return {
    taskId: task.id,
    risk: tier.tier,
    reasons: tier.from,
    review: REVIEW_BY_TIER[tier.tier],
    reason: tier.reason,
    mapped: tier.mapped,
  };
}

/**
 * A path that looks like a change to stored data: a migrations directory (the signal the review
 * of a pull request goes by, `STORED_DATA_DIR`), or a schema file of a database.
 */
export const STORED_DATA_DIR = /(^|\/)(?:migrations?|alembic|flyway)\//i;
const SCHEMA_FILE = /(^|\/)schema\.(?:sql|prisma|rb)$|(^|\/)structure\.sql$/i;
/** Documentation: a page about migrations is not a migration, and a note about security changes none. */
const DOCUMENTATION = /(^|\/)(?:docs?|documentation)\/|\.(?:md|mdx|txt|rst|adoc)$/i;
const slashed = (file: string): string => file.replace(/\\/g, '/');

/** Those of the paths that look like a change to stored data, in the order given. Documentation never does. */
export function storedDataFiles(files: readonly string[]): string[] {
  return files.filter((file) => {
    const path = slashed(file);
    return !DOCUMENTATION.test(path) && (STORED_DATA_DIR.test(path) || SCHEMA_FILE.test(path));
  });
}

// Whole words only: "authors" is not authentication, and "signing" is not a sign-in.
const AUTH_WORDS =
  /\b(?:authenticat(?:e|es|ed|ing|ion)|authori[sz](?:e|es|ed|ing|ation)|log[- ]?in|sign[- ]?in|passwords?|credentials?|permissions?|access control|rbac|acl)\b/i;
const PAYMENT_WORDS = /\b(?:payments?|billing|refunds?|invoices?|card numbers?|direct debit)\b/i;
// Deleting is deleting data only when it says what: rows, records, a table, or what is older than something.
const DELETE_WORDS = [
  /\b(?:delet(?:e|es|ed|ing|ion)|purg(?:e|es|ed|ing)|eras(?:e|es|ed|ing)|truncat(?:e|es|ed|ing))\b[^.\n]{0,60}?\bolder than\b/i,
  /\b(?:delet(?:e|es|ed|ing|ion)|purg(?:e|es|ed|ing)|eras(?:e|es|ed|ing)|truncat(?:e|es|ed|ing))\b(?: \w+){0,3}? (?:data|rows?|records?|tables?|columns?|databases?)\b/i,
  /\bdrops? (?:the |a )?(?:table|column|index|database)\b/i,
];
// A whole segment of the path, or a file's name before its extension: never a part of a word.
const AUTH_NAMES = new Set([
  'auth',
  'authn',
  'authz',
  'authentication',
  'authorization',
  'authorisation',
  'security',
  'permission',
  'permissions',
  'rbac',
  'acl',
  'login',
]);
const PAYMENT_NAMES = new Set(['billing', 'payment', 'payments']);
const named = (files: readonly string[], names: ReadonlySet<string>): string | undefined =>
  files.find(
    (file) =>
      !DOCUMENTATION.test(file) &&
      file.split('/').some((segment) => names.has((segment.split('.')[0] ?? '').toLowerCase())),
  );
const becauseOf = (phrase: string): string =>
  `because of the ${/\s/.test(phrase.trim()) ? 'words' : 'word'} "${brief(phrase, 80)}"`;

/**
 * What about a task looks like more than a low tier, each with why it looks so: it changes
 * stored data, touches authentication or permissions, touches payments, or deletes data. Read
 * from what the task says of itself (its touches, its stored-data line), then its files by
 * whole path segments, then its words by whole words. It is what it looks like, not a fact:
 * the finding says why, and asks to be told if it is not so.
 */
function riskSignals(task: Plan['tasks'][number]): string[] {
  const words = `${task.title}\n${task.changes}\n${task.storedData?.what ?? ''}`;
  const files = (task.files ?? []).map(slashed);
  const file = (path: string): string => `because it names the file ${brief(path, 120)}`;
  const signals: string[] = [];
  const say = (what: string, because: string | undefined) => {
    if (because !== undefined) signals.push(`${what} (${because})`);
  };
  say(
    'changes stored data',
    task.storedData?.changes === true
      ? 'because its "storedData" says so'
      : task.touches.includes('data')
        ? 'because it says it touches data'
        : storedDataFiles(files)[0] !== undefined
          ? file(storedDataFiles(files)[0] ?? '')
          : undefined,
  );
  const auth = named(files, AUTH_NAMES);
  say(
    'touches authentication or permissions',
    task.touches.includes('security')
      ? 'because it says it touches security'
      : auth !== undefined
        ? file(auth)
        : AUTH_WORDS.exec(words)?.[0] !== undefined
          ? becauseOf(AUTH_WORDS.exec(words)?.[0] ?? '')
          : undefined,
  );
  const payment = named(files, PAYMENT_NAMES);
  say(
    'touches payments',
    task.touches.includes('money')
      ? 'because it says it touches money'
      : payment !== undefined
        ? file(payment)
        : PAYMENT_WORDS.exec(words)?.[0] !== undefined
          ? becauseOf(PAYMENT_WORDS.exec(words)?.[0] ?? '')
          : undefined,
  );
  const deleted = DELETE_WORDS.map((pattern) => pattern.exec(words)?.[0]).find(
    (found) => found !== undefined,
  );
  say('deletes data', deleted === undefined ? undefined : becauseOf(deleted));
  return signals;
}
