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
  {
    stage: 'backlog',
    needed: true,
    means: 'not ready to start',
    own: ['backlog'],
    common: ['to do', 'todo'],
  },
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
    stage: 'shaping',
    means: 'claimed; the designer and technical lead are drawing its screens and solution design',
    own: ['shaping'],
    common: ['in design', 'design', 'being designed'],
  },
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
    common: ['ready', 'ready for dev', 'ready for development', 'ready to start'],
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
    common: ['live', 'shipped'],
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

/** Jira's own status categories, as the API names them. */
export type Category = 'new' | 'indeterminate' | 'done';

const CATEGORY_NAME: Record<Category, string> = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' };

/** The category a stage belongs to (docs/jira-setup.md, "Statuses"). */
export function categoryOf(stage: string): Category {
  if (['backlog', 'proposed', 'selected', 'sliced', 'committed'].includes(stage)) return 'new';
  if (['proved', 'deployed', 'released', 'closed'].includes(stage)) return 'done';
  return 'indeterminate';
}

export interface StatusInput {
  name: string;
  /** Jira's status category, or null where the answer did not say. */
  category: Category | null;
}

export interface StatusMatch {
  status: string;
  stage: string;
  /** True when the name is one of the stage's common names and not its own. */
  common: boolean;
  /** Something to say beside the match. */
  note?: string;
}

/**
 * Each distinct status (names ignore letter case) matched to the first stage that claims its name,
 * and kept only if its Jira category is the one the stage has. A name that suggests a stage whose
 * category it does not have is a warning and is not mapped. A status with no category given is
 * mapped by name alone, and says so.
 */
export function matchStatuses(statuses: StatusInput[]): {
  matches: StatusMatch[];
  unmatched: string[];
  warnings: string[];
} {
  const seen = new Set<string>();
  const matches: StatusMatch[] = [];
  const unmatched: string[] = [];
  const warnings: string[] = [];
  const unique = statuses.filter((s) => {
    if (seen.has(s.name.toLowerCase())) return false;
    seen.add(s.name.toLowerCase());
    return true;
  });

  const consider = (status: StatusInput, stage: string, common: boolean, note?: string): void => {
    const wanted = categoryOf(stage);
    if (status.category !== null && status.category !== wanted) {
      warnings.push(
        `warning: "${status.name}" looks like ${stage}, but Jira has it in the ${CATEGORY_NAME[status.category]} category and ${stage} is ${CATEGORY_NAME[wanted]} (docs/jira-setup.md). It is not mapped: change its category in Jira, or map it by hand.`,
      );
      return;
    }
    const checked = status.category === null ? 'Jira gave no category, so only the name was checked' : null;
    const notes = [note, checked].filter((n): n is string => n !== undefined && n !== null);
    matches.push({ status: status.name, stage, common, ...(notes.length ? { note: notes.join('; ') } : {}) });
  };

  const named = (status: StatusInput): { stage: string; common: boolean } | null => {
    const key = normalise(status.name);
    for (const row of STAGES) {
      if (row.own.includes(key) || normalise(row.stage) === key) return { stage: row.stage, common: false };
      if (row.common.includes(key)) return { stage: row.stage, common: true };
    }
    return null;
  };

  const special: StatusInput[] = [];
  for (const status of unique) {
    const key = normalise(status.name);
    if (key === 'done' || key === 'selected for development') {
      special.push(status);
      continue;
    }
    const found = named(status);
    if (found) consider(status, found.stage, found.common);
    else unmatched.push(status.name);
  }
  const has = (stage: string) => matches.some((m) => m.stage === stage);
  for (const status of special) {
    if (normalise(status.name) === 'selected for development') {
      // Committed where Jira calls it To Do; planning only where it is In Progress.
      if (status.category === 'indeterminate') consider(status, 'planning', true);
      else if (status.category === 'new') consider(status, 'committed', true);
      else unmatched.push(status.name);
      continue;
    }
    // "Done" is the end of a simple workflow. With a status that already says proved, it is the end of the line (released);
    // with none, it is the team's done, which is proved.
    if (has('proved')) {
      consider(status, 'released', true, 'read as released: another status already says proved');
    } else {
      consider(
        status,
        'proved',
        true,
        "read as proved, the team's done: no other status says proved. If it also means released, say so by hand",
      );
    }
  }
  return { matches, unmatched, warnings };
}
