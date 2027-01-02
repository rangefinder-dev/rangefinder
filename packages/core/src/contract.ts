import { z } from 'zod';
import { ActiveSlicesSchema } from './active-slices.js';
import { MAX_DEFECT_RELEASE_NAME, MAX_DEFECT_RELEASES, MAX_PRIORITY_NAME } from './defect.js';
import { DefectShareSchema, DefectSuggestionSchema } from './defect-routing.js';
import { ImprovementWaitingSchema } from './improvement.js';
import { GROUP_MOVE_CAP } from './moves.js';
import { PlanFindingSchema, PlanSchema, ReviewRouteSchema, RiskTierSchema } from './plan.js';
import { RankSchema } from './rank.js';
import { ShapedAheadSchema } from './shape.js';
import { FeatureSchema, LinkUrlSchema, SliceSchema, TaskSchema } from './slice.js';
import { SliceNamesSchema } from './slice-names.js';
import { StageSchema } from './stage.js';
import { MAX_FEATURE_CARD_SLICES, MAX_FEATURE_CARDS } from './upstream-features.js';
import { UserSchema } from './user.js';

/** The HTTP contract between the server and its clients. */

export const ModulesSchema = z.object({
  plan: z.boolean(),
  review: z.boolean(),
  boardSummary: z.boolean(),
  /** Proof and release. Left out, it is off, and an answer that lists the modules is as it always was. */
  release: z.boolean().optional(),
  /** The Specify module. Left out, it is off, and an answer that names the modules is as it always was. */
  specify: z.boolean().optional(),
  /** Flow measures and the five-part report. Left out, it is off, and nothing of it is there. */
  reporting: z.boolean().optional(),
  /**
   * Operate: what changed recently, what an incident left behind, and the toil list. Left out, it
   * is off, and nothing of it is there.
   */
  operate: z.boolean().optional(),
  /**
   * The roadmap: the ordered list redrawn for people who do not read boards. Left out, it is on
   * exactly when the boards are (`roadmapOn`); an answer that lists the modules is as it always was.
   */
  roadmap: z.boolean().optional(),
});
export type Modules = z.infer<typeof ModulesSchema>;

