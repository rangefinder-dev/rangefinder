import type { Plan, PlanFinding, PlanIntroduction, ReviewRoute, Touch } from './plan.js';
import type { Slice } from './slice.js';

export interface PlanRulesResult {
  findings: PlanFinding[];
  /** Who must review each task. Empty when the plan cannot be judged at all. */
  routes: ReviewRoute[];
}

const HIGH_RISK: readonly Touch[] = ['contract', 'data', 'security', 'money'];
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

/** One driver per slice, review by risk. */
function routeFor(task: Plan['tasks'][number]): ReviewRoute {
  const reasons = task.touches.filter((touch) => HIGH_RISK.includes(touch));
  return reasons.length > 0
    ? { taskId: task.id, risk: 'high', reasons, review: 'second-reviewer' }
    : { taskId: task.id, risk: 'low', reasons: [], review: 'driver' };
}
