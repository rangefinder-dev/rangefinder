import {
  type Evidence,
  type EvidenceRun,
  type Example,
  type FlagAt,
  MAX_UNKNOWN_EXAMPLES,
  matchExampleTag,
  type SystemProof,
  unknownExampleTags,
  wordingStanding,
} from '@rangefinder-dev/core';
import type { JUnitCase } from './junit.js';

export interface RunInput {
  environment: string;
  flag: FlagAt;
  at: string;
  commit?: string | undefined;
  runUrl?: string | undefined;
  /** The build says these files are the whole suite, not a part of it. */
  wholeSuite: boolean;
}

export interface RunEvidence {
  /** One piece of evidence for each example a test of the run names, in the examples' order. */
  entries: Evidence[];
  /** With the flag off, from a whole suite: how the tests outside the slice's examples did. Else empty. */
  system: SystemProof[];
  /** With the flag off and no system record: why not, in a sentence. Null otherwise. */
  noSystem: string | null;
  run: EvidenceRun;
  /** The slice's examples that no test of the run proves. */
  notNamed: string[];
  /** Examples whose run was recorded but does not prove: the test is not shown to have changed with the wording. */
  unconfirmed: string[];
}

/**
 * What one test run shows about a slice. A test is linked to an example by carrying the example's
 * id in its name, its suite's name or its class name, in the hyphen or the underscore form: the
 * same convention the review uses. Of the tests naming an example, one failure fails it; otherwise
 * one pass passes it; when every one was skipped it was not run.
 *
 * The wording. A tag may carry the short hash of the wording it proves. When it does and the hash
 * is the example's, the evidence says so; when it is another, the test names wording the example
 * no longer has, which is reported and proves nothing. When no tag carries a hash and automated
 * evidence for other wording of the example is held (`heldAutomated`: every environment's), the
 * evidence is recorded and marked: the test is not shown to have changed with the wording.
 *
 * The system with the flag off. Only a run made with the flag OFF and declared as the whole suite
 * says anything of it: the tests naming none of the slice's examples are the rest of the system,
 * and the record carries how many tests there were, how many of those others failed and how many
 * were skipped. With none of them run, or the run not declared whole, nothing is recorded, and
 * `noSystem` says why.
 *
 * Nothing of a test's name is kept: only the example ids of the slice, counts, and tags shaped
 * like an id of this slice (letters and digits only).
 */
export function evidenceFromRun(
  slice: { key: string; examples: readonly Pick<Example, 'id' | 'hash'>[] },
  cases: readonly JUnitCase[],
  input: RunInput,
  heldAutomated: readonly Evidence[],
): RunEvidence {
  const ids = slice.examples.map((example) => example.id);
  const hits = new Map<string, Array<{ status: JUnitCase['status']; hashed: boolean }>>();
  const unknown = new Set<string>();
  const oldWording = new Set<string>();
  let tagged = 0;
  let untaggedRan = 0;
  let failedUntagged = 0;
  let skipped = 0;
  for (const one of cases) {
    const text = `${one.suite} ${one.name}`;
    let named = false;
    for (const example of slice.examples) {
      const match = matchExampleTag(text, example.id);
      if (match === null) continue;
      named = true;
      if (match.hash !== null && !example.hash.startsWith(match.hash)) {
        // The test says which wording it proves, and it is not this one.
        if (oldWording.size < MAX_UNKNOWN_EXAMPLES) oldWording.add(example.id);
        continue;
      }
      const held = hits.get(example.id);
      const hit = { status: one.status, hashed: match.hash !== null };
      if (held) held.push(hit);
      else hits.set(example.id, [hit]);
    }
    for (const tag of unknownExampleTags(text, slice.key, ids)) {
      if (unknown.size < MAX_UNKNOWN_EXAMPLES) unknown.add(tag);
    }
    if (one.status === 'not-run') skipped += 1;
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
  const unconfirmed: string[] = [];
  for (const example of slice.examples) {
    const found = hits.get(example.id);
    if (!found) continue;
    const statuses = found.map((hit) => hit.status);
    // Only when every test naming it carried the hash do the tests say which wording they prove.
    const wording = wordingStanding(
      heldAutomated.filter((entry) => entry.kind === 'automated' && entry.exampleId === example.id),
      example.hash,
      found.every((hit) => hit.hashed) ? example.hash.slice(0, 6) : null,
    );
    if (wording.unconfirmed === true && wording.confirmedBy === undefined) unconfirmed.push(example.id);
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
      ...wording,
    });
  }
  let system: SystemProof[] = [];
  let noSystem: string | null = null;
  if (input.flag === 'off') {
    if (!input.wholeSuite) {
      noSystem =
        'The run was not declared as the whole suite (--whole-suite), so nothing was recorded about the system with the flag off: a part of the suite passing does not show that the rest does.';
    } else if (untaggedRan === 0) {
      noSystem =
        "The run was declared as the whole suite, but no test outside the slice's examples ran, so no pass of the system with the flag off was recorded.";
    } else {
      system = [
        {
          environment: input.environment,
          flag: 'off',
          result: failedUntagged > 0 ? 'failed' : 'passed',
          ...from,
          tests: cases.length,
          failed: failedUntagged,
          skipped,
        },
      ];
    }
  }
  return {
    entries,
    system,
    noSystem,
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
      skipped,
      wholeSuite: input.wholeSuite,
      unknown: [...unknown],
      oldWording: [...oldWording],
    },
    notNamed: ids.filter((id) => !hits.has(id)),
    unconfirmed,
  };
}
