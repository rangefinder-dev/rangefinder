import { z } from 'zod';
import { type IssueMapping, issueTypesOf, type JiraTrackerConfig, mappingOf } from './config.js';

/*
 * Whether the issue types a config reads features, slices and tasks as are ones the project can use
 * the way that mapping needs. Read-only. The shape of Jira's answer is written from memory and NOT
 * checked against a real site: GET /rest/api/3/project/{key}?expand=issueTypes lists the project's
 * issue types, each with a name, `subtask` and (on current Jira Cloud) `hierarchyLevel`: -1 for a
 * sub-task, 0 for a story, task or bug, 1 for an epic, 2 and up for the levels a plan adds above it.
 * A field that is not there is not guessed: that part of the check is skipped and said so.
 */

export interface ProjectIssueType {
  name: string;
  subtask: boolean | null;
  /** -1 sub-task, 0 standard, 1 epic, higher above; null when Jira did not say. */
  level: number | null;
}

const Answer = z.object({
  issueTypes: z
    .array(
      z.object({
        name: z.string(),
        subtask: z.boolean().optional(),
        hierarchyLevel: z.number().int().optional(),
      }),
    )
    .optional(),
});

/** The project's issue types from Jira's answer, or null when it did not say. Nothing of it is quoted. */
export function readProjectIssueTypes(body: unknown): ProjectIssueType[] | null {
  const parsed = Answer.safeParse(body);
  if (!parsed.success || parsed.data.issueTypes === undefined) return null;
  return parsed.data.issueTypes.map((type) => ({
    name: type.name,
    subtask: type.subtask ?? (type.hierarchyLevel === undefined ? null : type.hierarchyLevel < 0),
    level: type.hierarchyLevel ?? (type.subtask === true ? -1 : null),
  }));
}

export interface MappingFinding {
  message: string;
  fix: string;
}

const WORDS: Record<IssueMapping, string> = {
  'feature-epic': 'Epic = feature, Story = slice, Sub-task = task',
  'slice-epic': "Epic = slice, a level above it = feature, Story or Task = task (the book's)",
  'feature-link': 'Epic = feature, Story = slice, Task = task tied to its slice by an issue link',
};

/** What a config says about the mapping, from the config alone (no Jira needed). */
export function mappingLines(config: Pick<JiraTrackerConfig, 'issueTypes' | 'mapping'>): string[] {
  const { mapping, named } = mappingOf(config);
  const types = issueTypesOf(config);
  const feature = types.feature === null ? 'none (no feature is read)' : `"${types.feature}"`;
  return [
    named
      ? `Issue type mapping: ${mapping} (tracker.mapping), ${WORDS[mapping]}.`
      : `Issue type mapping: ${mapping}, because tracker.mapping is not set (${WORDS[mapping]}). A new setup follows the book (slice-epic): name tracker.mapping to say which this project uses.`,
    `Read as: feature ${feature}, slice "${types.slice}", task "${types.task}".`,
  ];
}

/** "Sub-task" and "Subtask" are the same type spelled two ways: say which one the project has. */
function spelledAlike(name: string, projectTypes: readonly ProjectIssueType[]): string {
  const bare = (text: string) => text.toLowerCase().replace(/[\s_-]/g, '');
  const near = projectTypes.find((one) => bare(one.name) === bare(name));
  return near ? ` (the project has "${near.name}")` : '';
}

/**
 * What the project's issue types say against the mapping: a type the project does not have, and a
 * pairing Jira does not allow (a task that is a sub-task under an epic, a slice that is a sub-task,
 * a feature level that is not above the slice's). Each finding names the setting to change.
 */
