import {
  type Evidence,
  type EvidenceRun,
  type Example,
  type FlagAt,
  MAX_UNKNOWN_EXAMPLES,
  namesExampleId,
  type SystemProof,
  unknownExampleTags,
} from '@rangefinder-dev/core';
import type { JUnitCase } from './junit.js';

export interface RunInput {
  environment: string;
  flag: FlagAt;
  at: string;
  commit?: string | undefined;
  runUrl?: string | undefined;
}

export interface RunEvidence {
  /** One piece of evidence for each example a test of the run names, in the examples' order. */
  entries: Evidence[];
  /** With the flag off: how the tests that name none of the slice's examples did. Else empty. */
  system: SystemProof[];
  run: EvidenceRun;
  /** The slice's examples that no test of the run names. */
  notNamed: string[];
}

/**
 * What one test run shows about a slice. A test is linked to an example by carrying the example's
 * id in its name or its suite's name: the same convention the review uses. Of the tests naming an
 * example, one failure fails it; otherwise one pass passes it; when every one was skipped it was
 * not run. Tests naming no example of the slice are counted and nothing more is read into them,
 * except that, in a run made with the flag OFF, their passing is what "the system passes with the
 * flag off" means: they are the rest of the system. With none of them run, no such pass is
 * recorded.
 *
 * Nothing of a test's name is kept: only the example ids of the slice, counts, and tags shaped
 * like an id of this slice (letters, digits, hyphens and underscores only).
 */
export function evidenceFromRun(
  slice: { key: string; examples: readonly Pick<Example, 'id' | 'hash'>[] },
  cases: readonly JUnitCase[],
  input: RunInput,
): RunEvidence {
  const ids = slice.examples.map((example) => example.id);
  const hits = new Map<string, JUnitCase['status'][]>();
  const unknown = new Set<string>();
  let tagged = 0;
  let untaggedRan = 0;
  let failedUntagged = 0;
  for (const one of cases) {
    const text = `${one.suite} ${one.name}`;
    let named = false;
    for (const id of ids) {
      if (!namesExampleId(text, id)) continue;
      named = true;
      const held = hits.get(id);
      if (held) held.push(one.status);
      else hits.set(id, [one.status]);
    }
    if (unknown.size < MAX_UNKNOWN_EXAMPLES) {
      for (const tag of unknownExampleTags(text, slice.key, ids)) {
        if (unknown.size < MAX_UNKNOWN_EXAMPLES) unknown.add(tag);
      }
    }
    if (named) tagged += 1;
    else {
      if (one.status !== 'not-run') untaggedRan += 1;
      if (one.status === 'failed') failedUntagged += 1;
    }
  }
  const from = {
    kind: 'automated' as const,
    at: input.at,
    ...(input.commit !== undefined ? { commit: input.commit } : {}),
    ...(input.runUrl !== undefined ? { runUrl: input.runUrl } : {}),
  };
  const entries: Evidence[] = [];
  for (const example of slice.examples) {
    const statuses = hits.get(example.id);
    if (!statuses) continue;
    entries.push({
      exampleId: example.id,
      exampleHash: example.hash,
      result: statuses.includes('failed') ? 'failed' : statuses.includes('passed') ? 'passed' : 'not-run',
      kind: from.kind,
      environment: input.environment,
      flag: input.flag,
      at: from.at,
      ...(from.commit !== undefined ? { commit: from.commit } : {}),
      ...(from.runUrl !== undefined ? { runUrl: from.runUrl } : {}),
      tests: statuses.length,
    });
  }
  const system: SystemProof[] =
    input.flag === 'off' && untaggedRan > 0
      ? [
          {
            environment: input.environment,
            flag: 'off',
            result: failedUntagged > 0 ? 'failed' : 'passed',
            ...from,
            tests: untaggedRan,
            failed: failedUntagged,
          },
        ]
      : [];
  return {
    entries,
    system,
    run: {
      at: input.at,
      environment: input.environment,
      flag: input.flag,
      ...(input.commit !== undefined ? { commit: input.commit } : {}),
      ...(input.runUrl !== undefined ? { runUrl: input.runUrl } : {}),
      tests: cases.length,
      tagged,
      untagged: cases.length - tagged,
      failedUntagged,
      unknown: [...unknown],
    },
    notNamed: ids.filter((id) => !hits.has(id)),
  };
}
