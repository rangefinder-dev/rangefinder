import { namesExampleId, type RiskTier } from '@rangefinder-dev/core';
import type { Finding } from './findings.js';
import { MAX_TITLE_CHARS } from './findings.js';
import type { Risk } from './risk.js';
import { MAX_TEST_CHANGE_CHARS, type TestChange } from './tests-changed.js';

/**
 * An acceptance test changed by the builder is a finding in itself. The book's one hard rule about
 * builders and tests: the tests that say what the slice must do are made before the build, and the
 * agent may not change, skip or loosen them. If one has to change, it should have stopped and said
 * why.
 *
 * This joins two things Rangefinder already knows, both by rule and neither by a model: which tests
 * look changed so that they pass (`tests-changed.ts`), and which tests name an example of the
 * slice (an example's id in the test's name, as `matchExampleCoverage` reads it). A changed test
 * that names an example is an acceptance test changed. A test whose name the diff does not show is
 * never guessed at.
 */

/** A changed test that names one or more of the slice's examples. */
export interface AcceptanceChange {
  change: TestChange;
  /** The slice's examples the test's name carries, in the slice's order. */
  exampleIds: string[];
}

/** The most example ids said in one label or title. The rest are counted. */
const MAX_IDS_SAID = 3;

/** Which of the changes are in a test that names one of the examples. Pure. */
export function acceptanceChanges(
  changes: readonly TestChange[],
  exampleIds: readonly string[],
): AcceptanceChange[] {
  const ids = [...new Set(exampleIds.filter((id) => id.trim() !== ''))].slice(0, 500);
  const found: AcceptanceChange[] = [];
  for (const change of changes) {
    if (change.testName === undefined) continue;
    const text = change.testName.toLowerCase();
    const named = ids.filter((id) => namesExampleId(text, id.toLowerCase()));
    if (named.length > 0) found.push({ change, exampleIds: named });
  }
  return found;
}

const said = (ids: readonly string[]): string =>
  ids.length <= MAX_IDS_SAID
    ? ids.join(', ')
    : `${ids.slice(0, MAX_IDS_SAID).join(', ')} and ${ids.length - MAX_IDS_SAID} more`;

/** The change as the list of tests changed says it: labelled, then what it looks like. */
export function acceptanceLabelled(found: AcceptanceChange): TestChange {
  const { testName: _name, ...change } = found.change;
  return {
    ...change,
    text: `An acceptance test for ${said(found.exampleIds)} changed: ${change.text}`.slice(
      0,
      MAX_TEST_CHANGE_CHARS,
    ),
  };
}

/** A finding for the tier's severity: a high task is high, a medium one medium, a low one low. Not known: medium. */
const SEVERITY: Record<RiskTier, Risk> = { high: 'high', medium: 'medium', low: 'low' };

/**
 * The finding the change raises, at the severity of the task's tier. Where the tier is not known
 * it is medium, which a model can never fold away, and says so. A rule, not an opinion: it is
 * not given to the second check.
 */
export function acceptanceFinding(found: AcceptanceChange, tier: RiskTier | null): Omit<Finding, 'id'> {
  const { change } = found;
  return {
    risk: tier === null ? 'medium' : SEVERITY[tier],
    layer: 4,
    lens: 'tests',
    file: change.file,
    lines: change.line === null ? null : { start: change.line, end: change.line },
    title: `An acceptance test changed: ${said(found.exampleIds)}`.slice(0, MAX_TITLE_CHARS),
    body: `${change.text}${tier === null ? ' The risk tier of this change is not known, so this is raised as medium.' : ''}`,
    action:
      'The agent should have stopped and said why. Ask who changed this test and why, and put it back unless the example itself was changed by a person on the slice.',
    exampleIds: found.exampleIds.slice(0, 50),
  };
}
