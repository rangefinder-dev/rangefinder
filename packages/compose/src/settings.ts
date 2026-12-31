import { AzureReposReposSchema } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketReposSchema } from '@rangefinder-dev/adapter-bitbucket';
import { ReposSchema as GitHubReposSchema } from '@rangefinder-dev/adapter-github';
import { GitLabReposSchema } from '@rangefinder-dev/adapter-gitlab';
import {
  FieldIdSchema,
  StageLabelsFileSchema,
  StageLabelsSchema,
  StatusMapSchema,
} from '@rangefinder-dev/adapter-jira';
import { MAX_QUERIES, MAX_QUERY_CHARS, MeasureQueriesSchema } from '@rangefinder-dev/adapter-observability';
import { BoardSummaryFileSchema } from '@rangefinder-dev/board-summary';
import { STAGES, StageSchema, stageWritten } from '@rangefinder-dev/core';
import { isRef } from '@rangefinder-dev/ports';
import type {
  Actor,
  SecretPurpose,
  SettingSchemas,
  StoredOverride,
  StoreProblem,
} from '@rangefinder-dev/store';
import { z } from 'zod';
import { ApiConfigSchema, apiOf } from './api-config.js';
import { AUDIT_STREAM_SECRET, AuditStreamSchema, RetentionDaysSchema } from './audit-log.js';
import {
  AgentJobsConfigSchema,
  MemberDomainsSchema,
  MemberEmailsSchema,
  operateSettings,
  prActionsSettings,
  type RangefinderConfig,
  RangefinderConfigSchema,
  ServerDraftModelSchema,
  ServerDraftReposSchema,
  type SettingProblem,
  serverDraftModelProblems,
  serverDraftReposProblems,
} from './config.js';
import { movesOf } from './moves.js';
import { ScimConfigSchema, scimOf } from './scim-config.js';
import { TENANT_HEADERS_SECRET, TenantTelemetrySchema } from './tenant-exporter.js';

/**
 * The settings that may be changed from the app, and nothing else may be. Each is one entry here:
 * the key as the config file spells it, the schema the file itself uses for that value, and how to
 * read it from a config and write it into one. The file gives the default; a stored value
 * overrides it; removing the stored value returns to the file's.
 *
 * Anything that decides who may do what, where data comes from or goes to, or whether Rangefinder
 * may write, is deliberately not here: see docs/settings.md.
 */
export interface SettingDefinition {
  /** The setting's place in the config file, dotted. */
  readonly key: string;
  readonly label: string;
  /** One line, for the settings page. */
  readonly description: string;
  readonly schema: z.ZodType;
  /** The value in `config`, or why the setting means nothing for this deployment. */
  read(config: RangefinderConfig): { value: unknown } | { whyNot: string };
  /** A copy of `config` with the value in place. Only called with a value the schema passed, where the setting applies. */
  write(config: RangefinderConfig, value: unknown): RangefinderConfig;
  /**
   * What the file's own bounds have against a value the schema passed: a host the file does not
   * allow, say. Asked when a value is saved and again whenever it is read, so a row put in the
   * store by hand gains nothing. Left out for a setting the file sets no bounds on.
   */
  check?(file: RangefinderConfig, value: unknown): SettingProblem[];
  /** The form that suits it, for a setting whose shape alone does not say. */
  hint?: SettingHint;
  /** The words for a deployment whose code host is not the one the fixed words name. Left out: the fixed ones. */
  words?(config: RangefinderConfig): { label: string; description: string } | null;
  /**
   * The secrets a value names, each with the one purpose it must have been set for. Whoever saves
   * the value checks that each is in the vault for that purpose; whoever uses it checks again.
   */
  secrets?(value: unknown): NamedSecret[];
  /**
   * What a value sent to the app may be, where that is more than `schema` takes: another spelling
   * that reads as the same value. What it reads as is what is kept. Left out, it is `schema`.
   */
  stored?: z.ZodType;
  /** The parts of the config's value for this setting that nobody set: the book's suggestions. */
  suggested?(config: RangefinderConfig): string[];
}

export interface NamedSecret {
  /** Where in the value the name is, dotted; empty for the value as a whole. */
  path: string;
  name: string;
  purpose: SecretPurpose;
}

function define<S extends z.ZodType>(entry: {
  key: string;
  label: string;
  description: string;
  schema: S;
  read(config: RangefinderConfig): { value: z.output<S> | null } | { whyNot: string };
  write(config: RangefinderConfig, value: z.output<S>): RangefinderConfig;
  check?(file: RangefinderConfig, value: z.output<S>): SettingProblem[];
  hint?: SettingHint;
  words?(config: RangefinderConfig): { label: string; description: string } | null;
  secrets?(value: z.output<S>): NamedSecret[];
  suggested?(config: RangefinderConfig): string[];
  stored?: z.ZodType<z.output<S>>;
}): SettingDefinition {
  const { check, secrets } = entry;
  return {
    ...entry,
    write: (config, value) => entry.write(config, value as z.output<S>),
    ...(check
      ? { check: (file: RangefinderConfig, value: unknown) => check(file, value as z.output<S>) }
      : {}),
    ...(secrets ? { secrets: (value: unknown) => secrets(value as z.output<S>) } : {}),
  };
}

// The schemas are the config file's own, taken from where it defines them, so that the app and
// the file can never disagree about what a value may be.
const board = BoardSummaryFileSchema.shape;
const jira = RangefinderConfigSchema.shape.tracker.options[2].shape;
const jobs = AgentJobsConfigSchema.shape;

/**
 * Every column, each a number or null. The file may leave columns out and take the book's
 * defaults; a change from the app may not, so that what was sent is exactly what is stored and
 * what the history shows, and never a value the sender did not see.
 */
const wholeLimits = z.strictObject(
  Object.fromEntries(
    Object.entries(board.limits.unwrap().shape).map(([column, limit]) => [column, limit.unwrap()]),
  ),
) as unknown as z.ZodType<RangefinderConfig['board']['limits']>;