export const MeResponseSchema = z.object({
  user: UserSchema,
  /** Present only where the config file has `roles`. A viewer's pages say they are read-only. */
  role: z.enum(['admin', 'member', 'viewer']).optional(),
  /** Present, and true, only for an admin (`admins` or an admin role): the navigation then links the Setup check. */
  admin: z.literal(true).optional(),
  /**
   * Present, and true, only for an admin where the first-run checklist can be put away and has not
   * been: the menu and the home page then offer it.
   */
  onboarding: z.literal(true).optional(),
  /**
   * Present, and true, only for an admin of a tenant on a shared (multi-tenant) server that lets
   * tenant admins change their own connections, admins, sign-in and modules from the app
   * (Settings, Connections). Never present with a single config file.
   */
  tenantSettings: z.literal(true).optional(),
  /**
   * Present only on a hosted tenant whose tracker is not live yet (saved nothing,
   * or saved but not answering): what is missing. The pages then show the setup instead of any
   * sample data. Never present with a single config file.
   */
  setup: z.object({ missing: z.array(z.enum(['tracker', 'sourceControl'])) }).optional(),
  modules: ModulesSchema,
  /**
   * Present only where the config file lets people move work from the boards. It says nothing of
   * whether the person asking has connected an account: that is asked of /api/connection.
   */
  moves: z.object({ enabled: z.boolean() }).optional(),
  /** Present, and true, only where people may connect their own GitHub account (`sourceControl.userAuth`). */
  githubSignIn: z.literal(true).optional(),
  /** Present only where Rangefinder signs people in itself: the pages then offer to sign out. */
  signOut: z.literal(true).optional(),
  /** Present, and true, only where the config file holds an environment map: the page then has a tab for it. */
  environmentMap: z.literal(true).optional(),
  /** Present, and true, only where Rangefinder signs its notes (docs/signed-notes.md): a slice's page then says whether they are as written. */
  noteSigning: z.literal(true).optional(),
  /** Present, and true, only where hand-off to an agent is switched on: a slice's page then offers it. */
  handoff: z.literal(true).optional(),
  /** Present, and true, only where hand-off to a cloud-agents run is switched on: a slice's page then offers it. */
  cloudHandoff: z.literal(true).optional(),
  /**
   * Present, and true, only where the config file lets people make features and make, edit and
   * delete slices from the app (`tracker.authoring.enabled`): the pages then show those forms.
   * Like `moves` it says nothing of whether the person asking has connected an account.
   */
  authoring: z.boolean().optional(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const SliceProgressSchema = z.object({
  total: z.number().int().nonnegative(),
  teamDone: z.number().int().nonnegative(),
});

export const SliceSummarySchema = SliceSchema.extend({
  progress: SliceProgressSchema,
  feature: FeatureSchema.nullable(),
});
export type SliceSummary = z.infer<typeof SliceSummarySchema>;

/** The most slices a problem names; past this it names none. */
export const MAX_PROBLEM_SLICE_KEYS = 200;

/**
 * Something about the tracker's data that hides work or makes a view incomplete.
 * Shown to people as it is: the message names what is wrong and how many items it affects.
 */
export const TrackerProblemSchema = z.object({
  /**
   * `evidence_unavailable` is not the tracker's: it says a view could not check the work against
   * source control. `platform_stories` is about stories an adapter shows together as one slice.
   * `too_many_released` is about recently released slices only, where a view asked for them: the
   * list of work in flight is whole. `released_unavailable` is about them too: they were asked for
   * and could not be read, and the work in flight is shown without them. `sprint_scope` is about a
   * list narrowed to a board's sprints: no sprint to go by, or sprints left out that might belong.
   * `sprint_scope_cut` is about the same list when the board has more sprints than are read. `rank_unavailable` hides
   * nothing: the tracker's order of priority could not be read, so the slices carry no rank.
   * `too_many_defects` is about the defects on the Team and Release boards only: some were left
   * out. So is `defects_unavailable`: they could not be read, and the board is shown without them.
   * `too_many_features` is about the roadmap only: the list of features was cut, or the stories under
   * them were, so some features with no slices are not shown. `notes_not_read` hides no slice:
   * more slices are shown than have their notes read for one view, so some show no needed-by
   * point and no why.
   */
  code: z.enum([
    // About the incidents and the toil items only: more were recognised than are read.
    'too_many_incidents',
    'too_many_toil_items',
    'unmapped_status',
    'too_many_slices',
    'too_many_released',
    'released_unavailable',
    'too_many_tasks',
    'evidence_unavailable',
    'platform_stories',
    'rank_unavailable',
    'sprint_scope',
    'sprint_scope_cut',
    'too_many_defects',
    'defects_unavailable',
    'too_many_features',
    'features_unplaced',
    'notes_not_read',
  ]),
  message: z.string().min(1),
  /**
   * For `unmapped_status`: which status, how many it hides, and of what. Carried as data so that
   * nothing has to read them back out of the message's words.
   */
  status: z.string().max(300).optional(),
  count: z.number().int().min(0).optional(),
  of: z.enum(['slice', 'task', 'defect']).optional(),
  /**
   * For `too_many_defects`: what cut the list. `listed`: every defect was read and counted, and not
   * all are listed on the Team board. `release-listed`: the same of the Release board, whose
   * defects have room of their own. `scanned`: there were more than are looked through, and the
   * rest are neither listed nor counted. `partial`: the reading ran out of time, and what was read
   * by then is kept. The first two concern one board each, and only that board says them.
   */
  cut: z.enum(['listed', 'release-listed', 'scanned', 'partial']).optional(),
  /**
   * For `unmapped_status` of tasks: the slices that had a task hidden. Left out when the tracker
   * cannot say or there are too many to name, which must be read as "any slice".
   */
  sliceKeys: z.array(z.string().max(100)).max(MAX_PROBLEM_SLICE_KEYS).optional(),
});
export type TrackerProblem = z.infer<typeof TrackerProblemSchema>;

export const SlicesResponseSchema = z.object({
  slices: z.array(SliceSummarySchema),
  problems: z.array(TrackerProblemSchema),
});
export type SlicesResponse = z.infer<typeof SlicesResponseSchema>;

export const SliceDetailResponseSchema = z.object({
  slice: SliceSchema,
  feature: FeatureSchema.nullable(),
  tasks: z.array(TaskSchema),
  problems: z.array(TrackerProblemSchema),
  /**
   * Only for a slice the tracker shows from several stories: what there is to say about where its
   * notes are kept (on more than one of its stories; kept when it was shown under another key).
   * Empty when there is nothing to say; left out for any other slice.
   */
  storyNotes: z.array(z.string().max(1500)).max(10).optional(),
  /**
   * Only with `storyNotes`: the stories whose plan, or specification, a person may say is the
   * slice's, where more than one story holds one or one was not made for this slice.
   */
  noteChoices: z
    .array(
      z.strictObject({
        kind: z.enum(['plan', 'specification']),
        story: z.string().min(1).max(100),
        id: z.string().min(1).max(100),
        label: z.string().max(200),
      }),
    )
    .max(10)
    .optional(),
  /**
   * Only with `storyNotes`: the slice's stories hold notes made under one other title that no
   * story in scope carries any more, or from before notes said their slice, that have not been
   * taken up yet: a person may take them up, which copies them and leaves the originals.
   */
  noteTakeUp: z
    .strictObject({
      /** The title the notes were made under; null for notes written before notes said their slice. */
      title: z.string().min(1).max(300).nullable(),
      label: z.string().max(400),
      /** What taking them up does, in a sentence: it makes copies. Shown before the person confirms. */
      says: z.string().max(600),
      /** What would be copied and what would not, one line each: kind, story, who made it and when. */
      items: z.array(z.string().max(400)).max(40),
    })
    .optional(),
  /**
   * Only for a slice whose notes are kept by its title: what the slice is (its title key) and
   * the stories it is shown from, as they were read for this page. A write from the page sends
   * them back, and is refused when they are no longer so.
   */
  sliceShown: z
    .strictObject({
      title: z.string().min(1).max(300),
      members: z.array(z.string().min(1).max(100)).min(1).max(100),
    })
    .optional(),
});
export type SliceDetailResponse = z.infer<typeof SliceDetailResponseSchema>;

/**
 * Where Rangefinder's review of one pull request stands, in counts only. It reports what people have
 * and have not decided; it is never a verdict on the pull request.
 */
export const SlicePullRequestReviewSchema = z.object({
  /** `none`: no review has been left. `out-of-date`: the pull request has had commits since. */
  state: z.enum(['none', 'out-of-date', 'current']),
  /** Null when there is no review. */
  modelPass: z.enum(['ran', 'skipped', 'failed']).nullable(),
  findings: z.number().int().min(0),
  /** Findings a person has marked "must fix". */
  mustFix: z.number().int().min(0),
  /** Findings nobody has answered yet, at every risk level. */
  undecided: z.number().int().min(0),
  /** Of those, the high-risk ones. */
  undecidedHigh: z.number().int().min(0),
  dismissed: z.number().int().min(0),
});
export type SlicePullRequestReview = z.infer<typeof SlicePullRequestReviewSchema>;

/** The reviews of a slice's pull requests, added up. */
export const SliceReviewTotalsSchema = z.object({
  /** Every pull request listed, whether or not its review could be read. */
  pullRequests: z.number().int().min(0),
  /** Those with a review, out of date or not. */
  reviewed: z.number().int().min(0),
  /** Those of the reviewed whose pull request has had commits since. */
  outOfDate: z.number().int().min(0),
  /** Those of the reviewed, and not out of date, in which the model did not run: the rules alone looked. */
  rulesOnly: z.number().int().min(0).default(0),
  findings: z.number().int().min(0),
  mustFix: z.number().int().min(0),
  /** Findings nobody has answered yet, at every risk level. */
  undecided: z.number().int().min(0),
  /** Of those, the high-risk ones. */
  undecidedHigh: z.number().int().min(0),
});
export type SliceReviewTotals = z.infer<typeof SliceReviewTotalsSchema>;

/** A pull request as a slice's page needs it: where it is and how far along, never its text. */
export const SlicePullRequestSchema = z.object({
  repo: z.string().min(1),
  number: z.number().int().min(1),
  title: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  /** Null when source control gave no address that is safe to link to. */
  url: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  /** The slice or task keys it mentions in its title, branch name or description. */
  mentions: z.array(z.string()),
  /** Null or absent when the review module is off, or when the review could not be read. */
  review: SlicePullRequestReviewSchema.nullable().optional(),
});
export type SlicePullRequest = z.infer<typeof SlicePullRequestSchema>;

export const SlicePullRequestsResponseSchema = z.object({
  /** False when no source control is configured: then there is nothing to show and nothing wrong. */
  configured: z.boolean(),
  /** By repo, then by number. */
  pullRequests: z.array(SlicePullRequestSchema),
  /** What could not be searched, as plain sentences. */
  notes: z.array(z.string()),
  /** Null when the review module is off or no source control is configured. */
  reviewTotals: SliceReviewTotalsSchema.nullable().default(null),
});
export type SlicePullRequestsResponse = z.infer<typeof SlicePullRequestsResponseSchema>;

/** The most blockers a board card or a release row lists; the rest are counted. */
export const MAX_CARD_BLOCKERS = 5;
/** A flag's description is prose of any length in a plan; a release row shows this much of it. */
export const MAX_FLAG_DESCRIPTION = 300;

/** One thing in the way, and what it is in the way of. */
export const BoardBlockerSchema = z.object({
  /** What is blocked: the slice's own key, or the key of one of its tasks. */
  on: z.string().min(1),
  /** The ticket in the way, or null when the tracker only says "blocked". */
  key: z.string().min(1).nullable(),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
});
export type BoardBlocker = z.infer<typeof BoardBlockerSchema>;

/**
 * Whether the server would move this card at all, so that a page offers a move exactly where the
 * server would make one: false, with why, for a story shown together with others as one slice.
 * It says nothing of the workflow or of the person: those are Jira's to say when a move is tried.
 */
function movable() {
  return {
    /** Said only when it is false: a card that says nothing is one the server would move. */
    movable: z.literal(false).optional(),
    /** Why not, in one sentence a page can show. Only with `movable: false`. */
    movableWhy: z.string().max(300).optional(),
  };
}

/** The most tasks a board card lists; the rest are counted. */
export const MAX_CARD_TASKS = 50;
/**
 * The most tasks listed across every card of one board answer. Slices nearest to done keep theirs;
 * past this the rest are counted on their cards and the answer says tasks were left out.
 */
export const MAX_BOARD_TASKS = 2000;

/** One task of a slice, as the Team board shows it in the column of its own stage. */
export const BoardTaskSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
  stage: StageSchema,
  /** Null when the task names no repo. */
  repo: z.string().min(1).nullable(),
  /** The task's ticket in the tracker. Null when there is nowhere to open it. */
  url: LinkUrlSchema.nullable(),
  /** The task's own blockers, the first few of them. */
  blockers: z.array(BoardBlockerSchema).max(MAX_CARD_BLOCKERS),
  /** Every blocker the task has, listed or not. */
  blockerCount: z.number().int().min(0),
  /** For a task of a slice shown from several stories: the platform of the story it is, or is under. */
  platform: z.string().min(1).max(30).optional(),
  /** The risk tier the task was created with, where it carries one. A board marks high and nothing else. */
  risk: RiskTierSchema.optional(),
  ...movable(),
});
export type BoardTask = z.infer<typeof BoardTaskSchema>;

/** A slice as a card on a board: enough to find it and see how it stands, never its intent. */
export const BoardCardSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  stage: StageSchema,
  /** The slice's ticket in the tracker. Null when there is nowhere to open it. */
  url: LinkUrlSchema.nullable(),
  featureKey: z.string().min(1).nullable(),
  /** Null when the slice has no feature, or the feature could not be read. */
  feature: FeatureSchema.nullable(),
  progress: SliceProgressSchema,
  /** The slice's own blockers first, then its tasks', the task nearest to done first. */
  blockers: z.array(BoardBlockerSchema).max(MAX_CARD_BLOCKERS),
  /** Every blocker the slice and its tasks have, listed or not. */
  blockerCount: z.number().int().min(0),
  /**
   * Whole days since the tracker last recorded a change, when that is the board's threshold or more.
   * Null when it is not stale, when the time is unknown, and where nothing can be stuck (backlog,
   * and work that is done for the team).
   */
  staleDays: z.number().int().min(0).nullable(),
  /**
   * The slice's tasks, by key: the first of them, as many as a card lists. Fewer, or none, when the
   * whole answer has reached `MAX_BOARD_TASKS`.
   */
  tasks: z.array(BoardTaskSchema).max(MAX_CARD_TASKS),
  /** How many more tasks the slice has than are listed. Progress counts them all. */
  tasksMore: z.number().int().min(0),
  ...movable(),
  /**
   * Said only for a slice shown from several stories that the server would move: the keys of
   * those stories, which move together. A page uses it to say what a move would do to a limit
   * that counts tasks; it is never sent back as what to move.
   */
  stories: z.array(z.string().min(1).max(100)).max(GROUP_MOVE_CAP).optional(),
  /**
   * Said only for work that is not a slice: a spike, or enabling work. A board shows it with a
   * plain marker. It counts against a column's limit like any work.
   */
  kind: z.enum(['spike', 'enabling']).optional(),
  /**
   * Said by the slice board: how many of the slice's changes are merged, waiting for review and
   * being built, in plain words, read from its tasks. No reviewer is named: no login is read here.
   */
  changes: z.string().max(200).optional(),
  /** The team that owns the slice. Null: no team has claimed it. Said by the slice board only. */
  owningTeam: z.string().min(1).nullable().optional(),
});
export type BoardCard = z.infer<typeof BoardCardSchema>;

