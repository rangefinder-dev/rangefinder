import { isReleased, StageWrittenSchema } from '@rangefinder-dev/core';
import {
  NoteSigningConfigSchema,
  platformReposOf,
  RepoPatternSchema,
  RepoSchema,
  TrackerAuthoringConfigSchema,
  TrackerMovesConfigSchema,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { RANK_FIELD_ID } from './rank-field.js';
import { StageLabelsFileSchema } from './stage-labels.js';

const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://your-site.atlassian.net' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue({ code: 'custom', message: 'must be the site address only, with no path' });
  }
  return url.origin;
});

/** A variable NAME. An email address or a token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

export const StatusMapSchema = z
  .record(z.string().min(1), StageWrittenSchema)
  .transform((map) => Object.entries(map).map(([name, stage]) => [name.trim(), stage] as const))
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    const reported = new Set<string>();
    for (const [name] of entries) {
      const lower = name.toLowerCase();
      if (name === '') ctx.addIssue({ code: 'custom', message: 'a status name must not be blank' });
      if (seen.has(lower) && !reported.has(lower)) {
        reported.add(lower);
        ctx.addIssue({
          code: 'custom',
          message: `the status "${name}" is mapped more than once (names ignore letter case)`,
        });
      }
      seen.add(lower);
    }
  })
  .transform((entries) => Object.fromEntries(entries))
  .refine((map) => Object.keys(map).length > 0, { message: 'must map at least one Jira status to a stage' });

/**
 * Jira status names that are not stages. Names ignore letter case, as everywhere else, so one given
 * twice is kept once. They go into a query and onto the page, so each is one short line.
 */
const StatusListSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'a status name must not be blank')
      .max(255)
      .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/, 'a status name must be one line'),
  )
  .max(100)
  .transform((names) => {
    const seen = new Set<string>();
    return names.filter((name) => {
      const lower = name.toLowerCase();
      if (seen.has(lower)) return false;
      seen.add(lower);
      return true;
    });
  })
  .default([]);

export const FieldIdSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'must be a Jira field id such as customfield_10001');

/**
 * Why a clause cannot be put between parentheses and trusted to stay there, or null. JQL has no
 * comments, so the only ways out are a parenthesis that closes ours, a quote left open to swallow
 * it, and an ORDER BY, which Jira reads as the end of the conditions. Text inside a quoted string
 * is only text. The clause itself is never repeated in the reason: it is not ours to print.
 */
function clauseProblem(clause: string): string | null {
  let depth = 0;
  let quote: string | null = null;
  let bare = '';
  for (let i = 0; i < clause.length; i += 1) {
    const char = clause[i] as string;
    if (quote !== null) {
      // A backslash takes the next character with it, so an escaped quote does not close the string.
      if (char === '\\') i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      // The string stands for a word, so that ORDER "x" BY is not read as ORDER BY.
      bare += ' "" ';
      continue;
    }
    if (char === '\\') return 'must not use a backslash outside a quoted string';
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth < 0) return 'has a closing parenthesis with nothing to close';
    }
    bare += char;
  }
  if (quote !== null) return 'has a quote that is never closed';
  if (depth !== 0) return 'has a parenthesis that is never closed';
  if (/\border\s+by\b/i.test(bare)) return 'must not contain ORDER BY: Rangefinder adds its own ordering';
  return null;
}

const ScopeJqlSchema = z.string().transform((value, ctx) => {
  const clause = value.trim();
  const problem =
    clause.length < 1 || clause.length > 1000
      ? 'must be 1 to 1000 characters'
      : /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(clause)
        ? 'must be one line'
        : clauseProblem(clause);
  if (problem === null) return clause;
  // The issue's path names the setting (tracker.scope.jql or tracker.scope.sprints.orJql, once the
  // config loader has joined it).
  ctx.addIssue({ code: 'custom', message: problem });
  return z.NEVER;
});

/** The key of an issue in any project: a feature may live in another project than its slices. */
const IssueKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/, 'must be an issue key such as CLAIM-100')
  .transform((key) => key.toUpperCase());

/**
 * Which slices are worth listing. Every part is optional and they are combined with AND. It narrows
 * the list of slices only: one slice asked for by its key is still found, so a link to it still opens.
 */
