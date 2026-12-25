import type { CheckReport } from '@rangefinder-dev/server';
import { drawCheck } from './check-draw.js';

/**
 * The check itself lives in the server package, so the app's Setup check page and this command
 * run the same code. What is left here is how the report is drawn on a terminal.
 */
export {
  AGENT_TEST_PROMPT,
  agentAllowanceMs,
  type CheckParts,
  type CheckProblem,
  type CheckReport,
  type CheckSection,
  type CheckSectionName,
  type CheckStatus,
  checkParts,
  checkSetup,
  configFailure,
  type DefectCounts,
  inUse,
  MAX_REPOS_CHECKED,
  secretsOf,
  type UnmappedStatus,
  withoutSecrets,
} from '@rangefinder-dev/server';

/** The report as lines of words, one block per section. How it is drawn is in check-draw.ts. */
export function formatCheck(report: CheckReport, options: { colour?: boolean } = {}): string[] {
  return drawCheck(report, options);
}