/** Why the labels cannot be changed in the app while moves are on, with what the file has, so the page still shows them. */
function fileOnlyLabels(labels: Record<string, string | undefined>): string {
  const held = Object.entries(labels).flatMap(([stage, label]) =>
    label === undefined
      ? []
      : [`${stage === 'being-sliced' ? stageWritten('being-sliced') : stage} is ${label}`],
  );
  return `It is set in the config file while moves are on (tracker.moves): a move writes these labels to Jira as the person who makes it, so which labels they are is not something the app can change. The config file has: ${
    held.length === 0 ? 'no label for any stage' : held.join(', ')
  }.`;
}

const NOT_GITHUB =
  'It is a setting of the GitHub, GitLab, Bitbucket or Azure Repos connection, and source control here is none of them.';
const NOT_GITHUB_ONLY =
  'Rangefinder can do this only on GitHub, and source control here is not GitHub (it is refused for GitLab, Bitbucket Cloud and Azure Repos: docs/pr-actions.md).';
const NOT_PLATFORM_SIGN_IN =
  'It lists who may sign in through the platform, and this deployment signs people in another way.';

const NOT_SHARED_TELEMETRY =
  'This server sends its telemetry from the config file (telemetry), so there is no tenant exporter to set.';
const NOT_PROMETHEUS =
  'It is a setting of the Prometheus connection, and nothing here reads measures from Prometheus: set observability (kind prometheus) first.';
const NOT_SIGNING_TRACKER =
  'Notes are signed only on Jira, Jira Server and Azure Boards, and the tracker here is none of them.';
const NOT_JIRA = 'It is a setting of the Jira tracker, and the tracker here is not Jira.';
const NO_SERVER_DRAFT =
  'Drafting plans on the server is not set up here: plan.serverDraft is not in the config file.';
/** The name of a secret in the vault, or null for none. */
const SecretNameSetting = z
  .string()
  .max(100)
  .regex(
    /^[A-Z][A-Z0-9_]{0,99}$/,
    'must be the name of a secret in the vault (UPPER_SNAKE), not the secret itself',
  )
  .nullable();

