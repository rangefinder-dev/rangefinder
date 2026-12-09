import type { Evidence, ProofRow } from './proof.js';

/**
 * Which examples of a slice have a test behind them, and which have only a person's check, in one
 * environment. Read from the grid the page already draws (`proofGrid`), so the two never disagree:
 * an example counts only where the grid says it stands as passed (or as a failing run a person has
 * overridden), and then by who made the results that prove it. A test run is "test evidence"; a
 * person's pass with no passing run behind it is "only a person's check". It points out, and
 * nothing is held back, placed or counted by it.
 */
export interface EvidenceKinds {
  /** Examples with a passing automated result against the wording now, flag in a state that proves. */
  tests: string[];
  /** Examples that stand only on a person's result. */
  personOnly: string[];
  /** Everything else: nothing recorded, failing, void, or not shown to fit. */
  neither: string[];
}

const fits = (entry: Evidence): boolean => entry.unconfirmed !== true || entry.confirmedBy !== undefined;

export function evidenceKinds(rows: readonly ProofRow[], environment: string): EvidenceKinds {
  const out: EvidenceKinds = { tests: [], personOnly: [], neither: [] };
  for (const row of rows) {
    const cell = row.cells.find((one) => one.environment === environment);
    if (!cell || (cell.state !== 'passed' && cell.state !== 'overridden')) {
      out.neither.push(row.exampleId);
      continue;
    }
    // The grid says it stands. Whether a run is behind that is what the results say.
    const proves = (kind: Evidence['kind']): boolean =>
      cell.results.some(
        (entry) =>
          entry.kind === kind &&
          entry.result === 'passed' &&
          entry.exampleHash === row.hash &&
          entry.flag !== 'off' &&
          fits(entry),
      );
    if (cell.state === 'passed' && proves('automated')) out.tests.push(row.exampleId);
    else out.personOnly.push(row.exampleId);
  }
  return out;
}

const NAMED = 5;
const said = (ids: readonly string[]): string => {
  const first = ids.slice(0, NAMED).join(', ');
  return `${ids.length} ${ids.length === 1 ? 'example' : 'examples'} (${first}${ids.length > NAMED ? ` and ${ids.length - NAMED} more` : ''})`;
};

/** One plain line for each group that has any example. */
export function evidenceKindsSaid(kinds: EvidenceKinds, environment: string): string[] {
  return [
    ...(kinds.tests.length > 0 ? [`Test evidence in ${environment}: ${said(kinds.tests)}.`] : []),
    ...(kinds.personOnly.length > 0
      ? [`Only a person’s check in ${environment}: ${said(kinds.personOnly)}.`]
      : []),
    ...(kinds.neither.length > 0
      ? [`No passing evidence yet in ${environment}: ${said(kinds.neither)}.`]
      : []),
  ];
}