/** The most defects one board answer lists; the rest are counted, and the answer says so. */
export const MAX_BOARD_DEFECTS = 200;

/** A defect as a card on the Team board, in the column of its own stage. */
export const BoardDefectSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
  stage: StageSchema,
  /** The defect's ticket in the tracker. Null when there is nowhere to open it. */
  url: LinkUrlSchema.nullable(),
  /** The tracker's name for the priority. Null when it gives none. */
  priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  /** Fix first: it goes in the first row of the board. */
  urgent: z.boolean(),
  /** Null when no team owns it: it needs routing, and is shown to every team until it has one. */
  owningTeam: z.string().min(1).nullable(),
  featureKey: z.string().min(1).nullable(),
  /** The defect's own blockers, the first few of them. */
  blockers: z.array(BoardBlockerSchema).max(MAX_CARD_BLOCKERS),
  /** Every blocker the defect has, listed or not. */
  blockerCount: z.number().int().min(0),
  /** As a slice's: whole days since the last recorded change, when that is the threshold or more. */
  staleDays: z.number().int().min(0).nullable(),
  /**
   * For a defect no team owns: the one team whose slices have tasks in a repo its title names. An
   * offer for a person to set in the tracker; nothing is set. Left out when there is none to offer.
   */
  suggestedTeam: DefectSuggestionSchema.optional(),
});
export type BoardDefect = z.infer<typeof BoardDefectSchema>;

/** How many open release defects one answer lists. Past it they are counted, and the answer says how many are not listed. */
export const MAX_OPEN_RELEASE_DEFECTS = 50;

/** A defect raised against a release and still open: its card, and the releases it names. No person. */
export const OpenReleaseDefectSchema = BoardDefectSchema.omit({ staleDays: true }).extend({
  releases: z.array(z.string().min(1).max(MAX_DEFECT_RELEASE_NAME)).max(MAX_DEFECT_RELEASES),
});
export type OpenReleaseDefect = z.infer<typeof OpenReleaseDefectSchema>;

/**
 * The Release board's "Open release defects" column: the defects raised against a release that
 * are still open (not yet proved), urgent first, counted, and counted by priority.
 */
export const OpenReleaseDefectsSchema = z.object({
  /** Every one found, listed or not. */
  count: z.number().int().min(0),
  urgent: z.number().int().min(0),
  /** How many at each priority, in the order they are listed. Null: no priority. */
  byPriority: z
    .array(
      z.object({
        priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
        count: z.number().int().min(1),
      }),
    )
    .max(MAX_OPEN_RELEASE_DEFECTS),
  defects: z.array(OpenReleaseDefectSchema).max(MAX_OPEN_RELEASE_DEFECTS),
  notListed: z.number().int().min(0),
  /** True when the defects could not be read: the count is then not known, which is not "none open". */
  unreadable: z.boolean().default(false),
});
export type OpenReleaseDefects = z.infer<typeof OpenReleaseDefectsSchema>;