export const SETTINGS: readonly SettingDefinition[] = [
  define({
    key: 'board.limits',
    label: 'Work-in-progress limits',
    description: 'The most work each column of the Team board may hold; empty means no limit.',
    schema: wholeLimits,
    read: (config) => ({ value: config.board.limits }),
    // The columns nobody set a limit for: their value is the book's suggestion, not the file's.
    suggested: (config) => [...config.board.suggestedLimits],
    // Every column is given, so every limit is one somebody set: none is the book's suggestion now.
    write: (config, limits) => ({ ...config, board: { ...config.board, limits, suggestedLimits: [] } }),
  }),
  define({
    key: 'board.releasedWithinDays',
    label: 'Days a released slice stays listed',
    description: 'How long a released slice stays on the Upstream and Release boards.',
    schema: board.releasedWithinDays.unwrap(),
    read: (config) => ({ value: config.board.releasedWithinDays }),
    write: (config, releasedWithinDays) => ({ ...config, board: { ...config.board, releasedWithinDays } }),
  }),
  define({
    key: 'board.upstreamLimit',
    label: 'Limit on slices claimed, all teams together (older)',
    description:
      'What the limit on Claimed was before it was set for each team. The Upstream board no longer counts anything against a limit on Claimed: the limit is on each team\u2019s own board, set with board.claimedLimit in the config file. This is still read so that a file that sets it loads; empty means none.',
    schema: board.upstreamLimit.unwrap(),
    read: (config) => ({ value: config.board.upstreamLimit }),
    write: (config, upstreamLimit) => ({ ...config, board: { ...config.board, upstreamLimit } }),
  }),
  define({
    key: 'board.selectedLimit',
    label: 'Limit on features in Selected',
    description:
      'The most features that may be in Selected at once on the Upstream board; over it the board says slicing runs ahead of delivery. Empty means the book’s two is in use, as a suggestion.',
    schema: board.selectedLimit.unwrap(),
    read: (config) => ({ value: config.board.selectedLimit }),
    write: (config, selectedLimit) => ({ ...config, board: { ...config.board, selectedLimit } }),
  }),
  define({
    key: 'board.shapedLimit',
    label: 'Shaping limit: slices in Shaping and Specifying',
    description:
      'The most slices one team may have in Shaping and Specifying together before it is pointed out; empty means it is not pointed out.',
    schema: board.shapedLimit.unwrap(),
    read: (config) => ({ value: config.board.shapedLimit }),
    write: (config, shapedLimit) => ({ ...config, board: { ...config.board, shapedLimit } }),
  }),
  define({
    key: 'board.reviewLimit',
    label: 'Review limit: changes waiting for review',
    description:
      'The most changes (tasks In review) one team may have waiting for a review at once before it is said on the team board; the book suggests three or four. Empty means it is not said. It advises and never stops work.',
    schema: board.reviewLimit.unwrap(),
    read: (config) => ({ value: config.board.reviewLimit }),
    write: (config, reviewLimit) => ({ ...config, board: { ...config.board, reviewLimit } }),
  }),
  define({
    key: 'tracker.defects.urgentPriorities',
    label: 'Priorities that make a defect urgent',
    description:
      'The priority names that mean "fix first"; letter case is ignored, and none means no defect is urgent.',
    schema: jira.defects.unwrap().shape.urgentPriorities.unwrap(),
    read: (config) => {
      if (config.tracker.kind !== 'jira') return { whyNot: NOT_JIRA };
      // Whether defects are read at all, and as which issue type, is the file's to say.
      if (!config.tracker.defects) {
        return { whyNot: 'Defects are not read here: tracker.defects is not set in the config file.' };
      }
      return { value: config.tracker.defects.urgentPriorities };
    },
    write: (config, urgentPriorities) =>
      config.tracker.kind === 'jira' && config.tracker.defects
        ? {
            ...config,
            tracker: { ...config.tracker, defects: { ...config.tracker.defects, urgentPriorities } },
          }
        : config,
  }),
  define({
    key: 'tracker.stageLabels',
    label: 'Labels that say a stage',
    description:
      'A Jira label for each upstream stage the workflow has no status for; empty means no label says it.',
    // As it is held, by the stage's identifier, which is what the form is made from.
    schema: StageLabelsSchema,
    // A value kept by the app may name the stage either way, as a file may: selected, or
    // being-shaped or being-sliced from before the renames. It is read as the one above.
    stored: StageLabelsFileSchema,
    read: (config) => {
      if (config.tracker.kind !== 'jira') return { whyNot: NOT_JIRA };
      // With moves on these labels are what a move writes to Jira, as whoever makes it. Which
      // labels those are must not be something an admin's session can change, so the file alone
      // says: for reading too, so that a board and a move always go by the same ones.
      if (movesOf(config)) return { whyNot: fileOnlyLabels(config.tracker.stageLabels ?? {}) };
      return { value: config.tracker.stageLabels ?? {} };
    },
    write: (config, stageLabels) =>
      config.tracker.kind === 'jira' ? { ...config, tracker: { ...config.tracker, stageLabels } } : config,
  }),
  define({
    key: 'tracker.statusMap',
    label: 'Jira statuses and their stages',
    description:
      'Which stage each Jira status is: a status not listed is reported, never guessed. It must map at least one status.',
    // As it is held, with each stage by its identifier.
    schema: z.record(z.string().min(1).max(255), StageSchema).refine((map) => Object.keys(map).length > 0, {
      message: 'must map at least one Jira status to a stage',
    }),
    // A value sent by the app may write a stage as the file does ("selected"), as the file may.
    stored: StatusMapSchema,
    hint: { kind: 'status-map', stages: STAGES.map(stageWritten) },
    // Azure Boards has one too, of its states: the same setting, read and written the same way.
    read: (config) =>
      config.tracker.kind === 'jira' ||
      config.tracker.kind === 'jira-server' ||
      config.tracker.kind === 'azure-boards'
        ? { value: config.tracker.statusMap }
        : { whyNot: NOT_JIRA },
    write: (config, statusMap) =>
      config.tracker.kind === 'jira' ||
      config.tracker.kind === 'jira-server' ||
      config.tracker.kind === 'azure-boards'
        ? { ...config, tracker: { ...config.tracker, statusMap } }
        : config,
  }),
  define({
    key: 'tracker.owningTeamField',
    label: 'Field that holds the owning team',
    description:
      'The id of the Jira field the owning team is read from and written to, such as customfield_10001; empty means none.',
    schema: FieldIdSchema.nullable(),
    hint: { kind: 'field-id', role: 'owningTeam' },
    read: (config) =>
      config.tracker.kind === 'jira' ? { value: config.tracker.owningTeamField } : { whyNot: NOT_JIRA },
    write: (config, owningTeamField) =>
      config.tracker.kind === 'jira'
        ? { ...config, tracker: { ...config.tracker, owningTeamField } }
        : config,
  }),
  define({
    key: 'tracker.flaggedField',
    label: 'Field that says a ticket is flagged',
    description:
      'The id of the Flagged field, such as customfield_10021: a ticket with anything in it is shown as blocked; empty means none.',
    schema: FieldIdSchema.nullable(),
    hint: { kind: 'field-id', role: 'flagged' },
    read: (config) =>
      config.tracker.kind === 'jira' ? { value: config.tracker.flaggedField } : { whyNot: NOT_JIRA },
    write: (config, flaggedField) =>
      config.tracker.kind === 'jira' ? { ...config, tracker: { ...config.tracker, flaggedField } } : config,
  }),
  define({
    key: 'tracker.sliceOwnerField',
    label: 'Field that holds the slice owner',
    description:
      'The id of a text field the slice owner is written to when a person claims a slice; empty means a comment says it.',
    schema: FieldIdSchema.nullable(),
    hint: { kind: 'field-id', role: 'sliceOwner' },
    read: (config) =>
      config.tracker.kind === 'jira' ? { value: config.tracker.sliceOwnerField } : { whyNot: NOT_JIRA },
    write: (config, sliceOwnerField) =>
      config.tracker.kind === 'jira'
        ? { ...config, tracker: { ...config.tracker, sliceOwnerField } }
        : config,
  }),
  define({
    key: 'tracker.teamIds',
    label: 'Jira team ids',
    description:
      "For Jira's own Team field, which lists no values: each team's id by the name Rangefinder uses. A claim writes the id; a team with no row is written by name.",
    schema: z.record(z.string().min(1).max(200), z.string().min(1).max(200)),
    hint: { kind: 'team-ids' },
    read: (config) =>
      config.tracker.kind === 'jira' ? { value: config.tracker.teamIds } : { whyNot: NOT_JIRA },
    write: (config, teamIds) =>
      config.tracker.kind === 'jira' ? { ...config, tracker: { ...config.tracker, teamIds } } : config,
  }),
  define({
    key: 'tracker.noteSigning.enabled',
    label: 'Sign the notes Rangefinder writes',
    description:
      'When on, each note Rangefinder writes to a ticket carries a signature, so it can say whether the note has been edited since. Notes written before it was on read as "written before signing was on". It needs the signing key the config file names (tracker.noteSigning); a failed check is advice and never hides a note.',
    schema: z.boolean(),
    hint: { kind: 'flag' },
    read: (config) => {
      if (
        config.tracker.kind !== 'jira' &&
        config.tracker.kind !== 'jira-server' &&
        config.tracker.kind !== 'azure-boards'
      ) {
        return { whyNot: NOT_SIGNING_TRACKER };
      }
      if (!config.tracker.noteSigning) {
        return {
          whyNot:
            'No signing key is named: tracker.noteSigning is not in the config file. The file says where the key is kept; this switch only turns signing on and off.',
        };
      }
      return { value: config.tracker.noteSigning.enabled };
    },
    write: (config, enabled) => {
      const tracker = config.tracker;
      if (
        (tracker.kind === 'jira' || tracker.kind === 'jira-server' || tracker.kind === 'azure-boards') &&
        tracker.noteSigning
      ) {
        return { ...config, tracker: { ...tracker, noteSigning: { ...tracker.noteSigning, enabled } } };
      }
      return config;
    },
  }),
  define({
    key: 'sourceControl.repos',
    label: 'GitHub repos',
    description:
      'The repos Rangefinder may read and comment on, as owner/name. Only owners the config file already lists can be used; any other repo is never requested.',
    schema: z.union([GitHubReposSchema, GitLabReposSchema, BitbucketReposSchema, AzureReposReposSchema]),
    hint: { kind: 'repo-list', maxItems: 500, maxLength: 200 },
    words: (config) =>
      config.sourceControl.kind === 'gitlab'
        ? {
            label: 'GitLab projects',
            description:
              'The projects Rangefinder may read and comment on, as group/project or group/subgroup/project. Only top-level groups the config file already lists can be used; any other project is never requested.',
          }
        : config.sourceControl.kind === 'bitbucket'
          ? {
              label: 'Bitbucket repositories',
              description:
                'The repositories Rangefinder may read and comment on, as workspace/repository. Only workspaces the config file already lists can be used; any other repository is never requested.',
            }
          : config.sourceControl.kind === 'azure-repos'
            ? {
                label: 'Azure Repos repositories',
                description:
                  'The repositories Rangefinder may read and comment on, as project/repository. Only projects the config file already lists can be used; any other repository is never requested.',
              }
            : null,
    read: (config) =>
      config.sourceControl.kind === 'github' ||
      config.sourceControl.kind === 'gitlab' ||
      config.sourceControl.kind === 'bitbucket' ||
      config.sourceControl.kind === 'azure-repos'
        ? { value: config.sourceControl.repos }
        : { whyNot: NOT_GITHUB },
    write: (config, repos) =>
      config.sourceControl.kind === 'github' ||
      config.sourceControl.kind === 'gitlab' ||
      config.sourceControl.kind === 'bitbucket' ||
      config.sourceControl.kind === 'azure-repos'
        ? { ...config, sourceControl: { ...config.sourceControl, repos: repos as string[] } }
        : config,
    check: (file, repos) => {
      if (
        (file.sourceControl.kind !== 'github' &&
          file.sourceControl.kind !== 'gitlab' &&
          file.sourceControl.kind !== 'bitbucket' &&
          file.sourceControl.kind !== 'azure-repos') ||
        !Array.isArray(repos)
      )
        return [];
      // The union takes any spelling; the code host in use decides which one is right.
      const kindSchema =
        file.sourceControl.kind === 'github'
          ? GitHubReposSchema
          : file.sourceControl.kind === 'gitlab'
            ? GitLabReposSchema
            : file.sourceControl.kind === 'bitbucket'
              ? BitbucketReposSchema
              : AzureReposReposSchema;
      const spelled = kindSchema.safeParse(repos);
      const wrong = spelled.success
        ? []
        : spelled.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '',
            message: issue.message,
          }));
      const owners = new Set(
        file.sourceControl.repos.map((repo) => (repo.split('/')[0] ?? '').toLowerCase()),
      );
      return [
        ...wrong,
        ...repos.flatMap((repo, row) =>
          owners.has(String(repo).split('/')[0]?.toLowerCase() ?? '')
            ? []
            : [
                {
                  path: String(row),
                  message: 'is not of an owner the config file lists in sourceControl.repos',
                },
              ],
        ),
      ];
    },
  }),
  define({
    key: 'operate.mainLine',
    label: 'Main line branches',
    description:
      'The branches that are the main line: a merge into one is listed under what changed recently, and the red or green build is read from its latest commit.',
    schema: z.array(z.string().min(1).max(200)).min(1).max(10),
    hint: { kind: 'branch-list', maxItems: 10, maxLength: 200 },
    read: (config) => ({ value: operateSettings(config).mainLine }),
    write: (config, mainLine) => ({
      ...config,
      operate: { ...operateSettings(config), mainLine: mainLine as string[] },
    }),
    // A name the source control adapter would never ask for (it takes only plain branch names) is
    // refused here, so a saved branch is one that does something.
    check: (_file, mainLine) =>
      (Array.isArray(mainLine) ? mainLine : []).flatMap((branch, row) =>
        typeof branch === 'string' && isRef(branch)
          ? []
          : [{ path: String(row), message: 'is not a plain branch name (letters, digits and . _ / @ + -)' }],
      ),
  }),
  define({
    key: 'observability.queries',
    label: 'Measures read around an incident',
    description:
      'The measures a first diagnosis reads from Prometheus, each a name, words for it, a query and a unit. At most 12; a query is at most 500 characters. They are written here by an admin and read as written: nothing from a ticket, a page or a model is ever put in one. Empty means none.',
    schema: MeasureQueriesSchema,
    hint: { kind: 'measures', maxItems: MAX_QUERIES, maxQueryLength: MAX_QUERY_CHARS },
    read: (config) =>
      config.observability?.kind === 'prometheus'
        ? { value: config.observability.queries }
        : { whyNot: NOT_PROMETHEUS },
    write: (config, queries) =>
      config.observability?.kind === 'prometheus'
        ? { ...config, observability: { ...config.observability, queries } }
        : config,
  }),
  // Drafting on the server. What these may point at is bounded by the file (plan.serverDraft's
  // allowed hosts and allowed repos), and each value is checked against those bounds when it is
  // saved, when it is read and when it is used.
  define({
    key: 'plan.serverDraft.model',
    label: 'Model that drafts plans',
    description:
      'Which model API drafts plans on the server; its host must be one the config file allows, and its key is a secret in the vault.',
    schema: ServerDraftModelSchema,
    hint: { kind: 'model' },
    read: (config) =>
      config.plan.serverDraft ? { value: config.plan.serverDraft.model } : { whyNot: NO_SERVER_DRAFT },
    write: (config, model) =>
      config.plan.serverDraft
        ? { ...config, plan: { ...config.plan, serverDraft: { ...config.plan.serverDraft, model } } }
        : config,
    check: (file, model) =>
      file.plan.serverDraft ? serverDraftModelProblems(file.plan.serverDraft, model) : [],
    // Only a secret set as a model's key: never the tracker's token or any other the vault holds.
    secrets: (model) => [{ path: 'keySecret', name: model.keySecret, purpose: 'model-key' }],
  }),
  define({
    key: 'plan.serverDraft.repos',
    label: 'Repos listed by hand',
    description:
      'Repos to clone for a task repo name that is not owner/repo, or at another branch; each must be one the config file allows.',
    schema: ServerDraftReposSchema,
    hint: { kind: 'repos' },
    read: (config) =>
      config.plan.serverDraft ? { value: config.plan.serverDraft.repos } : { whyNot: NO_SERVER_DRAFT },
    write: (config, repos) =>
      config.plan.serverDraft
        ? { ...config, plan: { ...config.plan, serverDraft: { ...config.plan.serverDraft, repos } } }
        : config,
    check: (file, repos) =>
      file.plan.serverDraft ? serverDraftReposProblems(file.plan.serverDraft, repos) : [],
  }),
  define({
    key: 'plan.serverDraft.gitSecret',
    label: 'Secret that holds the token for cloning',
    description:
      'The name of the vault secret whose token repos are cloned with; empty means no token is sent, which only public repos allow.',
    schema: SecretNameSetting,
    hint: { kind: 'secret-name', purpose: 'git-token' },
    secrets: (gitSecret) => (gitSecret === null ? [] : [{ path: '', name: gitSecret, purpose: 'git-token' }]),
    read: (config) =>
      config.plan.serverDraft ? { value: config.plan.serverDraft.gitSecret } : { whyNot: NO_SERVER_DRAFT },
    write: (config, gitSecret) =>
      config.plan.serverDraft
        ? { ...config, plan: { ...config.plan, serverDraft: { ...config.plan.serverDraft, gitSecret } } }
        : config,
  }),
  define({
    key: 'prActions.merges',
    label: 'Let people merge a pull request from the review page, as themselves',
    description:
      'Off by default. When on, a signed-in person who has connected their own GitHub account sees a Merge button on the review page, confirms what will merge, and it is merged with their own account. Rangefinder never merges by itself, never approves, and never skips a branch protection rule.',
    schema: z.boolean(),
    hint: { kind: 'flag' },
    read: (config) =>
      config.sourceControl.kind === 'github'
        ? { value: prActionsSettings(config).merges }
        : { whyNot: NOT_GITHUB_ONLY },
    write: (config, merges) => ({ ...config, prActions: { ...prActionsSettings(config), merges } }),
  }),
  define({
    key: 'prActions.statusCheck',
    label: 'Publish the review result as a commit status',
    description:
      'Off by default. When on, the review result is left on the pull request head as a commit status (success or failure) with the deployment\u2019s own GitHub credential. Rangefinder does not require it: a team may make it required in its own branch protection, and then a failure does block a merge. This is the one place a gate can stop a merge, and only if you choose it.',
    schema: z.boolean(),
    hint: { kind: 'flag' },
    read: (config) =>
      config.sourceControl.kind === 'github'
        ? { value: prActionsSettings(config).statusCheck }
        : { whyNot: NOT_GITHUB_ONLY },
    write: (config, statusCheck) => ({ ...config, prActions: { ...prActionsSettings(config), statusCheck } }),
  }),
  define({
    key: 'agentJobs.maxConcurrent',
    label: 'Jobs that run at once',
    description:
      'How many runs of a model or an agent (the plan check, a long draft, the scheduled document check) go at once. The rest wait their turn. The daily limits and the time one may take are the config file\u2019s.',
    schema: jobs.maxConcurrent,
    read: (config) => ({ value: config.agentJobs.maxConcurrent }),
    write: (config, maxConcurrent) => ({ ...config, agentJobs: { ...config.agentJobs, maxConcurrent } }),
  }),
  define({
    key: 'agentJobs.retentionDays',
    label: 'Days a finished job is kept',
    description:
      'How long a finished job, with what it found, stays in the jobs list. A draft kept here is only a draft: it is gone after this many days.',
    schema: jobs.retentionDays,
    read: (config) => ({ value: config.agentJobs.retentionDays }),
    write: (config, retentionDays) => ({ ...config, agentJobs: { ...config.agentJobs, retentionDays } }),
  }),
  define({
    key: 'agentJobs.paused',
    label: 'Pause new jobs',
    description:
      'True stops any new job from being started, by a person or by the schedule. What is running is let finish. For a day the model must not be called.',
    schema: jobs.paused,
    hint: { kind: 'flag' },
    read: (config) => ({ value: config.agentJobs.paused }),
    write: (config, paused) => ({ ...config, agentJobs: { ...config.agentJobs, paused } }),
  }),
  define({
    key: 'agentJobs.documentCheck.postProposals',
    label: 'Scheduled document check posts its proposal',
    description:
      'True lets the scheduled check of a document against the code leave what it found as a note on the document\u2019s ticket, as a suggestion with the changes shown, where the tracker may be written to. Off, the proposal stays in the jobs list. It never changes the document.',
    schema: z.boolean(),
    hint: { kind: 'flag' },
    read: (config) =>
      config.agentJobs.documentCheck
        ? { value: config.agentJobs.documentCheck.postProposals }
        : { whyNot: 'No document check is set up here: agentJobs.documentCheck is not in the config file.' },
    write: (config, postProposals) =>
      config.agentJobs.documentCheck
        ? {
            ...config,
            agentJobs: {
              ...config.agentJobs,
              documentCheck: { ...config.agentJobs.documentCheck, postProposals },
            },
          }
        : config,
  }),
  define({
    key: 'onboarding.dismissed',
    label: 'First-run checklist put away',
    description:
      'True once an admin has put the first-run checklist away: it is then no longer offered in the menu and on the home page. It changes nothing else.',
    schema: z.boolean(),
    hint: { kind: 'flag' },
    read: (config) => ({ value: config.onboarding?.dismissed ?? false }),
    write: (config, dismissed) => ({ ...config, onboarding: { dismissed } }),
  }),
  define({
    key: 'members.emails',
    label: 'People let in by address',
    description:
      'Email addresses, besides the admins, that may sign in to this tenant. Letter case is ignored. The sign-in must say the address is verified. Only for a tenant whose sign-in is the platform\u2019s.',
    schema: MemberEmailsSchema,
    read: (config) =>
      config.identity.kind === 'platform'
        ? { value: config.members?.emails ?? [] }
        : { whyNot: NOT_PLATFORM_SIGN_IN },
    write: (config, emails) => ({ ...config, members: { emails, domains: config.members?.domains ?? [] } }),
  }),
  define({
    key: 'members.domains',
    label: 'People let in by email domain',
    description:
      'Email domains (such as example.com), besides the admins, whose people may sign in to this tenant. Subdomains are not included. Only for a tenant whose sign-in is the platform\u2019s.',
    schema: MemberDomainsSchema,
    read: (config) =>
      config.identity.kind === 'platform'
        ? { value: config.members?.domains ?? [] }
        : { whyNot: NOT_PLATFORM_SIGN_IN },
    write: (config, domains) => ({ ...config, members: { emails: config.members?.emails ?? [], domains } }),
  }),
  define({
    key: 'api.tokenMaxDays',
    label: 'Longest life of an access token, in days',
    description:
      'No access token may be made to last longer than this (365 at most). Tokens already made keep the expiry they were given. Whether tokens are allowed at all is not set here: the file, or on a shared server the platform admin, decides.',
    schema: ApiConfigSchema.shape.tokenMaxDays,
    read: (config) => ({ value: apiOf(config).tokenMaxDays }),
    write: (config, tokenMaxDays) => ({ ...config, api: { ...apiOf(config), tokenMaxDays } }),
  }),
  define({
    key: 'api.defaultRatePerMinute',
    label: 'Requests a minute a new access token gets',
    description:
      'The rate a token is made with when its maker names none. A token may be made with its own rate, up to 6000 a minute.',
    schema: ApiConfigSchema.shape.defaultRatePerMinute,
    read: (config) => ({ value: apiOf(config).defaultRatePerMinute }),
    write: (config, defaultRatePerMinute) => ({ ...config, api: { ...apiOf(config), defaultRatePerMinute } }),
  }),
  define({
    key: 'scim.memberGroups',
    label: 'SCIM groups whose people are members',
    description:
      'Names of the groups your identity provider provisions over SCIM whose people may do everything the config switches on. A person in this and in a viewer group is a member: the higher role wins. The groups in roles.memberGroups in the file count too. Names are kept exactly as the provider spells them. SCIM never makes anyone an admin.',
    schema: ScimConfigSchema.shape.memberGroups,
    hint: { kind: 'text-list', maxItems: 100, maxLength: 200 },
    read: (config) => ({ value: scimOf(config).memberGroups }),
    write: (config, memberGroups) => ({ ...config, scim: { ...scimOf(config), memberGroups } }),
  }),
  define({
    key: 'scim.viewerGroups',
    label: 'SCIM groups whose people can only look',
    description:
      'Names of the groups your identity provider provisions over SCIM whose people may look at everything and change nothing. The groups in roles.viewerGroups in the file count too. A group named nowhere grants nothing.',
    schema: ScimConfigSchema.shape.viewerGroups,
    hint: { kind: 'text-list', maxItems: 100, maxLength: 200 },
    read: (config) => ({ value: scimOf(config).viewerGroups }),
    write: (config, viewerGroups) => ({ ...config, scim: { ...scimOf(config), viewerGroups } }),
  }),
  define({
    key: 'scim.maxPeople',
    label: 'Most people SCIM may keep active',
    description:
      'No more than this many provisioned people may be active at once. Empty means 5000 on one server, and the platform\u2019s number on a shared one. It can lower what the platform allows and never raise it. Whether SCIM is on at all is not set here: the file, or the platform admin, decides.',
    schema: ScimConfigSchema.shape.maxPeople.unwrap().nullable(),
    hint: { kind: 'number', min: 1, max: 100_000, nullable: true },
    read: (config) => ({ value: scimOf(config).maxPeople ?? null }),
    write: (config, maxPeople) => {
      const { maxPeople: _removed, ...rest } = scimOf(config);
      return { ...config, scim: maxPeople === null ? rest : { ...rest, maxPeople } };
    },
  }),
  define({
    key: 'tenantTelemetry',
    label: 'Send this organisation\u2019s own telemetry to a backend of its own',
    description:
      'Where this tenant\u2019s own metrics, traces and logs go (OpenTelemetry, OTLP over https), besides the platform\u2019s. Only on a shared server whose platform admin allows it. Headers, if the collector needs them, are the vault secret TELEMETRY_HEADERS, set for "Headers for sending telemetry" before this is saved.',
    schema: TenantTelemetrySchema.nullable(),
    hint: { kind: 'telemetry' },
    read: (config) =>
      config.telemetry ? { whyNot: NOT_SHARED_TELEMETRY } : { value: config.tenantTelemetry ?? null },
    write: (config, value) => {
      const { tenantTelemetry: _removed, ...rest } = config;
      return value === null ? rest : { ...rest, tenantTelemetry: value };
    },
    secrets: (value) =>
      value?.headers
        ? [{ path: 'headers', name: TENANT_HEADERS_SECRET, purpose: 'telemetry-headers' as const }]
        : [],
  }),
  define({
    key: 'auditLog.retentionDays',
    label: 'How long the audit log is kept',
    description:
      'Days that rows of the audit log (sign-ins, people, settings, secrets, moves) are kept before they are removed, oldest first, by age alone. At least 7. Empty means the platform\u2019s default, or 365 days where there is none. A shared server\u2019s platform may allow fewer days than this asks for: the platform\u2019s number is then the one used.',
    schema: RetentionDaysSchema.nullable(),
    hint: { kind: 'number', min: 7, max: 3650, nullable: true },
    read: (config) => ({ value: config.auditLog?.retentionDays ?? null }),
    write: (config, retentionDays) => {
      const { retentionDays: _removed, ...rest } = config.auditLog ?? {};
      const kept = retentionDays === null ? rest : { ...rest, retentionDays };
      const { auditLog: _gone, ...without } = config;
      return Object.keys(kept).length === 0 ? without : { ...without, auditLog: kept };
    },
  }),
  define({
    key: 'auditLog.stream',
    label: 'Send the audit log somewhere as well',
    description:
      'A signed webhook: an https address, at a host name, never an address. Rows are sent after they are kept, in order, and the log is the queue: nothing is lost while the destination is down, up to the retention. The webhook\u2019s signing key is the vault secret AUDIT_STREAM_SECRET, set for "The key that signs what the audit log sends" before this is saved. A shared server\u2019s platform may not allow a destination of a tenant\u2019s own.',
    schema: AuditStreamSchema.nullable(),
    hint: { kind: 'audit-stream' },
    read: (config) => ({ value: config.auditLog?.stream ?? null }),
    write: (config, stream) => {
      const { stream: _removed, ...rest } = config.auditLog ?? {};
      const kept = stream === null ? rest : { ...rest, stream };
      const { auditLog: _gone, ...without } = config;
      return Object.keys(kept).length === 0 ? without : { ...without, auditLog: kept };
    },
    secrets: (value) =>
      value?.enabled ? [{ path: '', name: AUDIT_STREAM_SECRET, purpose: 'audit-stream' as const }] : [],
  }),
];

const BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTINGS.map((setting) => [setting.key, setting]),
);
export const SETTING_KEYS: readonly string[] = SETTINGS.map((setting) => setting.key);

/** The setting of that name, or undefined: looked up in a Map, so no inherited name is ever one. */
export const settingOf = (key: unknown): SettingDefinition | undefined =>
  typeof key === 'string' ? BY_KEY.get(key) : undefined;

/** What a store needs to know of the registry: each key's schema. */
export function settingSchemas(): SettingSchemas {
  return new Map(SETTINGS.map((setting) => [setting.key, setting.schema]));
}

/** What kind of form suits a setting, worked out from its schema. "json" is the fallback: the value as text. */
export type SettingHint =
  | { kind: 'number'; min: number; max: number; nullable: boolean }
  | { kind: 'text-list'; maxItems: number; maxLength: number }
  | { kind: 'number-map'; keys: string[]; min: number; max: number; nullable: boolean }
  | { kind: 'text-map'; keys: string[] }
  /** The model that drafts plans: a provider, an address, a model id and the name of a secret. */
  | { kind: 'model' }
  /** Rows of a repo's name, its address and a branch. */
  | { kind: 'repos' }
  /** Rows of a Jira status and the stage it is, each stage by the name a person writes. */
  | { kind: 'status-map'; stages: string[] }
  /** Rows of a team's name and the id Jira gives it. */
  | { kind: 'team-ids' }
  /** Repos as owner/name, one on each line, with a button that lists what the credential can see. */
  | { kind: 'repo-list'; maxItems: number; maxLength: number }
  /** Branch names, one on each line, with a button that fills in the default branches of the repos. */
  | { kind: 'branch-list'; maxItems: number; maxLength: number }
  /** The id of a Jira field, or none: which of the three is said, so that a suggestion can be asked for it. */
  | { kind: 'field-id'; role: 'owningTeam' | 'flagged' | 'sliceOwner' }
  /** The name of one secret in the vault, or none: only a secret set for that purpose. */
  | { kind: 'secret-name'; purpose: SecretPurpose }
  /** A yes or no that has a page of its own: the first-run checklist's put-away flag. */
  | { kind: 'flag' }
  /** Rows of a measure: its name, its words, its query, its unit and whether it is a range or one value. */
  | { kind: 'measures'; maxItems: number; maxQueryLength: number }
  /** A tenant's own telemetry destination: a form of its own, beside the list, not among the settings. */
  | { kind: 'telemetry' }
  /** Where the audit log is sent: a form on the Audit log page, beside the log. */
  | { kind: 'audit-stream' }
  | { kind: 'json' };

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null;