const ScopeSchema = z.strictObject({
  /** One more JQL condition, written by whoever runs the deployment. Sent as `AND (<clause>)`. */
  jql: ScopeJqlSchema.optional(),
  /** Only slices carrying this label. A Jira label cannot hold a space. */
  label: z
    .string()
    .regex(
      /^[^\s\u0000-\u001f\u007f-\u009f]{1,255}$/,
      'must be one Jira label: 1 to 255 characters, no spaces',
    )
    .optional(),
  /** Only slices whose parent is one of these features. */
  features: z
    .array(IssueKeySchema)
    .min(1)
    .max(200)
    .transform((keys) => [...new Set(keys)])
    .optional(),
  /**
   * Only slices in a board's sprints that matter now: every active and future one, and the few
   * that closed last. JQL cannot say "the last two closed sprints", so the adapter asks the board
   * and names the sprints by id. See docs/jira.md, "Scope by sprints".
   */
  sprints: z
    .strictObject({
      /** The board's id: the number in the board's address in Jira. */
      board: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      /** How many of the most recently closed sprints stay in scope. */
      closed: z.number().int().min(0).max(10).default(2),
      /** Work that is in scope whatever its sprint. Sent as `(sprint in (...) OR (<clause>))`. */
      orJql: ScopeJqlSchema.optional(),
    })
    .optional(),
});
export type JiraScope = z.infer<typeof ScopeSchema>;

/** A title prefix that names a platform, such as "[iOS]". It is compared with titles and shown in problems. */
const PlatformPrefixSchema = z
  .string()
  .trim()
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/, 'a prefix must be one line')
  .min(1, 'a prefix must be 1 to 30 characters')
  .max(30, 'a prefix must be 1 to 30 characters');

/**
 * For a project that holds one story per platform for the same piece of work, told apart by a prefix
 * on the title. Stories whose titles differ only in that prefix are shown as one slice, each story
 * a task of it. Nothing in Jira is changed, and removing the setting undoes it.
 */
const PlatformStoriesSchema = z
  .strictObject({
    platforms: z
      .record(
        z
          .string()
          .regex(/^[A-Za-z][A-Za-z0-9_-]{0,29}$/, 'a platform name must be a short plain word such as ios'),
        z.strictObject({
          prefixes: z.array(PlatformPrefixSchema).min(1).max(10),
          /** Where the platform's code lives. A story or sub-task that carries a repo label keeps its own. */
          repo: RepoSchema.nullable().default(null),
          /**
           * The repos that are this platform's: `owner/name`, or `owner/*` for every repo of one
           * owner. A task of an approved plan goes under this platform's story when its repo is
           * one of these. `repo`, when set, counts among them. Only ever set in the file.
           */
          repos: z.array(RepoPatternSchema).max(50).default([]),
        }),
      )
      .refine((platforms) => Object.keys(platforms).length >= 1 && Object.keys(platforms).length <= 10, {
        message: 'must name 1 to 10 platforms',
      }),
    /**
     * A title used again for new work puts the new stories with the old ones: nothing can tell
     * them apart but time. When a story's notes for the slice are older than the creation of the
     * slice's newest story by more than this many days, the slice's page says so. It only says.
     */
    reusedTitleDays: z.number().int().min(1).max(3650).default(60),
  })
  .superRefine((setting, ctx) => {
    // A prefix under two platforms would make a story's platform an accident of the order they are read in.
    const owner = new Map<string, string>();
    for (const [platform, { prefixes }] of Object.entries(setting.platforms)) {
      for (const prefix of prefixes) {
        const lower = prefix.toLowerCase();
        const other = owner.get(lower);
        if (other === undefined) owner.set(lower, platform);
        else if (other !== platform) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', platform, 'prefixes'],
            message: `the prefix "${prefix}" is also under ${other}: a prefix names one platform (prefixes ignore letter case)`,
          });
        }
      }
    }
  });
export type JiraPlatformStories = z.infer<typeof PlatformStoriesSchema>;

/**
 * The repos each platform has, by the platform's name: its `repos`, and its one `repo` when that
 * is set and not already among them. What decides which story a task of an approved plan goes under.
 */
export function platformRepos(setting: JiraPlatformStories): Record<string, string[]> {
  return platformReposOf(setting.platforms);
}

/** A name as Jira shows it. It is compared with what Jira sends, so it is one short line. */
const jiraName = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/, `${what} must be one line`)
    .min(1, `${what} must be 1 to 100 characters`)
    .max(100, `${what} must be 1 to 100 characters`);
const PriorityNameSchema = jiraName('a priority name');

/**
 * Defects, for the Team board's rows of them. Absent, defects are not read at all. Nothing in
 * `tracker.scope` narrows them: see docs/jira.md, "Defects".
 */