/** Beside a release's page: the open defects raised against that release. Advice only. */
export const ReleaseOpenDefectsSchema = OpenReleaseDefectsSchema.extend({
  release: z.string().min(1).max(MAX_DEFECT_RELEASE_NAME),
  /** What is pointed out, in one line. Null when there is none, or defects are not read. */
  words: z.string().min(1).max(400).nullable(),
});
export type ReleaseOpenDefects = z.infer<typeof ReleaseOpenDefectsSchema>;

/** The Release board's four rows, top to bottom. */
export const RELEASE_ROWS = [
  { id: 'deployed', title: 'Deployed' },
  { id: 'proved', title: 'Proved' },
  { id: 'released-on-for-some', title: 'Released, on for some' },
  { id: 'released-on-for-everyone', title: 'Released, on for everyone' },
] as const;
/**
 * The names the release board used before the stage change, read as the ones it uses now: the row
 * and stage ids `ready-for-release` (proved) and `in-release-testing` (deployed, the column that
 * took its place), and the defect-count keys `readyForRelease` and `inReleaseTesting`. Only read;
 * what is written is always the new name.
 */
const OLD_RELEASE_STAGES: Readonly<Record<string, string>> = {
  'ready-for-release': 'proved',
  'in-release-testing': 'deployed',
};
const releaseStageNamed = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && Object.hasOwn(OLD_RELEASE_STAGES, value)
        ? OLD_RELEASE_STAGES[value]
        : value,
    schema,
  );
const oldDefectCountKeys = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { readyForRelease, inReleaseTesting, ...rest } = value as Record<string, unknown>;
  return {
    ...rest,
    ...(readyForRelease !== undefined && !('proved' in rest) ? { proved: readyForRelease } : {}),
    ...(inReleaseTesting !== undefined && !('deployed' in rest) ? { deployed: inReleaseTesting } : {}),
  };
};

export const MAX_RELEASE_ROW_KEYS = 100;
export const ReleaseBoardRowSchema = z.object({
  id: releaseStageNamed(z.enum(['deployed', 'proved', 'released-on-for-some', 'released-on-for-everyone'])),
  title: z.string().min(1).max(60),
  /** Every slice in the row, listed or not. */
  count: z.number().int().min(0),
  keys: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_ROW_KEYS),
  notListed: z.number().int().min(0),
});
export type ReleaseBoardRow = z.infer<typeof ReleaseBoardRowSchema>;

export const BoardColumnSchema = z.object({
  stage: StageSchema,
  /**
   * What a limit is held against: how many tasks or slices (by `countBy`) are at this stage, and
   * every defect at it, each counted once.
   */
  count: z.number().int().min(0),
  /** How many of `count` are defects. Zero from a server that reads none. */
  defects: z.number().int().min(0).default(0),
  /**
   * Defects at this stage that are shown and are not in `count`: those with no owning team, on one
   * team's board. Zero when every team is shown, and where the tracker knows no teams.
   */
  defectsNotCounted: z.number().int().min(0).default(0),
  /**
   * How many of the defects at this stage are to be fixed first, counted against the limit or not
   * and listed or not: what the page says of "urgent" is never made from the listed cards alone.
   */
  defectsUrgent: z.number().int().min(0).default(0),
  /** Null when the column has no limit. */
  limit: z.number().int().min(1).nullable(),
  /**
   * True when the limit is the book's suggestion, in use because the team set none for the
   * column. Absent when the team set the limit, and when there is none.
   */
  limitSuggested: z.literal(true).optional(),
  /** An unlimited column is always 'under'. */
  state: z.enum(['under', 'at', 'over']),
});
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

/** The board to look across: its columns in workflow order and a card for every slice in flight. */
/** How many open incidents the Team board's top row lists, and how many repos it asks about their build. */
export const MAX_TOP_ROW_INCIDENTS = 20;
export const MAX_TOP_ROW_REPOS = 5;

/**
 * The Team board's top row, above the lanes: the open production incidents, and the state of the
 * main line's latest build. Advice only, and no person is on it.
 */
export const BoardTopRowSchema = z.object({
  /** When this was read: the row says how fresh it is. */
  asOf: z.iso.datetime(),
  incidents: z.object({
    /** False when the tracker recognises no incident: nothing is then known, which is not "none open". */
    recognised: z.boolean(),
    /** Every open incident, listed or not. */
    count: z.number().int().min(0),
    listed: z
      .array(
        z.object({
          key: z.string().min(1).max(100),
          title: z.string().min(1).max(300),
          url: LinkUrlSchema.nullable(),
          stage: StageSchema.nullable(),
          /** True when no team owns it: every team is shown it. */
          noTeam: z.boolean(),
        }),
      )
      .max(MAX_TOP_ROW_INCIDENTS),
    notListed: z.number().int().min(0),
    notes: z.array(z.string().max(400)).max(5),
  }),
  build: z.object({
    state: z.enum(['green', 'red', 'not-known']),
    /** The whole of it in a sentence or two: where it is red and since when, or why it is not known. */
    words: z.string().min(1).max(900),
    /**
     * When the oldest reading of a build the row rests on was made: the server holds them for a
     * short time, and the row says "as of". Null when no reading is in hand.
     */
    asOf: z.iso.datetime().nullable().default(null),
    repos: z
      .array(
        z.object({
          repo: z.string().min(1).max(200),
          /** The main-line branch that was found. Null when none was. */
          branch: z.string().min(1).max(200).nullable(),
          state: z.enum(['green', 'red', 'not-known']),
          redSince: z.iso.datetime().optional(),
          /** True when no green build was found among the commits looked at. */
          redSinceAtLeast: z.boolean().optional(),
          /** True when the code host has not answered yet: not known yet, and still being read. */
          pending: z.boolean().optional(),
          /** For a repo whose state is not known: why, in a few plain words. Never the code host's own text. */
          why: z.string().min(1).max(200).optional(),
          /** What reached the main line after it went red, oldest first. Advice only. */
          mergedWhileRed: z
            .array(z.object({ title: z.string().min(1).max(200), at: z.iso.datetime() }))
            .max(20),
        }),
      )
      .max(MAX_TOP_ROW_REPOS),
  }),
});
export type BoardTopRow = z.infer<typeof BoardTopRowSchema>;