function numberOf(node: unknown): { min: number; max: number; nullable: boolean } | null {
  if (!isJson(node)) return null;
  if (Array.isArray(node.anyOf) && node.anyOf.length === 2) {
    const number = node.anyOf.find((one) => isJson(one) && one.type !== 'null');
    const nothing = node.anyOf.some((one) => isJson(one) && one.type === 'null');
    const inner = numberOf(number);
    return inner && nothing ? { ...inner, nullable: true } : null;
  }
  if (node.type !== 'integer' && node.type !== 'number') return null;
  if (typeof node.minimum !== 'number' || typeof node.maximum !== 'number') return null;
  return { min: node.minimum, max: node.maximum, nullable: false };
}

export function hintOf(schema: z.ZodType): SettingHint {
  let node: Json;
  try {
    // What may be sent, not what it becomes: the form is filled in before any tidying is done.
    node = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  } catch {
    return { kind: 'json' };
  }
  const number = numberOf(node);
  if (number) return { kind: 'number', ...number };
  if (node.type === 'array' && isJson(node.items) && node.items.type === 'string') {
    const { maxItems } = node;
    const { maxLength } = node.items;
    if (typeof maxItems === 'number' && typeof maxLength === 'number') {
      return { kind: 'text-list', maxItems, maxLength };
    }
  }
  if (node.type === 'object' && isJson(node.properties) && node.additionalProperties === false) {
    const keys = Object.keys(node.properties);
    const parts = Object.values(node.properties);
    if (keys.length > 0 && parts.every((part) => isJson(part) && part.type === 'string')) {
      return { kind: 'text-map', keys };
    }
    const numbers = parts.map(numberOf);
    const [first] = numbers;
    if (
      first &&
      numbers.every((n) => n && n.min === first.min && n.max === first.max && n.nullable === first.nullable)
    ) {
      return { kind: 'number-map', keys, ...first };
    }
  }
  return { kind: 'json' };
}