const DefectsSchema = z.strictObject({
  /** The issue type that is a defect. */
  issueType: jiraName('an issue type').default('Bug'),
  /**
   * The priority names that mean "fix first". Names ignore letter case, so one given twice is kept
   * once. An empty list means no defect is urgent.
   */
  urgentPriorities: z
    .array(PriorityNameSchema)
    .max(10)
    .transform((names) => {
      const seen = new Set<string>();
      return names.filter((name) => {
        const lower = name.toLowerCase();
        if (seen.has(lower)) return false;
        seen.add(lower);
        return true;
      });
    })
    .default(['Highest', 'High']),
  /**
   * A defect with a deployment set is urgent too, whatever its priority: the book's top row holds
   * defects marked urgent and defects that have a deployment set. Named by a custom field (filled
   * means set) or by a label, or by both. Left out, only the priority makes a defect urgent.
   */
  deployment: z
    .strictObject({
      field: FieldIdSchema.optional(),
      label: z
        .string()
        .regex(/^[^\s\p{Cc}]{1,255}$/u, 'must be a Jira label: 1 to 255 characters with no spaces')
        .optional(),
    })
    .refine((given) => given.field !== undefined || given.label !== undefined, {
      message: 'needs a field or a label (or both) to tell that a deployment is set',
    })
    .optional(),
});
export type JiraDefects = z.infer<typeof DefectsSchema>;

/** A label prefix: what follows it on a label is the value. One word, no spaces. */
const LabelPrefixSchema = z
  .string()
  .regex(/^[^\s\p{Cc}]{1,100}$/u, 'must be one label prefix: 1 to 100 characters with no spaces');

/**
 * Releases as issues of their own (the book's chapter 13): a release is a named business
 * decision that holds one or more slices behind one release flag. It is read from issues of one
 * type, with the slices it holds linked to it. Absent, no release is read, and nothing more is
 * asked of Jira. Every part is optional so that a half-written setting is said plainly by the
 * page rather than refused at start-up: with no `issueType` nothing is read, and with no
 * `linkType` no slice is known to be in any release.
 */
const ReleasesSchema = z.strictObject({
  /** The issue type that is a release. A release is not a slice, a task, a feature or a defect. */
  issueType: jiraName('an issue type').optional(),
  /**
   * The link type that holds a slice in a release: its name, or its outward or inward wording
   * as Jira shows it (letter case ignored). A slice linked to the release this way is in it.
   */
  linkType: jiraName('a link type').optional(),
  /** The id of a date field holding the day the release is needed by. */
  neededByField: FieldIdSchema.optional(),
  /** Or a label such as `needed-by:2027-03-01`: this prefix, then the day. The field is looked at first. */
  neededByLabelPrefix: LabelPrefixSchema.optional(),
  /** The id of a user or text field naming the release's owner. */
  ownerField: FieldIdSchema.optional(),
  /** Or a label such as `owner:priya`: this prefix, then the name. The field is looked at first. */
  ownerLabelPrefix: LabelPrefixSchema.optional(),
});
export type JiraReleaseIssues = z.infer<typeof ReleasesSchema>;

/**
 * Where a deployment is recorded on a task or a defect, besides the fix version: a text field
 * (its value is the deployment's name) or a label (this prefix, then the name). The fix version
 * is always read. Absent, a deployment is its fix version alone.
 */
const DeploymentSchema = z
  .strictObject({
    field: FieldIdSchema.optional(),
    labelPrefix: LabelPrefixSchema.optional(),
  })
  .refine((given) => given.field !== undefined || given.labelPrefix !== undefined, {
    message: 'needs a field or a label prefix (or both) to read a deployment from',
  });
export type JiraDeployment = z.infer<typeof DeploymentSchema>;

/** How one kind of work is recognised: by its issue type, by a label on a story, or by either. */
const WorkKindSchema = z
  .strictObject({
    /** The issue type that is this kind of work. It stands on its own, like a story. */
    issueType: jiraName('an issue type').optional(),
    /** A label that makes a story this kind of work. Names ignore letter case. */
    label: z
      .string()
      .regex(/^[^\s\p{Cc}]{1,255}$/u, 'must be a Jira label: 1 to 255 characters with no spaces')
      .optional(),
  })
  .refine((kind) => kind.issueType !== undefined || kind.label !== undefined, {
    message: 'needs an issue type or a label (or both) to recognise the work by',
  });

/**
 * Work the boards recognise beside a slice: a spike (a time-boxed question) and enabling work
 * (it delivers no user outcome, and makes later slices possible). Absent, none is recognised and
 * nothing more is asked of Jira. See docs/jira.md, "Spikes and enabling work".
 */