export const BoardColumnsResponseSchema = z.object({
  asOf: z.iso.datetime(),
  /** What the limits count. Cards are always slices. */
  countBy: z.enum(['task', 'slice']),
  staleAfterDays: z.number().int().min(1),
  /** Every stage but released, left to right. */
  columns: z.array(BoardColumnSchema),
  /** By stage, left to right, then by key. */
  cards: z.array(BoardCardSchema),
  /**
   * The defects on the Team board: urgent first, then the most recently updated, then by key. None
   * past proved, and none from a tracker that reads no defects.
   */
  defects: z.array(BoardDefectSchema).max(MAX_BOARD_DEFECTS).default([]),
  /** Defects past proved and not yet released: on the Release board, and said here in words. */
  defectsPastBoard: z.number().int().min(0).default(0),
  /**
   * False when the tracker has no way to say which team owns a defect. A defect with no team is
   * then nothing to remark on: nobody could have routed it.
   */
  teamsKnown: z.boolean().default(true),
  /**
   * Present only when a team has more slices in build than `board.activeSlicesLimit`: those
   * teams, each with the slices counted. Advice; the gate `two-active-slices` asks at the move.
   */
  /**
   * The top row, above the lanes: open production incidents and the state of the main line's
   * build. Left out when it could not be made at all; the board is then as it was.
   */
  topRow: BoardTopRowSchema.optional(),
  activeSlices: ActiveSlicesSchema.optional(),
  /**
   * Said by the slice board: the team's slice limit, how many of its slices are from Specifying to
   * In testing, and where the limit came from. `suggested` is true when nobody set it.
   */
  /**
   * Said by the slice board: the defects and the slices in progress (Planning to In testing), and a
   * line of advice when defects are more. Advice only.
   */
  defectShare: DefectShareSchema.optional(),
  sliceLimit: z
    .object({
      limit: z.number().int().min(1).nullable(),
      used: z.number().int().min(0),
      suggested: z.boolean(),
    })
    .optional(),
  /**
   * Said by the slice board: the team's review limit (`board.reviewLimit`; null when it is off) and
   * how many changes (tasks In review) of its slices are waiting. Counted by change, never by
   * person. Advice only: nothing is refused for being over it.
   */
  reviewLimit: z
    .object({
      limit: z.number().int().min(1).nullable(),
      waiting: z.number().int().min(0),
    })
    .optional(),
  /**
   * Said by the slice board: the Committed list is in one shared rank order, and how many slices
   * another team has claimed are not shown on this page.
   */
  committed: z
    .object({
      ranked: z.boolean(),
      claimedByOthers: z.number().int().min(0),
    })
    .optional(),
  problems: z.array(TrackerProblemSchema),
});
export type BoardColumnsResponse = z.infer<typeof BoardColumnsResponseSchema>;

/**
 * The upstream board: what has been committed to. A card for every slice in flight and for every
 * slice released within `releasedWithinDays`, as many as the tracker's own limits allow; when the
 * tracker cut either list, `problems` says so.
 */
/**
 * A slice on the upstream board: the board card without its tasks, which that board does not draw,
 * and with the slice's rank, which is what puts that board in the order of commitment.
 */
export const UpstreamCardSchema = BoardCardSchema.omit({ tasks: true, tasksMore: true }).extend({
  /** Where the slice stands in the tracker's order of priority: see `compareRank`. Null when it has none. */
  rank: RankSchema.nullable(),
  /** True for a slice whose title does not follow the name form. Left out otherwise: a card says nothing of it. */
  nameOff: z.literal(true).optional(),
  /**
   * The team the slice is owned by, which puts it in that team's row of Claimed, Released and
   * Closed. Null for a slice no team owns; left out where the answer does not say.
   */
  team: z.string().min(1).nullable().optional(),
});
export type UpstreamCard = z.infer<typeof UpstreamCardSchema>;

/**
 * The most cards one upstream answer carries: as many slices in flight as a tracker may be set to
 * list (5,000) and the hundred released that it lists beside them. The server cuts to this and says so.
 */
export const MAX_UPSTREAM_CARDS = 5100;

/** What a team has claimed against its limit: one or two slices a team, where a limit is set. */
export const ClaimedTeamSchema = z.object({
  /** The team's name; null for the slices no team owns. */
  team: z.string().min(1).nullable(),
  /** Slices claimed: in build until out, counted before any cut. */
  count: z.number().int().min(0),
  /** The team's limit, one or two. Null where none is set for it. */
  limit: z.union([z.literal(1), z.literal(2)]).nullable(),
  /** Null where there is no limit to be under or over. */
  state: z.enum(['under', 'at', 'over']).nullable(),
});
export type ClaimedTeam = z.infer<typeof ClaimedTeamSchema>;

/**
 * Claimed, team by team, and the board's total. The board's limit is the sum of the teams'
 * limits (`teams`); where only the single `board.upstreamLimit` is set it is that number
 * (`upstreamLimit`), and no team has a limit of its own.
 */
export const ClaimedSchema = z.object({
  /** One row for each team that has claimed work or has a limit, by name, the slices no team owns last. */
  teams: z.array(ClaimedTeamSchema).max(1000),
  total: z.object({
    count: z.number().int().min(0),
    /** Null where there is none, and where a team with claimed work has no limit so that no sum is the board's. */
    limit: z.number().int().min(1).nullable(),
    state: z.enum(['under', 'at', 'over']).nullable(),
    /** Where the limit came from. */
    source: z.enum(['teams', 'upstreamLimit', 'none']),
    /** How many teams with claimed work have no limit of their own, where limits are per team. Nought where there is one limit for the board, or none. */
    teamsWithoutLimit: z.number().int().min(0),
    /** On a team's page under the board's one limit: how many of `count` (the whole board's) are this team's. */
    thisTeam: z.number().int().min(0).optional(),
  }),
});
export type Claimed = z.infer<typeof ClaimedSchema>;

/** A feature as a card in Proposed or Selected: drawn with a dashed edge, never as a slice. A sliced feature is no card. */
export const UpstreamFeatureCardSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
  url: LinkUrlSchema.nullable(),
  /** The column it is in. */
  stage: z.enum(['proposed', 'being-sliced']),
  /** `feature`: the feature's own stage put it here. `slices`: the tracker could not say, so its slices did. */
  basis: z.enum(['feature', 'slices']),
  /** Its slices still in Proposed or Selected, in order, as many as a card lists: each with the controls a slice has. */
  slices: z.array(UpstreamCardSchema).max(MAX_FEATURE_CARD_SLICES),
  /** How many such slices it has in all. */
  sliceCount: z.number().int().min(0),
  /** How many more than are listed. */
  slicesMore: z.number().int().min(0),
  /** It has slices in this view and none has an owning team: flagged on the card, set in the tracker. */
  unowned: z.boolean().default(false),
  /** Said only when the server would not move this feature from the board. */
  ...movable(),
});
export type UpstreamFeatureCard = z.infer<typeof UpstreamFeatureCardSchema>;

