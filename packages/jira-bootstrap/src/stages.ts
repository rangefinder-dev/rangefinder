/**
 * Rangefinder's stages (docs/jira-setup.md, "Statuses") and the names a Jira status commonly has for
 * each. A status is matched to a stage by its name alone, ignoring letter case, spaces, hyphens and
 * underscores. Nothing is guessed beyond this list.
 */

export interface StageRow {
  stage: string;
  /** What a slice there means, in a few words. */
  means: string;
  /** Names that are the stage's own: not worth a second look. */
  own: string[];
  /** Common names that may mean it: reported as matched by a common name, to be checked. */
  common: string[];
  /** Only for tasks and defects, not for a slice. */
  taskOnly?: boolean;
  /** Rangefinder cannot do without it (the rest are optional, or for workflows that have them). */
  needed?: boolean;
}

export const STAGES: StageRow[] = [
  { stage: 'backlog', needed: true, means: 'not ready to start', own: ['backlog'], common: [] },
  { stage: 'proposed', means: 'someone has asked for it', own: ['proposed'], common: ['requested'] },
  {
    stage: 'selected',
    means: 'agreed it is worth slicing',
    own: ['selected'],
    common: ['being shaped', 'being sliced'],
  },
  { stage: 'sliced', means: 'its slices are named and in order', own: ['sliced'], common: [] },
  { stage: 'committed', means: 'sized, funded, with a needed-by point', own: ['committed'], common: [] },
  {
    stage: 'specifying',
    means: 'a team is writing what it must do',
    own: ['specifying'],
    common: ['in specification', 'specification'],
  },
  {
    stage: 'planning',
    means: 'specified; the team is planning the tasks',
    own: ['planning'],
    common: [
      'ready',
      'ready for dev',
      'ready for development',
      'ready to start',
      'selected for development',
      'to do',
      'todo',
    ],
  },
  {
    stage: 'in-build',
    needed: true,
    means: 'being built, reviewed and merged',
    own: ['in build'],
    common: ['in progress', 'in dev', 'in development', 'building'],
  },
  {
    stage: 'in-testing',
    needed: true,
    means: 'being proved against its examples',
    own: ['in testing'],
    common: ['testing', 'in qa', 'qa', 'in test'],
  },
  {
    stage: 'proved',
    needed: true,
    means: 'proved: done for the team',
    own: ['proved'],
    common: ['ready for release', 'ready to release'],
  },
  {
    stage: 'deployed',
    means: 'in production, dark',
    own: ['deployed'],
    common: ['in production', 'in production dark', 'deployed dark'],
  },
  {
    stage: 'released',
    needed: true,
    means: 'users can use it',
    own: ['released'],
    common: ['done', 'live', 'shipped'],
  },
  { stage: 'closed', means: 'reviewed against what was expected', own: ['closed'], common: [] },
  {
    stage: 'in-review',
    means: 'a task or defect waiting for or in review',
    own: ['in review'],
    common: ['code review', 'review'],
    taskOnly: true,
  },
  {
    stage: 'handover',
    means: 'a task or defect handed to the tester',
    own: ['handover'],
    common: ['hand over'],
    taskOnly: true,
  },
];

/** Letter case, spacing, hyphens and underscores ignored. */
export function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim();
}

export interface StatusMatch {
  status: string;
  stage: string;
  /** True when the name is one of the stage's common names and not its own. */
  common: boolean;
}

/**
 * Each distinct status (names ignore letter case) matched to the first stage that claims its name,
 * in the order of the table. A status that no stage claims is not in the result.
 */
export function matchStatuses(statuses: string[]): { matches: StatusMatch[]; unmatched: string[] } {
  const seen = new Set<string>();
  const matches: StatusMatch[] = [];
  const unmatched: string[] = [];
  for (const status of statuses) {
    const key = normalise(status);
    if (seen.has(status.toLowerCase())) continue;
    seen.add(status.toLowerCase());
    let found: StatusMatch | null = null;
    for (const row of STAGES) {
      if (row.own.includes(key) || normalise(row.stage) === key) {
        found = { status, stage: row.stage, common: false };
        break;
      }
      if (row.common.includes(key)) {
        found = { status, stage: row.stage, common: true };
        break;
      }
    }
    if (found) matches.push(found);
    else unmatched.push(status);
  }
  return { matches, unmatched };
}