const WorkKindsSchema = z.strictObject({
  spike: WorkKindSchema.optional(),
  enabling: WorkKindSchema.optional(),
  /**
   * Improvement work (the book's chapter 5): still a slice, marked as one that makes the next slices
   * cheaper, so that the boards can say when it has waited near the top of Committed. A ticket may be
   * a spike and improvement work both.
   */
  improvement: WorkKindSchema.optional(),
});
export type JiraWorkKinds = z.infer<typeof WorkKindsSchema>;

/**
 * The two ways of laying features, slices and tasks on Jira's issue types. `feature-epic` is the
 * obvious one (Epic = feature, Story = slice, Sub-task = task) and what a config that names nothing
 * has always read. `slice-epic` is the book's (Initiative = feature, Epic = slice, Task = task): a
 * task cannot belong to a story in Jira, and a slice's tasks can belong to an epic.
 */
export const ISSUE_MAPPINGS = ['feature-epic', 'slice-epic', 'feature-link'] as const;
export type IssueMapping = (typeof ISSUE_MAPPINGS)[number];

/** The issue types each mapping starts from, before `tracker.issueTypes` changes any. */
export const MAPPING_ISSUE_TYPES: Record<IssueMapping, { feature: string; slice: string; task: string }> = {
  'feature-epic': { feature: 'Epic', slice: 'Story', task: 'Sub-task' },
  'slice-epic': { feature: 'Initiative', slice: 'Epic', task: 'Task' },
  // Epic = feature, Story = slice, and a Task that is tied to its slice by an issue link (`taskLink`).
  'feature-link': { feature: 'Epic', slice: 'Story', task: 'Task' },
};

/** The link type that ties a task to its slice under `feature-link`, when `taskLink` names none. */
export const DEFAULT_TASK_LINK = 'Relates';