export const UpstreamResponseSchema = z.object({
  asOf: z.iso.datetime(),
  staleAfterDays: z.number().int().min(1),
  /** How far back the released slices go: the setting `board.releasedWithinDays`. */
  releasedWithinDays: z.number().int().min(1).max(90),
  /**
   * By stage, left to right, then by key: not an order of priority. Each card carries its rank,
   * and whoever draws the board puts the cards in that order with `compareRank`. A slice not yet
   * committed that is listed on a feature's card is not here: it is there. A slice in Sliced is
   * here, as a card of its own, and names its feature.
   */
  cards: z.array(UpstreamCardSchema).max(MAX_UPSTREAM_CARDS),
  /**
   * The features not yet sliced (Proposed and Selected), in column order. Read apart from the
   * slices, in a bounded reading. A feature with a slice in Sliced has no card: its slices have.
   */
  features: z.array(UpstreamFeatureCardSchema).max(MAX_FEATURE_CARDS).default([]),
  /**
   * Whether the features could be read at all. `not-listed`: this tracker lists none, so a
   * feature nobody has sliced is not shown. `unavailable`: the reading failed, and `problems` says why.
   */
  featuresRead: z.enum(['read', 'not-listed', 'unavailable']).default('read'),
  /** The features read and not drawn for a reason that is not that they are past discovery: counted, never dropped silently. */
  featuresNotShown: z
    .object({ cut: z.number().int().min(0), unplaced: z.number().int().min(0) })
    .default({ cut: 0, unplaced: 0 }),
  /**
   * The features in Selected against the limit on Selected, counted before any cut. `suggested`:
   * nobody set `board.selectedLimit`, so the book's number is in use. Over it, slicing runs ahead of delivery.
   */
  selected: z
    .object({
      count: z.number().int().min(0),
      limit: z.number().int().min(1),
      suggested: z.boolean(),
      state: z.enum(['under', 'at', 'over']),
    })
    .optional(),
  /**
   * The slices claimed (specifying to proved), team by team, counted before any cut and whatever
   * the page filters. Counts only: the limit on Claimed is on each team's own board, because a
   * finished slice waits here until it is deployed, so nothing here is over or under anything.
   */
  claimed: z.object({
    count: z.number().int().min(0),
    teams: z
      .array(z.object({ team: z.string().min(1).nullable(), count: z.number().int().min(0) }))
      .max(1000),
  }),
  /**
   * Present only when a team has more slices shaped and not started than `board.shapedLimit`, and
   * only where saying so reads nothing more: with the Specify module off. With it on, a page asks
   * `GET /api/shaped-ahead` beside the board. Advice, and no gate.
   */
  shaped: ShapedAheadSchema.optional(),
  /**
   * Present only when some slice shown is not named in the form (`board.sliceNameForm`): how
   * many, counted before any cut, and the first few. Advice.
   */
  names: SliceNamesSchema.optional(),
  /**
   * Present only where `board.improvementAgeWeeks` is set: the improvement slices near the top of
   * Committed that have waited longer than that, and how many whose wait is not known. Advice: the
   * rule the team agreed puts them at the top, and nothing here moves one.
   */
  improvement: ImprovementWaitingSchema.optional(),
  problems: z.array(TrackerProblemSchema),
});
export type UpstreamResponse = z.infer<typeof UpstreamResponseSchema>;

/**
 * What the plan kept on a slice says about releasing it. `none`: no plan is kept there. `unreadable`:
 * the tracker could not be asked. `not-read`: the view reads only so many plans, and this was past them.
 */
export const ReleasePlanSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('kept'),
    /** The flag the plan says keeps the slice dark. Null when the plan names none. */
    flag: z
      .object({ name: z.string().max(300), description: z.string().max(MAX_FLAG_DESCRIPTION) })
      .nullable(),
    /** The tasks in the plan, and how many of them say they merge dark. */
    tasks: z.number().int().min(0),
    mergeDark: z.number().int().min(0),
  }),
  z.object({ state: z.literal('none') }),
  z.object({ state: z.literal('unreadable') }),
  z.object({ state: z.literal('not-read') }),
]);
export type ReleasePlan = z.infer<typeof ReleasePlanSchema>;

export const ReleaseTaskSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  stage: StageSchema,
  url: LinkUrlSchema.nullable(),
});

/** The most released slices the release board lists, most recently updated first; the rest are counted. */
export const MAX_RELEASED_LISTED = 100;

/**
 * The most slices one release answer carries, the released among them: as many slices in flight as
 * a tracker may be set to list (5,000) and the released that are listed. The server cuts to this and says so.
 */
export const MAX_RELEASE_SLICES = 5000 + MAX_RELEASED_LISTED;

export const ReleaseSliceSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  /**
   * The release board's three columns; a closed slice is shown in Released, and says so. A slice in
   * testing or handed over is the team board's.
   */
  stage: releaseStageNamed(z.enum(['proved', 'deployed', 'released', 'closed'])),
  url: LinkUrlSchema.nullable(),
  featureKey: z.string().min(1).nullable(),
  feature: FeatureSchema.nullable(),
  progress: SliceProgressSchema,
  /**
   * When the tracker last recorded a change: for a released slice, the nearest thing there is to
   * when it was released. Null when the tracker does not say.
   */
  updatedAt: z.iso.datetime().nullable(),
  /** The slice's tasks by repo, in repo order; tasks that name no repo come last, under null. */
  repos: z.array(z.object({ repo: z.string().min(1).nullable(), tasks: z.array(ReleaseTaskSchema) })),
  blockers: z.array(BoardBlockerSchema).max(MAX_CARD_BLOCKERS),
  blockerCount: z.number().int().min(0),
  /** Null when the plan module is off, and for a released slice: then no plan is looked for. */
  plan: ReleasePlanSchema.nullable(),
  ...movable(),
  /** Said only for work that is not a slice: a spike, or enabling work. Shown with a plain marker. */
  kind: z.enum(['spike', 'enabling']).optional(),
});
export type ReleaseSlice = z.infer<typeof ReleaseSliceSchema>;

/**
 * The most defects one release answer lists at each of its two stages; the rest are counted, and
 * the answer says so. Each stage has its own room, so that neither can squeeze the other out.
 */
export const MAX_RELEASE_STAGE_DEFECTS = 200;
/** The most defects one release answer lists in all: both stages full. */
export const MAX_RELEASE_DEFECTS = 2 * MAX_RELEASE_STAGE_DEFECTS;

/** Every defect at one stage of the Release board, listed or not, and how many of them are urgent. */
const ReleaseStageDefectsSchema = z.object({
  count: z.number().int().min(0),
  urgent: z.number().int().min(0),
});

/**
 * A defect as a card on the Release board: the Team board's card with when it was last updated in
 * place of how long it has gone without a change, since nothing here is called stale.
 */
export const ReleaseDefectSchema = BoardDefectSchema.omit({ staleDays: true }).extend({
  /** The two columns that hold defects. A released defect is not shown: there is no Released column for defects. */
  stage: releaseStageNamed(z.enum(['proved', 'deployed'])),
  /** When the tracker last recorded a change. Null when it does not say. */
  updatedAt: z.iso.datetime().nullable(),
});
export type ReleaseDefect = z.infer<typeof ReleaseDefectSchema>;

/**
 * The release board: what is proved, what is deployed (every part in production, not yet switched on),
 * and what was released lately. Nothing here releases anything.
 */
