/**
 * The `tracker:` section of a Rangefinder config, from what the script found. Hand-written YAML:
 * every string is double-quoted JSON (which YAML reads), every comment is one line, and nothing
 * secret goes in: the credentials are named by the variables Rangefinder itself reads.
 */
import { oneLine, strip } from './text.js';

export interface Facts {
  baseUrl: string;
  projectKey: string;
  /** Which mapping the types were looked for by; always written, so that a config says what it reads by. */
  mapping: 'slice-epic' | 'feature-epic' | 'feature-link';
  /** `feature: null` says the project has no type above a slice. */
  issueTypes: { feature?: string | null; slice?: string; task?: string };
  owningTeamField?: string;
  neededByField?: string;
  /** Status name and stage, for the stages that matched. */
  statusMap: Array<[status: string, stage: string]>;
  releaseIssueType?: string;
  releaseLinkType?: string;
  /** The inward wording of the Blocks link type, when it is not Jira's default. */
  blockedByLinkName?: string;
  /** One line for each thing left to do by hand. */
  manual: string[];
  dryRun: boolean;
}

/** Jira's own default; the config says the same when nothing is set. */
export const DEFAULT_BLOCKED_BY = 'is blocked by';

const FIELD_ID = /^[A-Za-z][A-Za-z0-9_]*$/;

const quote = (text: string): string => JSON.stringify(strip(text));

/** One line, safe after a "#". */
const comment = (text: string): string => `# ${oneLine(text)}`;

export function buildFragment(facts: Facts): string {
  const lines: string[] = [];
  lines.push(
    comment('Made by rangefinder-jira-bootstrap. It holds no secret: the credentials are named by variable.'),
  );
  if (facts.dryRun) {
    lines.push(comment('From a dry run: what is not in Jira yet is left out, and said below.'));
  }
  lines.push('tracker:');
  lines.push('  kind: jira');
  lines.push(`  baseUrl: ${quote(facts.baseUrl)}`);
  lines.push(`  projectKey: ${quote(facts.projectKey)}`);
  lines.push(`  mapping: ${facts.mapping}`);
  if (facts.mapping === 'feature-link') {
    lines.push(comment('The link type that ties a task to its slice; Jira has Relates on every site.'));
    lines.push(`  taskLink: ${quote('Relates')}`);
  }
  lines.push('  auth:');
  lines.push('    emailEnv: RANGEFINDER_JIRA_EMAIL');
  lines.push('    tokenEnv: RANGEFINDER_JIRA_TOKEN');

  const types = Object.entries(facts.issueTypes).filter(([, name]) => name !== undefined);
  if (types.length > 0) {
    lines.push('  issueTypes:');
    for (const [kind, name] of types)
      lines.push(`    ${kind}: ${name === null ? 'null' : quote(name as string)}`);
  }

  const notes = [...facts.manual];
  if (facts.owningTeamField !== undefined && FIELD_ID.test(facts.owningTeamField)) {
    lines.push(`  owningTeamField: ${facts.owningTeamField}`);
  }
  if (facts.blockedByLinkName !== undefined && facts.blockedByLinkName !== DEFAULT_BLOCKED_BY) {
    lines.push(`  blockedByLinkName: ${quote(facts.blockedByLinkName)}`);
  }

  // Names are stripped of control characters; two that then read the same would be one key twice.
  const seen = new Set<string>();
  const statuses = facts.statusMap.filter(([status]) => {
    const name = strip(status).toLowerCase();
    if (name === '' || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
  if (statuses.length > 0) {
    lines.push('  statusMap:');
    for (const [status, stage] of statuses) lines.push(`    ${quote(status)}: ${stage}`);
  } else {
    notes.push(
      'statusMap: no status of the project matched a stage, so there is none here; the config is not valid until one is added.',
    );
  }

  const releases: string[] = [];
  if (facts.releaseIssueType !== undefined) releases.push(`    issueType: ${quote(facts.releaseIssueType)}`);
  if (facts.releaseLinkType !== undefined) releases.push(`    linkType: ${quote(facts.releaseLinkType)}`);
  if (facts.neededByField !== undefined && FIELD_ID.test(facts.neededByField)) {
    releases.push(`    neededByField: ${facts.neededByField}`);
  }
  if (releases.length > 0) {
    lines.push('  releases:');
    lines.push(...releases);
  }

  for (const note of notes) lines.push(`  ${comment(note)}`);
  return `${lines.join('\n')}\n`;
}