/** How to read one Jira Cloud project as features, slices and tasks. */
export const JiraTrackerConfigSchema = z
  .strictObject({
    kind: z.literal('jira'),
    baseUrl: BaseUrlSchema,
    projectKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be a Jira project key such as CLAIM'),
    /** The NAMES of the environment variables that hold the credentials. Secrets never go in this file. */
    auth: z.strictObject({ emailEnv: EnvNameSchema, tokenEnv: EnvNameSchema }),
    /**
     * Which of Jira's issue types is a feature, a slice and a task. A name left out is taken from
     * `mapping` (see `issueTypesOf`); `feature: null` says the project has no type above a slice, so
     * no feature is read. See docs/jira-setup.md, "Issue types".
     */
    issueTypes: z
      .strictObject({
        feature: z.string().min(1).nullable().optional(),
        slice: z.string().min(1).optional(),
        task: z.string().min(1).optional(),
      })
      .optional(),
    /**
     * Which of the two ways of laying features, slices and tasks on Jira's issue types the names
     * above come from when they are not written: `feature-epic` (Epic, Story, Sub-task) or `slice-epic`
     * (the book's: Initiative, Epic, Task). Absent, the project reads as `feature-epic`, exactly as
     * before the setting existed. See docs/design/jira-mapping.md.
     */
    mapping: z.enum(ISSUE_MAPPINGS).optional(),
    /**
     * Under `mapping: feature-link`, the name of the issue link type that ties a task to its slice
     * (either direction is read; the task is written as the outward end). Read by no other mapping.
     * Absent: "Relates". See docs/design/jira-mapping.md.
     */
    taskLink: jiraName('a link type').optional(),
    /** Jira status name (letter case ignored) to the book's stage. A status not listed here is reported, never guessed. */
    statusMap: StatusMapSchema,
    /**
     * Statuses whose tickets are left out altogether: a "Bin", a "Won't do". They are excluded in the
     * query, so they cost nothing, and are never reported as unmapped.
     */
    ignoreStatuses: StatusListSchema,
    /**
     * Statuses that mean "blocked" and are not a place in the flow: a "Blocked" column. A slice or task
     * in one is shown as blocked by its status, at `blockedStage`.
     */
    blockedStatuses: StatusListSchema,
    /** Where a ticket in a blocked status is shown. Jira does not say where it was when it was blocked. */
    blockedStage: StageWrittenSchema.refine((stage) => !isReleased(stage), {
      message: 'must not be released or closed: work that is blocked has not been released',
    }).default('in-build'),
    /**
     * For a workflow that has no status for an upstream stage: a label that says it. A label only
     * refines what the status gives. See docs/jira.md, "Stages said by a label".
     */
    stageLabels: StageLabelsFileSchema.optional(),
    /** The one routing field: the id of the field holding the owning team, such as customfield_10001. */
    owningTeamField: FieldIdSchema.nullable().default(null),
    /**
     * For Jira's own Team field, which offers no list of values to choose from: the id of each team,
     * by the name Rangefinder uses for it. A claim writes the id. Without an entry the team's name is
     * written, which suits a text field. A team's id is shown in its URL in Jira, under People and teams.
     */
    teamIds: z.record(z.string().min(1).max(200), z.string().min(1).max(200)).default({}),
    /**
     * The id of a text field the slice owner is written to when a person claims a slice, such as
     * customfield_10002. Absent, the owner is said in a comment made as the person.
     */
    sliceOwnerField: FieldIdSchema.nullable().default(null),
    /**
     * An issue is blocked by the open issues linked to it under this name: the INWARD name of the link
     * type, as Jira shows it on the blocked issue. Link type names vary by site; this is Jira's default.
     */
    blockedByLinkName: z.string().trim().min(1).max(100).default('is blocked by'),
    /** The id of Jira's "Flagged" field. When set, an issue with anything in it is shown as blocked. */
    flaggedField: FieldIdSchema.nullable().default(null),
    /**
     * The id of the field Jira Software keeps its board ranking in. Absent, it is looked for once in
     * the site's list of fields. See docs/jira.md, "Rank".
     */
    rankField: z
      .string()
      .regex(RANK_FIELD_ID, 'must be the id of a custom field, such as customfield_10019')
      .nullable()
      .default(null),
    /** A task's repo is read from a label with this prefix, such as repo:org/name. */
    repoLabelPrefix: z.string().min(1).default('repo:'),
    maxSlices: z.number().int().min(1).max(5000).default(500),
    /** Narrows the list of slices to the tickets that matter now. Absent, every slice not yet released is listed. */
    scope: ScopeSchema.optional(),
    /**
     * Stories that are really tasks: one story per platform for the same work. Absent, every story is
     * a slice. See docs/jira.md, "Stories that are really tasks".
     */
    platformStories: PlatformStoriesSchema.optional(),
    /**
     * Defects, shown in rows of their own on the Team board. Absent, none are read and nothing more
     * is asked of Jira. See docs/jira.md, "Defects".
     */
    defects: DefectsSchema.optional(),
    /**
     * Releases as issues of their own, with the slices they hold linked to them. Absent, none is
     * read and nothing more is asked of Jira. See docs/jira-setup.md, "Releases".
     */
    releases: ReleasesSchema.optional(),
    /**
     * Where a deployment is recorded besides the fix version. Absent, the deployment board groups
     * by fix version and says so. See docs/jira-setup.md, "Deployments".
     */
    deployment: DeploymentSchema.optional(),
    /**
     * Spikes and enabling work, recognised by an issue type or a label and shown on the boards
     * beside the slices. Absent, none is recognised. See docs/jira.md, "Spikes and enabling work".
     */
    workKinds: WorkKindsSchema.optional(),
    /**
     * Production incidents, recognised by an issue type or a label (or either), in the configured
     * scope. They are not slices. Absent, none is recognised and nothing more is asked of Jira.
     */
    incidents: WorkKindSchema.optional(),
    /** Toil items, recognised the same way. Absent, none is recognised. */
    toil: WorkKindSchema.optional(),
    /**
     * Whether Rangefinder may write to this project at all: a note on a slice, and the tasks of an
     * approved plan. Off unless switched on, and the writer cannot be built while it is off.
     */
    writes: z.strictObject({ enabled: z.boolean().default(false) }).default({ enabled: false }),
    /**
     * Where the keys are that sign Rangefinder's notes, and the switch for signing (off unless turned on; the
     * app may turn it on and off). See docs/signed-notes.md. Left out, notes are never signed.
     */
    noteSigning: NoteSigningConfigSchema.optional(),
    /**
     * Whether signed-in people may move work from the boards, each as themselves with their own
     * Jira account. Absent, nothing can be moved. See docs/moves.md.
     */
    moves: TrackerMovesConfigSchema.optional(),
    /**
     * Whether signed-in people may create features and create, edit and delete slices from
     * Rangefinder, each as themselves with their own Jira account (the connection moves use).
     * Absent or `enabled: false`, nothing can be authored. See docs/jira.md, "Authoring".
     */
    authoring: TrackerAuthoringConfigSchema.optional(),
    timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  })
  .superRefine((config, ctx) => {
    // A status in two of these would have two meanings, and which one won would be an accident.
    const settingOf = new Map<string, string>();
    for (const name of Object.keys(config.statusMap)) settingOf.set(name.toLowerCase(), 'statusMap');
    for (const setting of ['ignoreStatuses', 'blockedStatuses'] as const) {
      for (const name of config[setting]) {
        const lower = name.toLowerCase();
        const other = settingOf.get(lower);
        if (other === undefined) settingOf.set(lower, setting);
        else {
          ctx.addIssue({
            code: 'custom',
            path: [setting],
            message: `the status "${name}" is in both ${other} and ${setting}: a status has one meaning (names ignore letter case)`,
          });
        }
      }
    }
    // A type that is two things would have every ticket of it read twice: as a slice or a task,
    // and again as a defect.
    const types = issueTypesOf(config);
    if (types.slice.toLowerCase() === types.task.toLowerCase()) {
      ctx.addIssue({
        code: 'custom',
        path: ['issueTypes', 'task'],
        message: `is "${types.task}", which is also tracker.issueTypes.slice: every ticket of it would be read as a slice and as a task (names ignore letter case)`,
      });
    }
    if (config.taskLink !== undefined && config.mapping !== 'feature-link') {
      ctx.addIssue({
        code: 'custom',
        path: ['taskLink'],
        message:
          'is read only with tracker.mapping feature-link: the other mappings tie a task to its slice by its parent',
      });
    }
    if (config.mapping === 'slice-epic' && config.scope?.sprints) {
      ctx.addIssue({
        code: 'custom',
        path: ['scope', 'sprints'],
        message:
          'cannot be used with tracker.mapping slice-epic: an epic is in no sprint, so a scope by sprints would find no slice. Use scope.label, scope.features or scope.jql',
      });
    }
    if (config.defects) {
      for (const kind of ['slice', 'task'] as const) {
        if (config.defects.issueType.toLowerCase() === types[kind].toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: ['defects', 'issueType'],
            message: `is "${config.defects.issueType}", which is also tracker.issueTypes.${kind}: a ${kind} cannot be a defect as well. Name the issue type your site raises defects as (names ignore letter case)`,
          });
        }
      }
    }
    // A release is an issue of its own type: a type that is also a slice, a task, a feature or a
    // defect would have every ticket of it read as two things.
    const releaseType = config.releases?.issueType?.toLowerCase();
    if (releaseType !== undefined) {
      const others: Array<[string, string | undefined]> = [
        ['tracker.issueTypes.feature', types.feature ?? undefined],
        ['tracker.issueTypes.slice', types.slice],
        ['tracker.issueTypes.task', types.task],
        ['tracker.defects.issueType', config.defects?.issueType],
        ['tracker.incidents.issueType', config.incidents?.issueType],
        ['tracker.toil.issueType', config.toil?.issueType],
        ['tracker.workKinds.spike.issueType', config.workKinds?.spike?.issueType],
        ['tracker.workKinds.enabling.issueType', config.workKinds?.enabling?.issueType],
      ];
      for (const [setting, other] of others) {
        if (other !== undefined && releaseType === other.toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: ['releases', 'issueType'],
            message: `is "${config.releases?.issueType}", which is also ${setting}: one issue type cannot be two kinds of thing. Name an issue type that only releases use (names ignore letter case)`,
          });
        }
      }
    }
    // An incident or a toil item is not a slice, a task or a feature, and one ticket is not both.
    for (const kind of ['incidents', 'toil'] as const) {
      const type = config[kind]?.issueType?.toLowerCase();
      if (type === undefined) continue;
      for (const other of ['slice', 'task', 'feature'] as const) {
        if (type === types[other]?.toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: [kind, 'issueType'],
            message: `is "${config[kind]?.issueType}", which is also tracker.issueTypes.${other}: to recognise ${kind === 'incidents' ? 'an incident' : 'a toil item'} among those, give a label instead (names ignore letter case)`,
          });
        }
      }
      // Nor a defect, a spike or enabling work: one issue type is one kind of thing.
      const what = kind === 'incidents' ? 'an incident' : 'a toil item';
      const others: Array<[string, string | undefined]> = [
        ['tracker.defects.issueType', config.defects?.issueType],
        ['tracker.workKinds.spike.issueType', config.workKinds?.spike?.issueType],
        ['tracker.workKinds.enabling.issueType', config.workKinds?.enabling?.issueType],
      ];
      for (const [setting, other] of others) {
        if (other !== undefined && type === other.toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: [kind, 'issueType'],
            message: `is "${config[kind]?.issueType}", which is also ${setting}: one issue type cannot be two kinds of thing. To recognise ${what} among those, give a label instead (names ignore letter case)`,
          });
        }
      }
    }
    for (const by of ['issueType', 'label'] as const) {
      const incident = config.incidents?.[by]?.toLowerCase();
      if (incident !== undefined && incident === config.toil?.[by]?.toLowerCase()) {
        ctx.addIssue({
          code: 'custom',
          path: ['toil', by],
          message: `is "${config.toil?.[by]}", which is also tracker.incidents.${by}: one ticket cannot be both an incident and a toil item (names ignore letter case)`,
        });
      }
    }
    // A type or a label that is two things would have a ticket mean two things.
    const kinds = config.workKinds;
    if (kinds) {
      for (const kind of ['spike', 'enabling', 'improvement'] as const) {
        const type = kinds[kind]?.issueType?.toLowerCase();
        if (type === undefined) continue;
        for (const other of ['slice', 'task', 'feature'] as const) {
          if (type === types[other]?.toLowerCase()) {
            ctx.addIssue({
              code: 'custom',
              path: ['workKinds', kind, 'issueType'],
              message: `is "${kinds[kind]?.issueType}", which is also tracker.issueTypes.${other}: to recognise ${kind === 'spike' ? 'a spike' : kind === 'enabling' ? 'enabling work' : 'improvement work'} among stories, give a label instead (names ignore letter case)`,
            });
          }
        }
        if (config.defects && type === config.defects.issueType.toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: ['workKinds', kind, 'issueType'],
            message: `is "${kinds[kind]?.issueType}", which is also tracker.defects.issueType: a defect cannot be ${kind === 'spike' ? 'a spike' : kind === 'enabling' ? 'enabling work' : 'improvement work'} as well (names ignore letter case)`,
          });
        }
      }
      for (const by of ['issueType', 'label'] as const) {
        const spike = kinds.spike?.[by]?.toLowerCase();
        if (spike !== undefined && spike === kinds.enabling?.[by]?.toLowerCase()) {
          ctx.addIssue({
            code: 'custom',
            path: ['workKinds', 'enabling', by],
            message: `is "${kinds.enabling?.[by]}", which is also tracker.workKinds.spike.${by}: one ticket cannot be both a spike and enabling work (names ignore letter case)`,
          });
        }
      }
    }
  });