export interface EffectiveSetting {
  key: string;
  label: string;
  description: string;
  hint: SettingHint;
  /** The value in use. Null when the setting does not apply here. */
  value: unknown;
  /** What the config file alone gives: what "return to the config file's value" returns to. */
  fileValue: unknown;
  source: 'file' | 'app';
  /**
   * The parts of the value that neither the file nor the app set: defaults the book suggests,
   * named so that a page does not call them the file's and an export does not write them as set.
   * Left out when there are none.
   */
  suggested?: string[];
  /** Who changed it in the app and when; null when the value is the file's. */
  by: Actor | null;
  at: string | null;
  /** False when the setting means nothing for this deployment, and then `whyNot` says why. */
  applies: boolean;
  whyNot: string | null;
}

export interface Effective {
  /** The file's config with every valid stored value in place. */
  config: RangefinderConfig;
  settings: EffectiveSetting[];
  /** Stored values that were left out, and why. */
  problems: StoreProblem[];
}

/**
 * The config in use: the file's, with the stored values that still fit applied over it. Only the
 * registry's own keys can be changed here, through each entry's own `write`; a stored row of any
 * other name, or with a value its schema refuses, is reported and changes nothing.
 */
export function effectiveConfig(
  file: RangefinderConfig,
  stored: { overrides: readonly StoredOverride[]; problems: readonly StoreProblem[] },
): Effective {
  const problems: StoreProblem[] = [...stored.problems];
  const byKey = new Map<string, StoredOverride>();
  for (const override of stored.overrides) {
    if (settingOf(override.key)) byKey.set(override.key, override);
    else
      problems.push({
        key: String(override.key).slice(0, 200),
        message: 'is not a setting that can be changed in the app',
      });
  }
  let config = file;
  const settings = SETTINGS.map((setting): EffectiveSetting => {
    const common = {
      key: setting.key,
      label: setting.words?.(file)?.label ?? setting.label,
      description: setting.words?.(file)?.description ?? setting.description,
      hint: setting.hint ?? hintOf(setting.schema),
    };
    const fromFile = setting.read(file);
    const override = byKey.get(setting.key);
    if ('whyNot' in fromFile) {
      if (override)
        problems.push({ key: setting.key, message: 'is changed in the app but does not apply here' });
      return {
        ...common,
        value: null,
        fileValue: null,
        source: 'file',
        by: null,
        at: null,
        applies: false,
        whyNot: fromFile.whyNot,
      };
    }
    const file_ = { ...common, fileValue: fromFile.value, applies: true, whyNot: null };
    const suggested = setting.suggested?.(file) ?? [];
    const fromFile_ = { ...file_, ...(suggested.length > 0 ? { suggested } : {}) };
    if (!override) return { ...fromFile_, value: fromFile.value, source: 'file', by: null, at: null };
    // Checked again here, whatever the store did: this is the last step before a value is in use.
    // Read as it may be written: another spelling that means the same value becomes that value.
    const parsed = (setting.stored ?? setting.schema).safeParse(override.value);
    if (!parsed.success) {
      problems.push({ key: setting.key, message: 'no longer fits the setting' });
      return { ...fromFile_, value: fromFile.value, source: 'file', by: null, at: null };
    }
    // And against the file's own bounds, which a value in the store cannot move: one that points
    // somewhere the file does not allow is left out, however it came to be there.
    if (setting.check && setting.check(file, parsed.data).length > 0) {
      problems.push({ key: setting.key, message: 'points somewhere the config file does not allow' });
      return { ...fromFile_, value: fromFile.value, source: 'file', by: null, at: null };
    }
    config = setting.write(config, parsed.data);
    return { ...file_, value: parsed.data, source: 'app', by: override.by, at: override.at };
  });
  return { config, settings, problems };
}