export const ReleaseResponseSchema = z.object({
  /**
   * Deployed, then proved, each by key: nearest to release first, the order
   * plans are read in. Then the released, most recently updated first.
   */
  slices: z.array(ReleaseSliceSchema).max(MAX_RELEASE_SLICES),
  /**
   * The defects proved and deployed: urgent first, then the most recently
   * updated, then by key, at most `MAX_RELEASE_STAGE_DEFECTS` of each stage. None that is released,
   * and none from a tracker that reads no defects.
   */
  defects: z.array(ReleaseDefectSchema).max(MAX_RELEASE_DEFECTS).default([]),
  /**
   * Every defect at each of the two stages, listed or not, and how many of them are urgent: never
   * fewer than `defects` holds there. What the page counts comes from here, not from the cards.
   */
  defectCounts: z
    .preprocess(
      oldDefectCountKeys,
      z.object({
        proved: ReleaseStageDefectsSchema,
        deployed: ReleaseStageDefectsSchema,
      }),
    )
    .default({
      proved: { count: 0, urgent: 0 },
      deployed: { count: 0, urgent: 0 },
    }),
  /**
   * False when the tracker has no way to say which team owns a defect. A defect with no team is
   * then nothing to remark on: nobody could have routed it.
   */
  teamsKnown: z.boolean().default(true),
  /** The "Open release defects" column. Left out by a tracker that reads no defects. */
  openDefects: OpenReleaseDefectsSchema.optional(),
  released: z.object({
    /** `board.releasedWithinDays`: how far back a released slice is still listed. */
    withinDays: z.number().int().min(1).max(90),
    /** How many released slices in that window were past `MAX_RELEASED_LISTED`. */
    notListed: z.number().int().min(0),
  }),
  /** Work the team still holds that is on its way here: said as a count, shown on the team board. */
  comingNext: z.object({ inTesting: z.number().int().min(0) }),
  plans: z.object({
    /** False when the plan module is off. */
    read: z.boolean(),
    /** How many slices not yet released were past the number of plans this view reads. */
    notRead: z.number().int().min(0),
  }),
  problems: z.array(TrackerProblemSchema),
});
export type ReleaseResponse = z.infer<typeof ReleaseResponseSchema>;

/** The teams a person can choose between, and the one shown when they have not chosen. */
export const TeamsResponseSchema = z.object({
  /** Teams that own a slice in flight, in alphabetical order. Empty when the tracker records no teams. */
  teams: z.array(z.string()),
  defaultTeam: z.string().nullable(),
});
export type TeamsResponse = z.infer<typeof TeamsResponseSchema>;

/** The longest plan text that is taken or handed back: a pasted plan and a drafted one alike. */
export const MAX_PLAN_TEXT_CHARS = 200_000;

/** Whether a plan can be drafted for a slice from here, and if not, why. */
export const PlanDraftAvailabilitySchema = z.object({
  available: z.boolean(),
  /** What the configured agent is called, when one is configured. */
  agent: z.string().nullable(),
  /** The repos the agent would read: the configured checkouts of the repos the slice's tasks name. */
  repos: z.array(z.string()),
  /** True when no task names a repo yet, so every configured checkout would be read. */
  allCheckouts: z.boolean(),
  /** When not available: why, in one sentence a page can show. */
  reason: z.string().nullable(),
  /**
   * Who says the agent's command only reads: "preset" when it is one Rangefinder keeps, "config"
   * when a person wrote it out and so vouches for it. Null when there is no such command.
   */
  readOnlyBy: z.enum(['preset', 'config']).nullable().default(null),
  /**
   * Set when plans are drafted on the server itself: where file contents the model asks for are
   * sent, and each repo the server would clone, with how fresh its copy is. Null everywhere else.
   */
  server: z
    .object({
      /** The host of the model API: what the model asks to read is sent there. */
      modelHost: z.string().nullable(),
      /** True when no task names a repo yet, so the repos an admin listed by hand would be read. */
      listedOnly: z.boolean(),
      /** How many more plans the person asking may have drafted today. Null when it is not known. */
      leftToday: z.number().int().nonnegative().nullable().default(null),
      repos: z.array(
        z.object({
          name: z.string(),
          /** Where it is cloned from, as host/owner/repo. */
          from: z.string(),
          ref: z.string().nullable(),
          /** When the server's copy was last fetched; null when it has none yet. */
          fetchedAt: z.iso.datetime().nullable(),
        }),
      ),
    })
    .nullable()
    .default(null),
});
export type PlanDraftAvailability = z.infer<typeof PlanDraftAvailabilitySchema>;

/**
 * A plan an agent drafted after reading the repos. Text for a person to read and change: it has
 * been kept nowhere, checked by nothing and approved by nobody.
 */
export const PlanDraftResponseSchema = z.object({
  plan: z.string().max(MAX_PLAN_TEXT_CHARS),
  draftedBy: z.string(),
  repos: z.array(z.string()),
  tookMs: z.number().int().nonnegative(),
  /** What the person should know of the draft: that it does not read as a plan yet, say. */
  notices: z.array(z.string()).default([]),
});
export type PlanDraftResponse = z.infer<typeof PlanDraftResponseSchema>;

/** The context pack for a slice, for a person who gives it to an agent of their own by hand. */
/** One line of the check of a context pack: is it clear, can the agent act, is it true, is it lean, should it have this. */
export const PackLineSchema = z.object({
  id: z.enum(['clear', 'can-act', 'true', 'lean', 'should-have']),
  label: z.string().max(40),
  status: z.enum(['met', 'not met', 'not checked']),
  why: z.string().max(700),
});
export type PackLineResponse = z.infer<typeof PackLineSchema>;

export const PlanContextResponseSchema = z.object({
  text: z.string(),
  /** The repos whose guidance files are in it. */
  repos: z.array(z.string()),
  notices: z.array(z.string()).default([]),
  /**
   * The check of the pack, for the person to read before they give it to an agent: five lines.
   * It advises: the pack is given whatever the lines say.
   */
  check: z.array(PackLineSchema).max(5).default([]),
});
export type PlanContextResponse = z.infer<typeof PlanContextResponseSchema>;

/** A reviewer's name as an approver types it, and the line that says why none is named. */
export const MAX_REVIEWER_NAME = 120;
export const MAX_NO_REVIEWER_WHY = 300;

/**
 * Who might review each medium and high task of a plan: names from commit history, for the
 * person approving to pick from or ignore. Shown on the plan's page at approval and nowhere
 * else: never in a report, a roadmap or a board.
 */
export const PlanReviewerSuggestionsSchema = z.object({
  /** False when source control is not connected, or keeps no history that can be asked. */
  connected: z.boolean(),
  /** What to say when nobody can be suggested at all. */
  note: z.string().max(300).nullable(),
  tasks: z
    .array(
      z.object({
        taskId: z.string().min(1).max(40),
        tier: RiskTierSchema,
        suggestions: z
          .array(
            z.object({
              name: z.string().min(1).max(100),
              login: z.string().min(1).max(100).optional(),
              /** How many of the commits read for the task's files were theirs. */
              commits: z.number().int().min(1),
            }),
          )
          .max(5),
        commitsRead: z.number().int().min(0),
        /** Why nobody is suggested for this task, or that some history was left out. */
        note: z.string().max(300).nullable(),
      }),
    )
    .max(100),
});
export type PlanReviewerSuggestions = z.infer<typeof PlanReviewerSuggestionsSchema>;