export type JiraTrackerConfig = z.infer<typeof JiraTrackerConfigSchema>;

type KindsConfig = Pick<JiraTrackerConfig, 'issueTypes' | 'mapping' | 'workKinds'>;
const lower = (value: string): string => value.toLowerCase();

/** Whether tasks are tied to their slice by an issue link and not by their parent. */
export function tasksByLink(config: Pick<JiraTrackerConfig, 'mapping'>): boolean {
  return config.mapping === 'feature-link';
}

/** The name of the link type that ties a task to its slice under `feature-link`. */
export function taskLinkOf(config: Pick<JiraTrackerConfig, 'taskLink'>): string {
  return config.taskLink ?? DEFAULT_TASK_LINK;
}

/** The mapping a config reads by, and whether it says so. A config that names none reads as feature-epic. */
export function mappingOf(config: Pick<JiraTrackerConfig, 'mapping'>): {
  mapping: IssueMapping;
  named: boolean;
} {
  return { mapping: config.mapping ?? 'feature-epic', named: config.mapping !== undefined };
}

/**
 * The issue types a config reads features, slices and tasks as: each name `tracker.issueTypes`
 * writes, and for each it does not, the one the mapping gives. `feature` is null when the config
 * says the project has no feature type (`feature: null`): no feature is read then.
 */