/** The settings that apply, in the shape of the config file: what "settings export" prints. */
export function settingsAsConfig(settings: readonly EffectiveSetting[]): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const setting of settings) {
    if (!setting.applies) continue;
    // A flag nobody set from the app says nothing worth writing into a file.
    if (setting.hint.kind === 'flag' && setting.source === 'file') continue;
    // No destination of the tenant's own says nothing worth writing either.
    if (setting.hint.kind === 'telemetry' && setting.value === null) continue;
    // The same for the audit log: left empty, the file says nothing and the platform's terms apply.
    if (setting.key.startsWith('auditLog.') && setting.value === null) continue;
    // And for SCIM's own limit on people: empty means the platform's, or the default.
    if (setting.key === 'scim.maxPeople' && setting.value === null) continue;
    const path = setting.key.split('.');
    let at = root;
    for (const part of path.slice(0, -1)) {
      const next = at[part];
      if (typeof next === 'object' && next !== null) at = next as Record<string, unknown>;
      else {
        const made: Record<string, unknown> = {};
        at[part] = made;
        at = made;
      }
    }
    // A part that is the book's suggestion is not written as if it had been set: left out, a
    // file that takes this in still has it as a suggestion.
    const value =
      setting.suggested && typeof setting.value === 'object' && setting.value !== null
        ? Object.fromEntries(
            Object.entries(setting.value).filter(([part]) => !setting.suggested?.includes(part)),
          )
        : setting.value;
    at[path.at(-1) ?? setting.key] = value;
  }
  return root;
}