/** A plan beside what the rules say of it against the slice as it is now. */
export const CheckedPlanSchema = z.object({
  plan: PlanSchema,
  /** Names exactly this plan. An approval is for one hash and no other. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * For a slice the tracker shows from several stories: the story the plan is on. A save or an
   * approval says it back, with the hash, so that it is made from the plan that was shown.
   */
  on: z.string().min(1).max(100).optional(),
  submittedBy: z.string().nullable(),
  /** What the rules say now, most serious first. The slice may have changed since the plan was written. */
  findings: z.array(PlanFindingSchema),
  routes: z.array(ReviewRouteSchema),
  approval: z
    .object({
      hash: z.string(),
      by: z.string().nullable(),
      /** False when the plan has changed since: the approval was for another version. */
      current: z.boolean(),
    })
    .nullable(),
  /**
   * The reviewer named for each medium and high task when this plan was approved, as its
   * approval note keeps them: a name, or none with the approver's reason where one was given.
   * Left out when this plan is not approved, or its approval says nothing of reviewers.
   */
  reviewers: z
    .array(
      z.object({
        taskId: z.string().min(1).max(40),
        tier: RiskTierSchema,
        name: z.string().min(1).max(MAX_REVIEWER_NAME).nullable(),
        why: z.string().min(1).max(MAX_NO_REVIEWER_WHY).nullable(),
        /** Why this person, as the approver said it. Left out when no reason was given. */
        because: z.string().min(1).max(MAX_NO_REVIEWER_WHY).optional(),
        /** A high task's second reviewer. Left out when none was named. */
        second: z.string().min(1).max(MAX_REVIEWER_NAME).optional(),
      }),
    )
    .max(100)
    .optional(),
  /**
   * Only for a slice the tracker shows from several stories, one for each platform: where each
   * task of the plan would be created on approval. A task goes under the story whose platform
   * has its repo; one with no such story, or more than one, has `under` null and `why` in plain
   * words, and is created only under a story a person picks. An approval says this back, with
   * the person's picks, so that nothing is created that was not shown.
   */
  placement: z
    .object({
      /** The slice's stories, the one it is shown under first, each with its platform. */
      stories: z
        .array(z.object({ key: z.string().min(1).max(100), platform: z.string().min(1).max(30) }))
        .max(50),
      tasks: z
        .array(
          z.object({
            /** The plan's task id. */
            ref: z.string().min(1).max(40),
            under: z.string().min(1).max(100).nullable(),
            platform: z.string().min(1).max(30).nullable(),
            why: z.string().max(600).nullable(),
            /**
             * A task already created for this task id, as the gate log or an approval says:
             * its key and the story it is under. `gone`: that story is no longer one of the
             * slice's, so the task is out of view; it is then not created again unless the
             * person asks for a second copy of it by name.
             */
            already: z
              .object({
                key: z.string().min(1).max(100),
                under: z.string().min(1).max(100),
                gone: z.boolean(),
              })
              .optional(),
          }),
        )
        .max(100),
      /**
       * True when the gate log could not be read, so that a task already created under a story
       * that has left may not be known: each task is then created only when asked for by name.
       */
      unchecked: z.boolean().optional(),
      /** True when the plan is already approved: the tasks are created without approving again. */
      approved: z.boolean().optional(),
    })
    .optional(),
});
export type CheckedPlan = z.infer<typeof CheckedPlanSchema>;

/** A slice's plan as its page needs it: the plan as stored on the ticket, checked against the slice as it is now. */
export const PlanPageResponseSchema = z.object({
  /** False when writing to the tracker is switched off: the plan can then be read but not submitted or approved here. */
  canWrite: z.boolean(),
  /** What a submit or an approval just done had to say for itself. Empty on a plain read. */
  notices: z.array(z.string()).default([]),
  /** Whether a plan can be drafted here. A server that says nothing of it cannot. */
  draft: PlanDraftAvailabilitySchema.default({
    available: false,
    agent: null,
    repos: [],
    allCheckouts: false,
    reason: null,
    readOnlyBy: null,
    server: null,
  }),
  /** Null when no plan has been kept on the slice. */
  plan: CheckedPlanSchema.nullable(),
});
export type PlanPageResponse = z.infer<typeof PlanPageResponseSchema>;

/**
 * What the rules say of a plan that was sent to be checked and nothing more: it has been kept
 * nowhere, so nobody submitted it and nobody approved it.
 */
export const PlanCheckResponseSchema = z.object({
  /** What the reading of the text had to say: parts left out because the format does not have them. */
  notices: z.array(z.string()).default([]),
  plan: CheckedPlanSchema,
});
export type PlanCheckResponse = z.infer<typeof PlanCheckResponseSchema>;

/** One thing that passed through one of Rangefinder's gates for a slice: when, for whom, and what. */
export const GateEntrySchema = z.object({
  /** To the minute, in UTC: that is all the log keeps. */
  at: z.iso.datetime(),
  by: z.string(),
  what: z.string(),
});
export type GateEntry = z.infer<typeof GateEntrySchema>;

/** A slice's gate log as its page needs it, newest first. */
export const GateLogResponseSchema = z.object({ entries: z.array(GateEntrySchema) });
export type GateLogResponse = z.infer<typeof GateLogResponseSchema>;

/**
 * What was found of the signature of one of Rangefinder's notes (docs/signed-notes.md). It is advice:
 * whatever it says, the note is shown and used as it always was.
 */
export const NoteSignatureStateSchema = z.enum(['signed', 'edited', 'before-signing', 'key-unheld']);
export type NoteSignatureState = z.infer<typeof NoteSignatureStateSchema>;

/** The signature state of every note of Rangefinder's on a slice's ticket. `enabled` false: signing is not on, and nothing is shown. */
export const NoteSigningResponseSchema = z.object({
  enabled: z.boolean(),
  notes: z.array(
    z.object({ marker: z.string(), state: NoteSignatureStateSchema, at: z.iso.datetime().nullable() }),
  ),
  /** Comments a person wrote with their own connection (gate comments): theirs, never signed. */
  personal: z.number().int().min(0),
});
export type NoteSigningResponse = z.infer<typeof NoteSigningResponseSchema>;

/** What making, editing or deleting a feature or slice answers: the key of the issue it was made on. */
export const AuthoredResponseSchema = z.object({ key: z.string() });
export type AuthoredResponse = z.infer<typeof AuthoredResponseSchema>;

/**
 * An authoring act that was not made. `code` is one of the port's refusals (or a connection
 * refusal such as `not_connected`), `reason` is a sentence of our own for the person to read:
 * never the tracker's words. `error` repeats `code`, so that this is also an ErrorResponse.
 */
export const AuthoringRefusedResponseSchema = z.object({
  error: z.string(),
  code: z.string(),
  reason: z.string(),
});
export type AuthoringRefusedResponse = z.infer<typeof AuthoringRefusedResponseSchema>;

/** `reason` is one plain sentence a page can show, for the few refusals that need explaining. */
export const ErrorResponseSchema = z.object({
  error: z.string(),
  key: z.string().optional(),
  reason: z.string().optional(),
  /** For a plan's approval that asks for a reviewer or a reason: the plan's ids of the tasks it asks about. */
  tasks: z.array(z.string()).optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