export function issueTypesOf(config: Pick<JiraTrackerConfig, 'issueTypes' | 'mapping'>): {
  feature: string | null;
  slice: string;
  task: string;
} {
  const base = MAPPING_ISSUE_TYPES[mappingOf(config).mapping];
  const named = config.issueTypes;
  return {
    feature: named?.feature === undefined ? base.feature : named.feature,
    slice: named?.slice ?? base.slice,
    task: named?.task ?? base.task,
  };
}

/** Whether a name is the feature issue type. Names ignore letter case. False where there is none. */
export function isFeatureIssueType(config: KindsConfig, name: string): boolean {
  const feature = issueTypesOf(config).feature;
  return feature !== null && lower(feature) === lower(name);
}

/**
 * The issue types that are read as slices: the slice type, and the types `tracker.workKinds`
 * names for a spike and for enabling work. Without that setting it is the slice type alone, and
 * every search is exactly what it always was.
 */
export function sliceIssueTypes(config: KindsConfig): string[] {
  const extra = [
    config.workKinds?.spike?.issueType,
    config.workKinds?.enabling?.issueType,
    config.workKinds?.improvement?.issueType,
  ].filter((type): type is string => type !== undefined);
  // A type named for two kinds is searched once.
  const slice = issueTypesOf(config).slice;
  return [...new Set([slice, ...extra].map(lower))].map(
    (name) => [slice, ...extra].find((type) => lower(type) === name) ?? name,
  );
}