export function mappingFindings(
  config: Pick<JiraTrackerConfig, 'issueTypes' | 'mapping'>,
  projectTypes: readonly ProjectIssueType[],
): MappingFinding[] {
  const { mapping, named } = mappingOf(config);
  const types = issueTypesOf(config);
  const find = (name: string) => projectTypes.find((one) => one.name.toLowerCase() === name.toLowerCase());
  const found: MappingFinding[] = [];
  const how = named
    ? `tracker.mapping is ${mapping}`
    : `tracker.mapping is not set, so it reads as ${mapping}`;

  for (const kind of ['feature', 'slice', 'task'] as const) {
    const name = types[kind];
    if (name === null || find(name)) continue;
    found.push({
      message: `The project has no issue type "${name}", which is read as the ${kind} (${how}).`,
      fix:
        kind === 'feature'
          ? 'Name the type your plan has above a slice in tracker.issueTypes.feature, or set it to null if there is none (Jira has a level above epic only on some plans; no feature is read then).'
          : `Name the issue type the project uses in tracker.issueTypes.${kind}${spelledAlike(name, projectTypes)}, or add "${name}" to the project's issue types.`,
    });
  }

  const slice = find(types.slice);
  const task = find(types.task);
  const feature = types.feature === null ? undefined : find(types.feature);
  if (slice?.subtask === true) {
    found.push({
      message: `"${slice.name}" is a sub-task type, so it cannot be a slice (${how}).`,
      fix: 'Name a standard issue type in tracker.issueTypes.slice.',
    });
  }
  if (task && slice && task.subtask !== null) {
    if (mapping === 'slice-epic' && task.subtask) {
      found.push({
        message: `"${task.name}" is a sub-task type, and a sub-task cannot have an epic as its parent, but the slice is "${slice.name}" (${how}).`,
        fix: 'Name a standard type (Task or Story) in tracker.issueTypes.task, as the book does, or set tracker.mapping to feature-epic.',
      });
    }
    if (mapping === 'feature-link' && task.subtask) {
      found.push({
        message: `"${task.name}" is a sub-task type, and a sub-task must have a parent, but under feature-link a task is tied to its slice by a link (${how}).`,
        fix: 'Name a standard type (Task) in tracker.issueTypes.task, or set tracker.mapping to feature-epic so that tasks are sub-tasks.',
      });
    }
    if (mapping === 'feature-epic' && !task.subtask && slice.level === 0) {
      found.push({
        message: `"${task.name}" is not a sub-task type, and a standard issue cannot have a story as its parent, but the slice is "${slice.name}" (${how}).`,
        fix: 'Name the sub-task type in tracker.issueTypes.task, or set tracker.mapping to slice-epic so that tasks sit under an epic.',
      });
    }
  }
  if (mapping === 'slice-epic' && slice && slice.level !== null && slice.level !== 1 && !slice.subtask) {
    found.push({
      message: `"${slice.name}" is not at Jira's epic level here (level ${slice.level}), so a task cannot sit under it as a child (${how}).`,
      fix: 'Name the epic type in tracker.issueTypes.slice.',
    });
  }
  if (feature && slice && feature.level !== null && slice.level !== null && feature.level <= slice.level) {
    found.push({
      message: `"${feature.name}" (level ${feature.level}) is not above "${slice.name}" (level ${slice.level}), so a slice cannot have it as its parent.`,
      fix: 'Name a type above the slice in tracker.issueTypes.feature, or set it to null.',
    });
  }
  return found;
}

/** The link type names from Jira's answer (`GET /rest/api/3/issueLinkType`), or null when it did not say. */
export function readLinkTypeNames(body: unknown): string[] | null {
  const parsed = z.object({ issueLinkTypes: z.array(z.object({ name: z.string() })) }).safeParse(body);
  return parsed.success ? parsed.data.issueLinkTypes.map((type) => type.name) : null;
}

/** Under feature-link, the problem when the project's site has no link type of the name `taskLink` gives. */
export function taskLinkFinding(
  config: Pick<JiraTrackerConfig, 'mapping' | 'taskLink'>,
  linkTypes: readonly string[],
): MappingFinding | null {
  if (config.mapping !== 'feature-link') return null;
  const name = config.taskLink ?? 'Relates';
  if (linkTypes.some((one) => one.toLowerCase() === name.toLowerCase())) return null;
  return {
    message: `The site has no issue link type "${name}", which ties a task to its slice under feature-link.`,
    fix: 'Name a link type the site has in tracker.taskLink, or add one in Jira (Settings, Issues, Issue linking).',
  };
}

/** Under feature-link, the findings for tasks Rangefinder made that are tied to no slice, or to more than one. */
export function taskTieFindings(
  config: Pick<JiraTrackerConfig, 'mapping' | 'taskLink'>,
  ties: { unlinked: readonly string[]; several: readonly string[] },
): MappingFinding[] {
  if (config.mapping !== 'feature-link') return [];
  const name = config.taskLink ?? 'Relates';
  const some = (keys: readonly string[]) =>
    keys.slice(0, 5).join(', ') + (keys.length > 5 ? ` and ${keys.length - 5} more` : '');
  const found: MappingFinding[] = [];
  if (ties.unlinked.length > 0) {
    found.push({
      message: `${ties.unlinked.length} task(s) made by Rangefinder have no "${name}" link to a slice: ${some(ties.unlinked)}. They are shown under no slice.`,
      fix: `Link each to its slice with "${name}" in Jira, or close it.`,
    });
  }
  if (ties.several.length > 0) {
    found.push({
      message: `${ties.several.length} task(s) are linked to more than one slice with "${name}": ${some(ties.several)}. Each is shown under the first only.`,
      fix: 'Keep one slice link on each task.',
    });
  }
  return found;
}