/** Whether an issue type's name is one read as a slice. Names ignore letter case. */
export function isSliceIssueType(config: KindsConfig, name: string): boolean {
  return sliceIssueTypes(config).some((type) => lower(type) === lower(name));
}

const quoted = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The JQL clause for those types: `issuetype = "Story"`, or `issuetype IN ("Story", "Spike")`. */
export function sliceIssueTypeJql(config: KindsConfig): string {
  const types = sliceIssueTypes(config);
  return types.length === 1
    ? `issuetype = ${quoted(types[0] ?? '')}`
    : `issuetype IN (${types.map(quoted).join(', ')})`;
}

/**
 * What kind of work an issue read as a slice is: a spike or enabling work when its type is the
 * one named for that, or when it carries the label named for that; otherwise nothing, a slice.
 * The type is looked at first, then the labels, a spike before enabling work.
 */
export function workKindOf(
  config: KindsConfig,
  typeName: string,
  labels: unknown,
): 'spike' | 'enabling' | undefined {
  const kinds = config.workKinds;
  if (!kinds) return undefined;
  for (const kind of ['spike', 'enabling'] as const) {
    const type = kinds[kind]?.issueType;
    if (type !== undefined && lower(type) === lower(typeName)) return kind;
  }
  const held = Array.isArray(labels)
    ? labels.filter((label): label is string => typeof label === 'string').map(lower)
    : [];
  for (const kind of ['spike', 'enabling'] as const) {
    const label = kinds[kind]?.label;
    if (label !== undefined && held.includes(lower(label))) return kind;
  }
  return undefined;
}

/**
 * Whether an issue read as a slice is improvement work: its type is the one named for that, or it
 * carries the label named for that. Said apart from the kind: improvement work is still a slice.
 */
export function isImprovement(config: KindsConfig, typeName: string, labels: unknown): boolean {
  const named = config.workKinds?.improvement;
  if (!named) return false;
  if (named.issueType !== undefined && lower(named.issueType) === lower(typeName)) return true;
  if (named.label === undefined) return false;
  const held = Array.isArray(labels)
    ? labels.filter((label): label is string => typeof label === 'string').map(lower)
    : [];
  return held.includes(lower(named.label));
}

export interface JiraCredentials {
  email: string;
  token: string;
}

/** The config does not allow what was asked of it. The message names the setting and holds no secret. */
export class JiraConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JiraConfigError';
  }
}

/**
 * The one place that says an item is an incident or a toil item and so nothing else: it is then
 * left out of the slices and the defects everywhere. The order is fixed: an incident first, then
 * a toil item; only what is neither can be a defect, a spike, enabling work or a slice. An issue
 * type can be one kind only (the config refuses an overlap); a label may overlap, and this order
 * settles it. Null where the file recognises neither, or the item is neither.
 */
export function recognisedAs(
  config: Pick<JiraTrackerConfig, 'incidents' | 'toil'>,
  typeName: string,
  labels: unknown,
): 'incident' | 'toil' | null {
  if (!config.incidents && !config.toil) return null;
  const held = Array.isArray(labels)
    ? labels.filter((label): label is string => typeof label === 'string').map(lower)
    : [];
  const is = (how: { issueType?: string | undefined; label?: string | undefined } | undefined): boolean =>
    how !== undefined &&
    ((how.issueType !== undefined && lower(how.issueType) === lower(typeName)) ||
      (how.label !== undefined && held.includes(lower(how.label))));
  return is(config.incidents) ? 'incident' : is(config.toil) ? 'toil' : null;
}

/** Whether a label can make an item an incident or a toil item: the labels are then read wherever items are listed. */
export const recognisedByLabel = (config: Pick<JiraTrackerConfig, 'incidents' | 'toil'>): boolean =>
  config.incidents?.label !== undefined || config.toil?.label !== undefined;
