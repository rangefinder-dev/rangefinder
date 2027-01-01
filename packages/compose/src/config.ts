import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { ApiAgentConfigSchema, modelBaseUrl } from '@rangefinder-dev/adapter-agent-api';
import { CommandAgentConfigSchema } from '@rangefinder-dev/adapter-agent-command';
import { AzureBoardsConfigSchema } from '@rangefinder-dev/adapter-azure-boards';
import { AzureReposConfigSchema } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketConfigSchema } from '@rangefinder-dev/adapter-bitbucket';
import { ConfluenceConfigSchema } from '@rangefinder-dev/adapter-confluence';
import {
  GitHubDeploymentsConfigSchema,
  GitLabDeploymentsConfigSchema,
} from '@rangefinder-dev/adapter-deployments';
import { CloudAgentsConfigSchema, isRepoUrl } from '@rangefinder-dev/adapter-dispatch-cloud-agents';
import { LaunchDarklyConfigSchema } from '@rangefinder-dev/adapter-flags-launchdarkly';
import { GitHubConfigSchema } from '@rangefinder-dev/adapter-github';
import { GitLabConfigSchema } from '@rangefinder-dev/adapter-gitlab';
import {
  AwsAlbIdentityConfigSchema,
  OidcIdentityConfigSchema,
  TrustedProxyIdentityConfigSchema,
} from '@rangefinder-dev/adapter-identity-proxy';
import { JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { JiraServerConfigSchema } from '@rangefinder-dev/adapter-jira-server';
import { TeamsNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-teams';
import { WebhookNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-webhook';
import { GrafanaConfigSchema, PrometheusConfigSchema } from '@rangefinder-dev/adapter-observability';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import {
  isHostName,
  isRepoRef,
  parseRepoPattern,
  parseRepoUrl,
  type RepoPattern,
  repoAllowed,
} from '@rangefinder-dev/checkouts';
import {
  AuditConfigSchema,
  DEFAULT_HISTORY_WEEKS,
  DEFAULT_LINK_CHECK_DAYS,
  EnvironmentMapSchema,
  MAX_HISTORY_WEEKS,
  MIN_FORECAST_WEEKS,
  ModulesSchema,
  UserSchema,
} from '@rangefinder-dev/core';
import { parseAllDocuments } from 'yaml';
import { z } from 'zod';
import { ApiConfigSchema } from './api-config.js';
import { AuditLogConfigSchema } from './audit-log.js';
import {
  MemorySourceControlConfigSchema,
  MemoryTrackerConfigSchema,
  NoBackendConfigSchema,
} from './backends.js';
import { EmailConfigSchema } from './email-config.js';
import { ReleaseConfigSchema } from './release.js';
import { ScimConfigSchema } from './scim-config.js';
import { TelemetryFileSchema } from './telemetry.js';
import { TenantTelemetrySchema } from './tenant-exporter.js';

/**
 * The backend of each category, as the config reads it. Each union lists the schema of every kind
 * that is "available" in backends.ts, and backends.test.ts fails if the two disagree. A kind that is
 * only "planned" has no schema here, so no config file can name it either.
 */
export const TrackerBackendSchema = z.discriminatedUnion('kind', [
  NoBackendConfigSchema,
  MemoryTrackerConfigSchema,
  JiraTrackerConfigSchema,
  AzureBoardsConfigSchema,
  JiraServerConfigSchema,
]);
export const SourceControlBackendSchema = z.discriminatedUnion('kind', [
  NoBackendConfigSchema,
  MemorySourceControlConfigSchema,
  GitHubConfigSchema,
  GitLabConfigSchema,
  BitbucketConfigSchema,
  AzureReposConfigSchema,
]);
export const NotifierBackendSchema = z.discriminatedUnion('kind', [
  NoBackendConfigSchema,
  WebhookNotifierConfigSchema,
  TeamsNotifierConfigSchema,
]);
/** One kind today; the day there are two, this becomes a union like the others. */
export const DocumentsBackendSchema = ConfluenceConfigSchema;
/** Where alerts and measures are read from (docs/observability.md). Left out, none are. */
export const ObservabilityBackendSchema = z.discriminatedUnion('kind', [
  PrometheusConfigSchema,
  GrafanaConfigSchema,
]);
/** One kind today (LaunchDarkly); the day there are two, this becomes a union like the others. */
/** What answers the model half of the checks: rules only, a command run as a program, or a model over its API. */
export const AgentBackendSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  CommandAgentConfigSchema,
  ApiAgentConfigSchema,
]);

export const FlagServiceBackendSchema = LaunchDarklyConfigSchema;
/** Where deployments to production are read from. Left out, none are read from a service. */
export const DeploymentsBackendSchema = z.discriminatedUnion('kind', [
  GitHubDeploymentsConfigSchema,
  GitLabDeploymentsConfigSchema,
]);

/**
 * The review's settings. Only the model part has any: the rules need none.
 */
export const ReviewConfigSchema = z.strictObject({
  /**
   * The disproving pass: after the finding pass, one more model call for each finding, asked to
   * prove it wrong. On unless switched off here; it runs only where a model is configured.
   */
  disprove: z
    .strictObject({
      enabled: z.boolean().default(true),
      /** The most findings checked in one review, one call each. Those beyond it are marked "not checked". */
      cap: z.number().int().min(0).max(50).default(10),
      /**
       * A different model to make the second check of a high-tier change, so that the checker is not
       * the one that raised the findings. A command or an API like \`agent\`. Left out, the one agent
       * makes both. It adds no call and takes none away: the checks are the same checks. A person
       * reviews a high-tier change in any case, whatever any model says.
       */
      highTierAgent: z
        .discriminatedUnion('kind', [CommandAgentConfigSchema, ApiAgentConfigSchema])
        .optional(),
    })
    .prefault({}),
  /**
   * The names of the checks the team has agreed block a merge (secrets, a serious known
   * vulnerability, a confident defect). The review page says whether each passed. Everything else
   * a code host reports is advice. Names are compared as whole names, whatever their case.
   */
  blockingChecks: z.array(z.string().min(1).max(100)).max(50).default([]),
});

/** Start-up configuration. Unknown keys are rejected so a typo never becomes a silent default. */
/** A team name as a person could have typed it: one bounded line. */
export const TEAM_NAME = /^[^\p{Cc}]{1,200}$/u;
/** Kept in step with `chooseTeam`: what a person may ask for is what a config may name. */
const isTeamName = (value: string): boolean =>
  TEAM_NAME.test(value) && value.trim() === value && value !== '*';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];

/** An origin and nothing more: no path, no query, no credentials. */
function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A time of day on chosen days, in a named time zone, so it stays put when the clocks change. */
export const ScheduleSpecSchema = z.strictObject({
  /** 24-hour clock, as "08:45". */
  at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as 08:45'),
  days: z.array(z.enum(DAYS)).min(1).max(7).default(['mon', 'tue', 'wed', 'thu', 'fri']),
  /** An IANA zone such as "Australia/Melbourne". Required: a server's own zone is rarely the team's. */
  timeZone: z.string().min(1).max(64).refine(isTimeZone, 'must be a time zone such as Australia/Melbourne'),
});
export type ScheduleSpec = z.infer<typeof ScheduleSpecSchema>;

/**
 * Drafting a plan from a slice's page: the configured agent is started on this machine to read the
 * checked-out repos and write a plan for a person to challenge. Only for a person's own machine,
 * since the agent runs as whoever runs Rangefinder. Only the shape is checked at start-up; that a
 * checkout is there is checked when it is used.
 */
export const PlanDraftConfigSchema = z.strictObject({
  /**
   * Where each repo is checked out on this machine: the repo's name, exactly as tasks name it, to
   * an absolute path. Only these directories are ever given to the agent.
   */
  checkouts: z
    .record(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be a repo name on one line'),
      z
        .string()
        .min(1)
        .max(1000)
        .refine(
          (path) => isAbsolute(path) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path),
          'must be an absolute path to a checked-out repo on this machine',
        ),
    )
    .refine((checkouts) => Object.keys(checkouts).length >= 1, 'needs at least one checkout')
    .refine((checkouts) => Object.keys(checkouts).length <= 20, 'holds at most 20 checkouts'),
  /** How long one draft may take. Reading repos is slow: the default is five minutes. */
  timeoutSeconds: z.number().int().min(30).max(1800).default(300),
});
export type PlanDraftConfig = z.infer<typeof PlanDraftConfigSchema>;

/**
 * Runs of a model or an agent that are started and collected later (docs/design/agent-jobs.md):
 * the plan check's model pass and a long draft from a slice's page, and the scheduled check of a
 * document against the code. Needs a store, where the jobs are kept. The bounds on cost (the
 * limits and the time) are the file's alone; an admin may change how many run at once, how long
 * results are kept, whether new jobs are paused and whether the scheduled check posts its proposal.
 */
export const AgentJobsDocumentSchema = z.strictObject({
  /** What the check is called in the jobs list and in a note. One line. */
  name: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be one line'),
  /** The document, by the link the documents backend reads (`documents`). It is never fetched from anywhere else. */
  link: z.string().min(1).max(2000),
  /** The code it describes, by the names `plan.draft.checkouts` gives the repos. */
  repos: z
    .array(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be a repo name on one line'),
    )
    .min(1)
    .max(5),
  /** The ticket a proposal is posted on, as a note, where the tracker may be written to and `postProposals` is on. */
  ticket: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
    .max(100)
    .optional(),
});
export type AgentJobsDocument = z.infer<typeof AgentJobsDocumentSchema>;

export const AgentJobsConfigSchema = z.strictObject({
  /** How many jobs run at once. The rest wait their turn. */
  maxConcurrent: z.number().int().min(1).max(4).default(2),
  /** How many may be waiting or running together. A job asked for past it is refused, not queued. */
  maxActive: z.number().int().min(1).max(100).default(10),
  /** How long a finished job, and what it found, is kept. */
  retentionDays: z.number().int().min(1).max(90).default(14),
  /** How long one job may run before it is stopped and marked failed. */
  timeoutSeconds: z.number().int().min(30).max(3600).default(1800),
  /** True stops new jobs from being started, whoever asks and whatever the schedule says. What runs is let finish. */
  paused: z.boolean().default(false),
  /** How many jobs one person, and everyone together, may start in a day (UTC). A job the schedule starts counts for everyone. */
  limits: z
    .strictObject({
      perPersonPerDay: z.number().int().min(1).max(1000).default(20),
      perDay: z.number().int().min(1).max(10_000).default(100),
    })
    .prefault({}),
  /** The documents the scheduled check reads, and what it may do with what it finds. Needs `schedule.documentCheck` to run on its own. */
  documentCheck: z
    .strictObject({
      documents: z.array(AgentJobsDocumentSchema).min(1).max(10),
      /** True lets the schedule leave its proposal as a note on the document's ticket, where the tracker may be written to. */
      postProposals: z.boolean().default(false),
    })
    .optional(),
});
export type AgentJobsConfig = z.infer<typeof AgentJobsConfigSchema>;

/** The real path of a path that may not exist yet: its nearest existing parent, resolved, with what follows. */
function realishSync(path: string): string {
  const absolute = resolve(path);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return absolute;
      rest.push(basename(at));
      at = up;
    }
  }
}

/**
 * Hand to agent, in the cloud (docs/handoff.md, "In the cloud"): the same pack is sent to a
 * cloud-agents run on a branch of its own, with an `rf_` service token read from the environment
 * variable named here, and one summary is read back. cloud-agents pushes the branch and opens a
 * DRAFT pull request; Rangefinder never pushes, opens a pull request, moves a ticket or merges.
 * Off unless `enabled` is true, and independent of the local hand-off above: either, both or
 * neither may be on.
 */
export const HandoffCloudSpacesSchema = z.strictObject({
  /**
   * One space in cloud-agents per slice, named by its ticket key, with one session per task inside it.
   * The slice's approved plan is saved there as a DRAFT, and the person who owns the space in
   * cloud-agents approves it there (docs/design/cloud-spaces.md). Needs a cloud-agents that lets a
   * hand-off token use spaces (docs/design/cloud-agents-requirements.md). Off unless set.
   */
  enabled: z.boolean().default(false),
  /**
   * Also let a slice's PLAN DRAFT be asked of a read-only `planner` session in the space, in place
   * of a local agent. What comes back is read as text and checked exactly as a local draft is.
   * Needs `enabled`. Off unless set.
   */
  planDraft: z.boolean().default(false),
});
export type HandoffCloudSpacesConfig = z.infer<typeof HandoffCloudSpacesSchema>;

export const HandoffCloudConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  ...CloudAgentsConfigSchema.shape,
  /** Cloud spaces. Left out, a hand-off makes one plain session per task, as it always did. */
  spaces: HandoffCloudSpacesSchema.optional(),
  /**
   * The repos that may be handed to the cloud, by the names a task's repo carries, each with the
   * https address cloud-agents clones it from. A repo not listed is refused with a plain reason.
   * No checkout on this machine is needed or read.
   */
  repos: z
    .record(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be a repo name on one line'),
      z
        .string()
        .refine(
          isRepoUrl,
          'must be an https address with no credentials, no query, no spaces and no "@" or "\\"',
        ),
    )
    .default({}),
});
export type HandoffCloudConfig = z.infer<typeof HandoffCloudConfigSchema>;

/**
 * Hand to agent: Rangefinder prepares work and starts the person's own agent in a separate git
 * worktree of their own checkout. Only in the file, and off unless it says otherwise: it starts
 * an agent on this machine, as whoever runs Rangefinder, so it is for a person's own machine only
 * (`assertSafeToServe`). It never pushes, opens a pull request, moves a ticket or merges.
 */
export const HandoffConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  /**
   * `run` starts the configured agent in the worktree, where its preset allows editing. `paste`
   * writes the pack to a file and starts nothing: the person pastes it into their own tool.
   */
  mode: z.enum(['run', 'paste']).default('paste'),
  /**
   * The repos that may be handed off, by the names `plan.draft.checkouts` gives them. A repo not
   * listed is refused with a plain reason.
   */
  repos: z
    .array(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be a repo name on one line'),
    )
    .max(20)
    .default([]),
  /** How long one agent run may take, in milliseconds: ten seconds to thirty minutes. */
  timeoutMs: z.number().int().min(10_000).max(1_800_000).default(600_000),
  /**
   * Where worktrees are made: a directory outside every checkout. Left out, a directory under
   * the person's own cache directory.
   */
  worktreeDir: z
    .string()
    .min(1)
    .max(1000)
    .refine(
      (path) => isAbsolute(path) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path),
      'must be an absolute path to a directory on this machine',
    )
    .optional(),
  /** Hand-off to a cloud-agents run, beside the local one. Left out, nothing is handed to the cloud. */
  cloud: HandoffCloudConfigSchema.optional(),
});
export type HandoffConfig = z.infer<typeof HandoffConfigSchema>;

/** The name of a secret in the vault: upper case, as the vault's names are. Never the secret itself. */
const VaultNameSchema = z
  .string()
  .max(100)
  .regex(
    /^[A-Z][A-Z0-9_]{0,99}$/,
    'must be the name of a secret in the vault (UPPER_SNAKE), not the secret itself',
  );

/** Which model drafts plans on the server. The key is named, never held. */
export const ServerDraftModelSchema = z.strictObject({
  provider: z.enum(['anthropic', 'openai-compatible']),
  /** Where the API is, before the request's own path. Its host must be one of allowedModelHosts. */
  baseUrl: z.string().min(1).max(300),
  model: z.string().regex(/^[^\p{Cc}]{1,200}$/u, 'must be a model id: one line of at most 200 characters'),
  /** The NAME of the vault secret that holds the API key. */
  keySecret: VaultNameSchema,
});
export type ServerDraftModel = z.infer<typeof ServerDraftModelSchema>;

const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
/** Repos listed by hand: for a task repo name that is not owner/repo, or for a ref other than the default. */
export const ServerDraftReposSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, 'must be a repo name on one line')
      .refine((name) => !RESERVED_NAMES.has(name), 'cannot be used as a repo name'),
    z.strictObject({
      /** https://<host>/<owner>/<repo>, and nothing else. It must match plan.serverDraft.allowedRepos. */
      url: z.string().min(1).max(400),
      /** A branch or a tag. Left out, the default branch. */
      ref: z.string().min(1).max(200).optional(),
    }),
  )
  .refine((repos) => Object.keys(repos).length <= 50, 'holds at most 50 repos');
export type ServerDraftRepos = z.infer<typeof ServerDraftReposSchema>;

const HostListSchema = (max: number) =>
  z
    .array(
      z
        .string()
        .max(253)
        .refine(
          isHostName,
          'must be a host name in lower case, such as api.example.com: no scheme, no port, no path',
        ),
    )
    .max(max)
    .refine((hosts) => new Set(hosts).size === hosts.length, 'names a host twice');

/**
 * Drafting a plan on a shared server: the server keeps its own clones of the repos and asks a model
 * over its API, giving it three read-only tools of Rangefinder's own. What decides where anything
 * may be sent or fetched from is here, in the file: the app can only choose among these.
 */
export const PlanServerDraftConfigSchema = z.strictObject({
  /** Where the clones live. Absolute; not the root, not the home directory, apart from the store. */
  dir: z
    .string()
    .min(2)
    .max(1000)
    .refine(
      (path) => isAbsolute(path) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path),
      'must be an absolute path to a directory for clones',
    ),
  /** The hosts a model API may be at. The app chooses a model among these and nowhere else. */
  allowedModelHosts: HostListSchema(20).refine((hosts) => hosts.length >= 1, 'needs at least one host'),
  /** The hosts repos may be cloned from, over https. */
  allowedGitHosts: HostListSchema(20),
  /**
   * The repos that may be cloned: "owner/repo" or "owner/*", optionally with a host in front.
   * Left out or empty, nothing can be cloned.
   */
  allowedRepos: z.array(z.string().max(400)).max(200).default([]),
  /** The most clones kept on disk. When full, the least recently used goes. */
  maxRepos: z.number().int().min(1).max(50).default(10),
  /** The most one clone may take on disk. */
  maxRepoBytes: z.number().int().min(1_000_000).max(20_000_000_000).default(500_000_000),
  /** How long one draft may take, clones included. A browser may not wait longer than about five minutes. */
  timeoutSeconds: z.number().int().min(30).max(900).default(300),
  /**
   * How many plans may be drafted in a day (UTC): each asks a model, which costs money. Counted in
   * the store, so a restart does not start the count again.
   */
  limits: z
    .strictObject({
      /** By one person. */
      perPersonPerDay: z.number().int().min(1).max(1000).default(20),
      /** By everyone together. */
      perDay: z.number().int().min(1).max(10_000).default(100),
    })
    .prefault({}),
  /** The three below are the file's defaults for settings admins may change in the app. */
  model: ServerDraftModelSchema.nullable().default(null),
  repos: ServerDraftReposSchema.default({}),
  /** The NAME of the vault secret holding the token repos are cloned with. Null: no token is sent. */
  gitSecret: VaultNameSchema.nullable().default(null),
});
export type PlanServerDraftConfig = z.infer<typeof PlanServerDraftConfigSchema>;

/** The file-only part: what the app can never change. */
export type ServerDraftBounds = Pick<
  PlanServerDraftConfig,
  'allowedModelHosts' | 'allowedGitHosts' | 'allowedRepos'
>;

/** The allowed-repos patterns as checked values. Entries that are not patterns are left out: the schema has already refused them. */
export function serverDraftPatterns(bounds: ServerDraftBounds): RepoPattern[] {
  return bounds.allowedRepos.flatMap((text) => {
    const read = parseRepoPattern(text, bounds.allowedGitHosts);
    return read.ok ? [read.pattern] : [];
  });
}

export interface SettingProblem {
  /** Where in the value, dotted; empty for the value as a whole. */
  path: string;
  message: string;
}

/**
 * Whether a model setting may be used under the file's bounds: its address must be an https
 * address whose host the file allows. Asked when it is saved, when it is read back and when it is
 * used. The words never repeat the address.
 */
export function serverDraftModelProblems(
  bounds: ServerDraftBounds,
  model: ServerDraftModel,
): SettingProblem[] {
  const address = modelBaseUrl(model.baseUrl, bounds.allowedModelHosts, model.provider);
  if (address.ok) return [];
  return [
    {
      path: 'baseUrl',
      message:
        address.problem === 'host'
          ? `names a host that is not allowed here. The config file allows: ${bounds.allowedModelHosts.join(', ')}`
          : 'must be an https address with no port, sign-in, query or fragment, and without the request path on the end (such as https://api.example.com/v1)',
    },
  ];
}

/** The same for the repos listed by hand: each address must be a repo the file's patterns allow. */
export function serverDraftReposProblems(
  bounds: ServerDraftBounds,
  repos: ServerDraftRepos,
): SettingProblem[] {
  const patterns = serverDraftPatterns(bounds);
  const problems: SettingProblem[] = [];
  for (const [name, repo] of Object.entries(repos)) {
    const id = parseRepoUrl(repo.url);
    if (id === null) {
      problems.push({
        path: `${name}.url`,
        message:
          'must be https://<host>/<owner>/<repo> and nothing more: no sign-in, port, query or further path',
      });
    } else if (!repoAllowed(id, patterns)) {
      problems.push({
        path: `${name}.url`,
        message: 'is not a repo the config file allows to be cloned (plan.serverDraft.allowedRepos)',
      });
    }
    if (repo.ref !== undefined && !isRepoRef(repo.ref)) {
      problems.push({ path: `${name}.ref`, message: 'must be a branch or tag name' });
    }
  }
  return problems;
}

/** A variable NAME. A key does not fit, so one pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .max(100)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** Letter case in ASCII only: Unicode's lower-casing turns some look-alikes into ordinary letters. */
const AddressList = z
  .array(z.email().max(254))
  .max(500)
  .transform((emails) => [...new Set(emails.map(asciiLower))])
  .default([]);
const GroupList = z.array(z.string().min(1).max(200)).max(100).default([]);

/**
 * Roles: admin (settings and secrets), member (everything switched on) and viewer (reading only).
 * A person's role is the first that fits, in this order: admin (`admins`, `adminGroups`), viewer
 * (`viewers`, `viewerGroups`), member (`members`, `memberGroups`), then `defaultRole`.
 */
export const RolesConfigSchema = z.strictObject({
  /** For everyone no list or group names. `viewer` here makes Rangefinder read-only for all but those named as members. */
  defaultRole: z.enum(['member', 'viewer']).default('member'),
  members: AddressList,
  viewers: AddressList,
  memberGroups: GroupList,
  viewerGroups: GroupList,
  adminGroups: GroupList,
});
export type RolesConfig = z.infer<typeof RolesConfigSchema>;

export const asciiLower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

export const FileStoreConfigSchema = z.strictObject({
  /** "sqlite" (a file) is the default: a config with no `kind` is read as it always was. */
  kind: z.literal('sqlite').optional(),
  /** The store's file. It is made when it is not there; its directory must already exist. */
  path: z
    .string()
    .min(1)
    .max(1000)
    .refine(
      (path) => isAbsolute(path) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path),
      'must be an absolute path to a file',
    ),
  /** The NAME of the variable holding the master key: 32 bytes in base64. Never the key itself. */
  keyEnv: EnvNameSchema,
});

/**
 * The store in a Postgres server instead of a file (docs/design/clustering.md). The connection
 * string is read from the variable `urlEnv` names, never written here: it holds a password.
 */
const PostgresStoreConfigSchema = z.strictObject({
  kind: z.literal('postgres'),
  /** The NAME of the variable holding the connection string (`postgres://user:password@host/db`). */
  urlEnv: EnvNameSchema,
  /** The NAME of the variable holding the master key, as for a file store. */
  keyEnv: EnvNameSchema,
  /** The schema this store lives in: lower case letters, digits and underscores. Made when it is not there. */
  schema: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/, 'must be lower case letters, digits and underscores, up to 63 long')
    .default('rf_store'),
  /** The most connections this process holds open to the server. */
  poolMax: z.number().int().min(1).max(100).default(10),
});

/**
 * Where Rangefinder keeps what is changed from the app: the settings admins override, the secrets
 * in the vault and the history of both. Only the shape is checked here; the file (or the server)
 * and the key are checked when the store is opened.
 */
export const StoreConfigSchema = z.union([FileStoreConfigSchema, PostgresStoreConfigSchema]);
export type FileStoreConfig = z.infer<typeof FileStoreConfigSchema>;
export type PostgresStoreConfig = z.infer<typeof PostgresStoreConfigSchema>;
/** The store as a file, or undefined for none or for one kept in Postgres. */
export const fileStoreOf = (
  store: z.infer<typeof StoreConfigSchema> | undefined,
): FileStoreConfig | undefined => (store?.kind === 'postgres' ? undefined : store);
export type StoreConfig = z.infer<typeof StoreConfigSchema>;

/**
 * The Specify module's own settings. Only in the config file: how often a model may be asked is a
 * matter of money, and is not the app's to change.
 */
export const SpecifyConfigSchema = z.strictObject({
  /**
   * How many times "Gather from sources" may be used in a day (a UTC day). Counted only where a
   * store is configured: without one there is nowhere to keep a count.
   */
  limits: z
    .strictObject({
      perPersonPerDay: z.number().int().min(1).max(1000).default(30),
      perDay: z.number().int().min(1).max(10_000).default(200),
    })
    .prefault({}),
  /**
   * How many days a linked document (a design, a solution design, a journey, a decision record)
   * may go since it was last checked against the code or the system before Walk the board
   * lists it. Links never checked are listed too. `null` turns the advice off: nothing is then
   * read for it. Only in the file.
   */
  linksCheckedWithinDays: z.number().int().min(1).max(3650).nullable().default(DEFAULT_LINK_CHECK_DAYS),
  /**
   * Reading what the linked documents point at, so that Walk the board can say which no longer
   * answer, moved, or refuse access. Off unless `hosts` lists at least one: only those exact host
   * names are ever called, over https, read-only, through the tenant's guarded fetch where there is
   * one. Needs `linksCheckedWithinDays` to be a number. Only in the file.
   */
  linkReading: z
    .strictObject({
      hosts: z
        .array(
          z
            .string()
            .transform(asciiLower)
            .pipe(
              z
                .string()
                .regex(
                  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/,
                  'must be a host name, lower case, with no port and no path',
                ),
            ),
        )
        .max(50)
        .default([]),
      /** How long one call may take. */
      timeoutSeconds: z.number().int().min(1).max(30).default(5),
      /** Most bytes of an answer that are read (for its title). */
      maxBytes: z.number().int().min(1024).max(262_144).default(65_536),
      /** Most distinct links one view of the walk reads; the rest are counted as not read. */
      maxLinks: z.number().int().min(1).max(50).default(20),
      /** How long an answer is kept before the link is asked again. */
      cacheMinutes: z.number().int().min(1).max(1440).default(60),
    })
    .optional(),
  /**
   * How many days an open question may wait before the page points it out (the book's chapter 18:
   * a proxy owner who must ask someone not in the room). Advice only. `null`, the default, is off:
   * the age of each question is still shown. Only in the file.
   */
  questionWaitDays: z.number().int().min(1).max(3650).nullable().default(null),
  /**
   * Whether a committed slice with no authority note (what its owner settles alone, what goes up,
   * and who the real decider is) is pointed out. Advice only, and off unless this is true.
   */
  authorityAtCommitment: z.boolean().default(false),
  /**
   * The program's business terms (the book's chapter 8): each with one meaning, and the other words
   * people use for it that the list says not to. The check of a slice's words reads this list, by
   * rule and with no model. Empty, the default, is no list: nothing is then checked. Only in the
   * file: the words belong to the people who own them, and are reviewed like any change.
   */
  terms: z
    .array(
      z.strictObject({
        term: z
          .string()
          .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,60}$/u, 'must be one short line of plain text')
          .refine((v) => v.trim() !== '', 'must not be blank'),
        meaning: z
          .string()
          .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,300}$/u, 'must be one line of plain text')
          .refine((v) => v.trim() !== '', 'must not be blank'),
        notThese: z
          .array(
            z.string().regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,60}$/u, 'must be one short line of plain text'),
          )
          .max(10)
          .default([]),
      }),
    )
    .max(100)
    .default([]),
  /**
   * Whether the check of a slice's words may also ask the configured agent (the book's example
   * prompt 25, over the list and the slice's words; the code is not read). Off unless true. It
   * counts against `specify.limits` like any other use of the agent.
   */
  termsModelPass: z.boolean().default(false),
});
export type SpecifyConfig = z.infer<typeof SpecifyConfigSchema>;
/** The limits in use when the config says nothing of them. */
export const DEFAULT_SPECIFY_LIMITS = SpecifyConfigSchema.parse({}).limits;

/**
 * The reporting module's one setting. Only in the config file: how much history is read is what
 * the module costs the tracker.
 */
export const ReportingConfigSchema = z.strictObject({
  /** How many whole weeks of history the measures rest on. Weeks are Monday to Sunday, in UTC. */
  weeks: z.number().int().min(MIN_FORECAST_WEEKS).max(MAX_HISTORY_WEEKS).default(DEFAULT_HISTORY_WEEKS),
  /**
   * A day (YYYY-MM-DD) a person sets after a lasting change to a team: the history before it is
   * ignored, and the pages and the report say so. Left out, none is. Weeks still begin on a Monday,
   * so the first whole week counted is the first that starts on or after the day.
   */
  historyFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a day written YYYY-MM-DD')
    .refine((day) => {
      const at = new Date(`${day}T00:00:00.000Z`);
      return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
    }, 'must be a real day')
    .optional(),
});
export type ReportingConfig = z.infer<typeof ReportingConfigSchema>;

/**
 * What Rangefinder may do to a pull request (docs/pr-actions.md). Both are off unless somebody turns
 * them on, and both are tier 2 settings an admin can change on the Settings page. There is no setting
 * that approves a pull request, and none that makes Rangefinder merge on its own.
 */
export const PrActionsConfigSchema = z.strictObject({
  /**
   * Lets a signed-in person who has connected their own GitHub account merge a pull request from
   * the review page, as themselves. Rangefinder itself never merges: see docs/pr-actions.md.
   */
  merges: z.boolean().default(false),
  /**
   * Leaves the review's result on the pull request's head commit as a commit status, "success" or
   * "failure", with the deployment's own credential. A team may require it in its own branch
   * protection; Rangefinder never does. This CHANGES the earlier rule that gates only comment.
   */
  statusCheck: z.boolean().default(false),
  /** How a merge is made. Only in the file: the host's own repository settings may allow fewer. */
  mergeMethod: z.enum(['merge', 'squash', 'rebase']).default('merge'),
});
export type PrActionsConfig = z.infer<typeof PrActionsConfigSchema>;
/** The pull request actions in use: the file's, or everything off where it says nothing. */
export const prActionsSettings = (config: { prActions?: PrActionsConfig | undefined }): PrActionsConfig =>
  config.prActions ?? PrActionsConfigSchema.parse({});

/**
 * The Operate module's settings (docs/operate.md). Only in the config file. Every one has a
 * default, so `modules.operate: true` alone is enough to start.
 */
export const OperateConfigSchema = z.strictObject({
  /**
   * The branches that are the main line: a merge into one of these is listed under "what changed
   * recently". Names only, compared exactly.
   */
  mainLine: z.array(z.string().min(1).max(200)).min(1).max(10).default(['main', 'master']),
});
export type OperateConfig = z.infer<typeof OperateConfigSchema>;
/** The Operate settings in use: the file's, or the defaults where it says nothing. */
export const operateSettings = (config: { operate?: OperateConfig | undefined }): OperateConfig =>
  config.operate ?? OperateConfigSchema.parse({});

/**
 * The diagnostics download's error journal (docs/first-contact.md). Only in the config file. With a
 * store, the last errors of each backend are kept there and survive a restart; this says for how
 * long. Without a store they are kept in memory and lost on a restart.
 */
export const DiagnosticsConfigSchema = z.strictObject({
  /** Errors older than this many days are not shown and are dropped as new ones are kept. */
  retentionDays: z.number().int().min(1).max(90).default(14),
});
export type DiagnosticsConfig = z.infer<typeof DiagnosticsConfigSchema>;
/** The diagnostics settings in use: the file's, or the defaults where it says nothing. */
export const diagnosticsSettings = (config: {
  diagnostics?: DiagnosticsConfig | undefined;
}): DiagnosticsConfig => config.diagnostics ?? DiagnosticsConfigSchema.parse({});

/**
 * A tenant whose people are signed in through the platform's own identity (see docs/multi-tenancy.md,
 * "Self-service sign-up"): the sign-in is the platform's, with nothing more to set here. Only a
 * multi-tenant deployment that offers sign-up can serve it; the single-tenant server refuses it.
 */
export const PlatformIdentityConfigSchema = z.strictObject({
  kind: z.literal('platform'),
  /** How long a person stays signed in. */
  sessionHours: z.number().int().min(1).max(720).default(8),
  /** A session left unused this long ends. 0 turns the idle limit off. */
  idleMinutes: z.number().int().min(0).max(43_200).default(120),
  /** As for the other kinds: an admin must have a verified address. Signing in always does. */
  adminsNeedVerifiedEmail: z.boolean().default(true),
});

const EMAIL_DOMAIN = z
  .string()
  .max(253)
  .transform((value) => value.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
        'must be a domain such as example.com, with no @',
      ),
  );
export const MemberEmailsSchema = z
  .array(z.email().max(254))
  .max(500)
  .transform((emails) => [...new Set(emails.map(asciiLower))]);
export const MemberDomainsSchema = z
  .array(EMAIL_DOMAIN)
  .max(50)
  .transform((domains) => [...new Set(domains)]);
export const MembersConfigSchema = z.strictObject({
  emails: MemberEmailsSchema.default([]),
  domains: MemberDomainsSchema.default([]),
});

export const RangefinderConfigSchema = z
  .strictObject({
    server: z
      .strictObject({
        host: z.string().min(1).default('127.0.0.1'),
        port: z.number().int().min(1).max(65535).default(4400),
        /**
         * Where people reach this deployment, as an https origin such as https://rangefinder.example.
         * Only used to link back from messages it posts; left out, messages carry no links.
         */
        publicUrl: z
          .string()
          .max(300)
          .refine(isHttpsOrigin, 'must be an https origin, such as https://rangefinder.example')
          .optional(),
      })
      .default({ host: '127.0.0.1', port: 4400 }),
    modules: ModulesSchema.strict(),
    /**
     * Where features, slices and tasks live. "memory" is the sample data. "none" is for a team that
     * uses only the parts needing no tracker (the review): every list of slices is then empty.
     */
    tracker: TrackerBackendSchema,
    /** Later plans add members: trusted proxy, ... */
    identity: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('local'), user: UserSchema.strict() }),
      TrustedProxyIdentityConfigSchema,
      AwsAlbIdentityConfigSchema,
      OidcIdentityConfigSchema,
      PlatformIdentityConfigSchema,
    ]),
    /**
     * Who besides the admins may sign in, for a tenant whose sign-in is the platform's
     * (`identity.kind: platform`). An admin of the tenant edits it from the app: it is a tier 2
     * setting. Ignored by every other kind of sign-in, which has its own rules.
     */
    members: MembersConfigSchema.optional(),
    /** The team board's limits and when a slice counts as stuck. Defaults are the book's. */
    board: BoardSummaryConfigSchema.prefault({}),
    /** When `rangefinder audit` points a ticket out. Defaults are in core's audit.ts. */
    audit: AuditConfigSchema.prefault({}),
    /**
     * How long the audit log of sign-ins, people, settings, secrets and moves is kept, and where it is
     * sent besides (docs/audit-log.md). Not `audit`, which is `rangefinder audit` for tickets. Both
     * parts are tier 2 settings, held to what the platform allows on a shared server.
     */
    auditLog: AuditLogConfigSchema.optional(),
    /** Where the morning summary is posted. "none" means it is only shown, never sent. */
    notifier: NotifierBackendSchema.default({ kind: 'none' }),
    /**
     * Email (docs/email.md): the sender for the product's own system messages. Resend is the first
     * provider. Left out: nothing is sent. A single-tenant deployment has no system message to send
     * yet, so this is for `rangefinder email test` and the Setup check; on a shared server a tenant
     * may not set it (the platform's own sender is `platform.email`).
     */
    email: EmailConfigSchema.optional(),
    /**
     * Where Rangefinder's OWN metrics, traces and logs are sent: an OpenTelemetry collector over
     * OTLP/HTTP with JSON (docs/telemetry.md). Off unless `enabled: true`. On a shared server a tenant
     * file may not set it (the platform's is `platform.telemetry`; a tenant's own is a setting in the app).
     */
    telemetry: TelemetryFileSchema.optional(),
    /**
     * A tenant's own telemetry destination (a tier 2 setting, `tenantTelemetry`): used only on a shared
     * server whose platform file sets `platform.telemetry.tenantExportersAllowed`. See docs/telemetry.md.
     */
    tenantTelemetry: TenantTelemetrySchema.nullable().optional(),
    /** Where code and pull requests live. "memory" is the sample data; "none" hides everything that needs it. */
    sourceControl: SourceControlBackendSchema.default({ kind: 'none' }),
    /** Things the server does on its own at set times. Nothing, unless configured. */
    schedule: z
      .strictObject({
        /** Post the walk-the-board summary through the notifier. */
        boardSummary: ScheduleSpecSchema.optional(),
        /** Compare each document in `agentJobs.documentCheck` with the code and propose a correction. Needs the store. */
        documentCheck: ScheduleSpecSchema.optional(),
      })
      .default({}),
    /**
     * What answers the model half of the checks: a headless agent run as a command, or a model
     * asked over its API. "none" means rules only.
     */
    agent: AgentBackendSchema.default({ kind: 'none' }),
    /** Hand to agent (docs/handoff.md). Left out, nothing is handed off and nothing else changes. */
    handoff: HandoffConfigSchema.optional(),
    /** Runs left and collected later (docs/design/agent-jobs.md). The defaults are in use when it is left out. */
    agentJobs: AgentJobsConfigSchema.prefault({}),
    /** Settings of the plan module beyond its switch. Nothing, unless configured. */
    plan: z
      .strictObject({
        /** Left out, plans are not drafted here and nothing else changes. */
        draft: PlanDraftConfigSchema.optional(),
        /** Drafting on a shared server, with the server's own clones and a model API. Needs a store. */
        serverDraft: PlanServerDraftConfigSchema.optional(),
      })
      .default({}),
    /** When set, only this team's slices are shown. */
    /**
     * The team shown when a person has not chosen one. A team is a way of looking, not a wall: anyone
     * signed in can choose another team, or all of them. Leave it out, or null, to show every team.
     */
    defaultTeam: z
      .string()
      .refine(isTeamName, 'must be a team name: one line, no spaces at either end, and not "*"')
      .nullable()
      .default(null),
    /** Demo mode: sample data, and local identity allowed on any host. Never set this for real use. */
    demo: z.boolean().default(false),
    /**
     * Who may change settings and secrets from the app, by the email address they sign in with.
     * Letter case is ignored. Empty or left out, nobody can; with local identity the one local
     * person always can. Only ever set here: the app cannot add to its own admins.
     */
    admins: z
      .array(z.email().max(254))
      .max(200)
      .transform((emails) => [...new Set(emails.map(asciiLower))])
      .default([]),
    /**
     * Who may only look. Left out, everyone signed in is a member, as before: they may do all that
     * the config switches on, and the admins and release owners may do their one thing more.
     * See docs/roles.md.
     */
    roles: RolesConfigSchema.optional(),
    /** Left out, there is no store: nothing can be changed from the app, and nothing else changes. */
    store: StoreConfigSchema.optional(),
    /** Proof and release (docs/release.md). Only read when modules.release is on. */
    release: z.lazy(() => ReleaseConfigSchema).optional(),
    /**
     * Where pages may be read from by link, for the Specify module. Left out, no link is read.
     * Only in the file: it says where the deployment's credential may be sent and what it may read.
     */
    documents: DocumentsBackendSchema.optional(),
    /**
     * Where alerts and measures are read from, to sit beside what changed (docs/observability.md).
     * Left out, none are. Read only. Its queries are also a setting of the app (`observability.queries`).
     */
    observability: ObservabilityBackendSchema.optional(),
    /**
     * Where flags are switched, read beside what people record on a slice (docs/launchdarkly.md).
     * Read-only: nothing is ever switched. Left out, only what people record is shown.
     */
    flagService: FlagServiceBackendSchema.optional(),
    /**
     * Where deployments are read from (GitHub's or GitLab's deployments API), for the DORA measures,
     * what changed beside an incident and the deployment board (docs/deployments.md). Left out,
     * none are read from a service. Read-only.
     */
    deployments: DeploymentsBackendSchema.optional(),
    /** The Specify module's limits. Left out, the defaults are in use. */
    specify: SpecifyConfigSchema.optional(),
    /** Flow measures and the report (docs/reporting.md). Only read when modules.reporting is on. */
    reporting: ReportingConfigSchema.optional(),
    /** The public read API and its access tokens (docs/api.md). Left out, tokens are off. */
    api: ApiConfigSchema.optional(),
    scim: ScimConfigSchema.optional(),
    /** Merging as a person, and the review's commit status (docs/pr-actions.md). Left out, both are off. */
    prActions: PrActionsConfigSchema.optional(),
    /** Operate (docs/operate.md). Only read when modules.operate is on. Left out, the defaults are in use. */
    operate: OperateConfigSchema.optional(),
    /** How long the diagnostics download keeps errors (docs/first-contact.md). Left out, 14 days. */
    diagnostics: DiagnosticsConfigSchema.optional(),
    /** The review's own settings (docs/review.md). Left out, the defaults are in use. */
    review: ReviewConfigSchema.prefault({}),
    /**
     * The first-run checklist an admin is shown until it is put away (docs/setup-walkthrough.md).
     * Left out, it is not put away. An admin sets it from the app: it is a tier 2 setting.
     */
    onboarding: z.strictObject({ dismissed: z.boolean().default(false) }).optional(),
    /**
     * Systems the team does not control (docs/systems.md): the environment map. Only in the
     * file: it is config with a named owner, shown read-only and never written by the app.
     */
    systems: z.strictObject({ environmentMap: EnvironmentMapSchema.optional() }).optional(),
  })
  .superRefine((config, ctx) => {
    if (config.demo && config.store) {
      ctx.addIssue({
        code: 'custom',
        path: ['store'],
        message:
          'cannot be set in demo mode: demo answers to anyone as the one local person, who is an admin. Remove store, or set demo to false',
      });
    }
    // Moves are each person's own act with their own account. The account the config names is
    // everybody's on a shared server, so it may move only where there is one person: local identity.
    const moves = config.tracker.kind === 'none' ? undefined : config.tracker.moves;
    if (moves?.enabled) {
      if (moves.useConfiguredAccount && config.identity.kind !== 'local') {
        ctx.addIssue({
          code: 'custom',
          path: ['tracker', 'moves', 'useConfiguredAccount'],
          message:
            'is only for identity.kind local, one person on their own machine: with any other identity every signed-in person would move work as the one account the config names. Remove it, and each person connects their own account',
        });
      }
      if (config.tracker.kind === 'memory' && !moves.useConfiguredAccount) {
        ctx.addIssue({
          code: 'custom',
          path: ['tracker', 'moves', 'useConfiguredAccount'],
          message:
            "must be true for the sample data: it has no accounts for a person to connect, so its moves are the one local person's",
        });
      }
      if (moves.oauth) {
        if (moves.oauth.redirectUri === undefined && config.server.publicUrl === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracker', 'moves', 'oauth', 'redirectUri'],
            message:
              'is needed when server.publicUrl is not set: it is the callback the Atlassian app was registered with',
          });
        }
        if (config.tracker.kind !== 'jira') {
          ctx.addIssue({
            code: 'custom',
            path: ['tracker', 'moves', 'oauth'],
            message: 'is for a Jira tracker only',
          });
        }
        if (!config.store) {
          ctx.addIssue({
            code: 'custom',
            path: ['tracker', 'moves', 'oauth'],
            message: "needs a store: each person's grant is kept there, sealed",
          });
        }
      }
      if (!moves.useConfiguredAccount && !config.store) {
        ctx.addIssue({
          code: 'custom',
          path: ['tracker', 'moves'],
          message:
            'needs a store: each person\'s own connection to the tracker is kept there, sealed. Set "store" (docs/settings.md)',
        });
      }
    }
    // Authoring is made with the same per-person connection a move uses, so it needs moves on.
    const authoring = config.tracker.kind === 'none' ? undefined : config.tracker.authoring;
    if (authoring?.enabled && !moves?.enabled) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracker', 'authoring', 'enabled'],
        message:
          "needs tracker.moves.enabled: features and slices are written with each person's own tracker account, the connection moves use, never a shared one",
      });
    }
    const cloud = config.handoff?.cloud;
    if (cloud?.enabled === true && Object.keys(cloud.repos).length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['handoff', 'cloud', 'repos'],
        message:
          'needs at least one repo: name each repo that may be handed to the cloud, with the https address cloud-agents clones it from',
      });
    }
    if (cloud?.spaces?.planDraft === true && cloud.spaces.enabled !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['handoff', 'cloud', 'spaces', 'planDraft'],
        message:
          'needs handoff.cloud.spaces.enabled: a plan draft is asked of a planner session inside the slice’s space',
      });
    }
    if (cloud?.spaces?.enabled === true && cloud.enabled !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['handoff', 'cloud', 'spaces', 'enabled'],
        message: 'needs handoff.cloud.enabled: spaces are part of handing work to the cloud',
      });
    }
    const handoff = config.handoff;
    if (handoff?.enabled) {
      const issue = (path: (string | number)[], message: string) =>
        ctx.addIssue({ code: 'custom', path: ['handoff', ...path], message });
      const checkouts = config.plan.draft?.checkouts;
      if (handoff.repos.length === 0) {
        issue(['repos'], 'needs at least one repo: name the repos that may be handed off');
      }
      if (checkouts === undefined) {
        issue(
          [],
          'needs plan.draft.checkouts: the repos that may be handed off are the checkouts on this machine',
        );
      } else {
        handoff.repos.forEach((name, index) => {
          if (!Object.hasOwn(checkouts, name)) {
            issue(['repos', index], 'has no checkout in plan.draft.checkouts: add it there, or take it out');
          }
        });
        if (handoff.worktreeDir !== undefined) {
          const dir = realishSync(handoff.worktreeDir);
          const under = (inner: string, outer: string) =>
            inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
          if (
            Object.values(checkouts).some((checkout) => {
              const there = realishSync(checkout);
              return under(dir, there) || under(there, dir);
            })
          ) {
            issue(
              ['worktreeDir'],
              'must be a directory outside every checkout: an agent started there must never read or change your own working tree',
            );
          }
        }
      }
    }
    const serverDraft = config.plan.serverDraft;
    if (serverDraft) {
      const at = ['plan', 'serverDraft'];
      const issue = (path: (string | number)[], message: string) =>
        ctx.addIssue({ code: 'custom', path: [...at, ...path], message });
      if (config.plan.draft) {
        issue(
          [],
          'cannot be set together with plan.draft: a deployment drafts in one way. Remove one of the two',
        );
      }
      if (!config.store) {
        issue(
          [],
          'needs a store: the model, the repos and their secrets are kept there. Set "store" (docs/settings.md)',
        );
      }
      const dir = resolve(serverDraft.dir);
      if (parse(dir).root === dir || dir === resolve(homedir())) {
        issue(
          ['dir'],
          'must not be the filesystem root or the home directory: it is a place for clones alone',
        );
      }
      const fileStore = fileStoreOf(config.store);
      if (fileStore) {
        const storeDir = resolve(dirname(fileStore.path));
        const under = (inner: string, outer: string) =>
          inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
        if (under(dir, storeDir) || under(storeDir, dir)) {
          issue(
            ['dir'],
            "must be apart from the store's directory: what a repo holds must never sit beside the store or its key",
          );
        }
      }
      serverDraft.allowedRepos.forEach((text, index) => {
        const read = parseRepoPattern(text, serverDraft.allowedGitHosts);
        // The words say what is wrong and never repeat the entry.
        if (!read.ok) issue(['allowedRepos', index], read.problem);
      });
      // The file's own defaults obey the file's own bounds, exactly as a value from the app must.
      if (serverDraft.model) {
        for (const problem of serverDraftModelProblems(serverDraft, serverDraft.model)) {
          issue(['model', ...problem.path.split('.')], problem.message);
        }
      }
      for (const problem of serverDraftReposProblems(serverDraft, serverDraft.repos)) {
        issue(['repos', ...problem.path.split('.')], problem.message);
      }
    }
    if (config.schedule.boardSummary && config.notifier.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'boardSummary'],
        message: 'a scheduled summary needs somewhere to post: set "notifier"',
      });
    }
    if (config.schedule.boardSummary && config.tracker.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'boardSummary'],
        message: 'a scheduled summary needs a tracker to summarise: there is none',
      });
    }
    if (config.schedule.boardSummary && !config.modules.boardSummary) {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'boardSummary'],
        message: 'a scheduled summary needs modules.boardSummary switched on',
      });
    }
    if (config.schedule.documentCheck && !config.agentJobs.documentCheck) {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule', 'documentCheck'],
        message: 'a scheduled document check needs agentJobs.documentCheck: which documents, and which repos',
      });
    }
    if (config.agentJobs.documentCheck) {
      const check = config.agentJobs.documentCheck;
      const at = ['agentJobs', 'documentCheck'];
      if (!config.documents) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'documents'],
          message: 'a document check reads the documents through the `documents` backend: set it up first',
        });
      }
      if (!config.store) {
        ctx.addIssue({
          code: 'custom',
          path: ['agentJobs'],
          message: 'a document check keeps its result as a job, which needs a store: set "store"',
        });
      }
      const checkouts = config.plan.draft?.checkouts;
      check.documents.forEach((document, index) => {
        if (checkouts === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'documents', index, 'repos'],
            message:
              'needs plan.draft.checkouts: the code is read from the checkouts on this machine, as a draft does',
          });
          return;
        }
        document.repos.forEach((name, repo) => {
          if (!Object.hasOwn(checkouts, name)) {
            ctx.addIssue({
              code: 'custom',
              path: [...at, 'documents', index, 'repos', repo],
              message: 'has no checkout in plan.draft.checkouts: add it there, or take it out',
            });
          }
        });
      });
      const names = check.documents.map((document) => document.name);
      if (new Set(names).size !== names.length) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'documents'],
          message: 'each document needs a name of its own',
        });
      }
    }
    if (config.modules.review && config.sourceControl.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['modules', 'review'],
        message: 'the review module needs source control: set "sourceControl"',
      });
    }
    if (config.roles) {
      if (config.identity.kind === 'local') {
        ctx.addIssue({
          code: 'custom',
          path: ['roles'],
          message:
            'needs a sign-in that says who people are: with identity.kind local everyone is the one local person, and a role would mean nothing',
        });
      } else if (config.identity.kind === 'platform') {
        if (
          config.roles.memberGroups.length > 0 ||
          config.roles.viewerGroups.length > 0 ||
          config.roles.adminGroups.length > 0
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['roles'],
            message:
              'cannot name groups with identity.kind platform: that sign-in does not pass groups on. Use the addresses lists',
          });
        }
      } else if (
        (config.roles.memberGroups.length > 0 ||
          config.roles.viewerGroups.length > 0 ||
          config.roles.adminGroups.length > 0) &&
        config.identity.claims.groups === undefined
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['identity', 'claims', 'groups'],
          message: 'is needed when roles names groups: it is the claim of the sign-in that lists them',
        });
      }
    }
    if (
      config.identity.kind === 'oidc' &&
      config.identity.redirectUri === undefined &&
      config.server.publicUrl === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['identity', 'redirectUri'],
        message:
          'is needed when server.publicUrl is not set: it is the callback registered with the identity provider',
      });
    }
    if (config.sourceControl.kind === 'github' && config.sourceControl.userAuth) {
      if (config.sourceControl.userAuth.redirectUri === undefined && config.server.publicUrl === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['sourceControl', 'userAuth', 'redirectUri'],
          message:
            'is needed when server.publicUrl is not set: it is the callback the GitHub App was registered with',
        });
      }
      if (!config.store) {
        ctx.addIssue({
          code: 'custom',
          path: ['sourceControl', 'userAuth'],
          message: "needs a store: each person's sign-in is kept there, sealed",
        });
      }
    }
    if (config.defaultTeam && config.tracker.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultTeam'],
        message: 'defaultTeam needs a tracker to ask about teams: leave it out, or configure a tracker',
      });
    }
    if (config.defaultTeam && config.tracker.kind === 'jira' && !config.tracker.owningTeamField) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracker', 'owningTeamField'],
        message: 'is needed when defaultTeam is set: it says which Jira field holds the team',
      });
    }
  });

export type RangefinderConfig = z.infer<typeof RangefinderConfigSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** A config file is small. Anything larger is a mistake, or something else entirely. */
const MAX_CONFIG_BYTES = 64_000;

/** YAML as plain data only: one document, the YAML 1.2 core types, no custom tags, few aliases. */
function parseYaml(text: string, from: string): unknown {
  const documents = parseAllDocuments(text, {
    version: '1.2',
    schema: 'core',
    uniqueKeys: true,
    customTags: [],
  });
  if (documents.length > 1) throw new ConfigError(`${from} must hold one document, not several`);
  const document = documents[0];
  if (!document) return null;
  const problem = [...document.errors, ...document.warnings][0];
  if (problem) {
    // Where, never what: the line could hold a secret someone pasted in by mistake.
    const line = problem.linePos?.[0].line;
    throw new ConfigError(`${from} is not valid YAML${line ? ` (line ${line})` : ''}`);
  }
  try {
    // A config has no need of aliases beyond a handful; many is how a small file becomes a huge value.
    return document.toJS({ maxAliasCount: 20 });
  } catch {
    throw new ConfigError(`${from} is not valid YAML: it repeats itself too many times over`);
  }
}

/**
 * Reads a file of YAML (`.yaml`, `.yml`) or JSON (`.json`), chosen by its extension, as plain
 * data. `label` is how a message names it ("Config file", "Platform config file").
 */
export function readConfigData(path: string, label = 'Config file'): unknown {
  const extension = extname(path).toLowerCase();
  if (!['.yaml', '.yml', '.json'].includes(extension)) {
    throw new ConfigError(`${label} ${path} must end in .yaml, .yml or .json`);
  }
  let text: string;
  try {
    if (statSync(path).size > MAX_CONFIG_BYTES) throw new ConfigError(`${label} ${path} is too large`);
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Cannot read ${label.toLowerCase()} ${path}`);
  }
  if (extension === '.json') {
    try {
      return JSON.parse(text);
    } catch {
      throw new ConfigError(`${label} ${path} is not valid JSON`);
    }
  }
  return parseYaml(text, `${label} ${path}`);
}

/** Reads a config file: YAML (`.yaml`, `.yml`) or JSON (`.json`), chosen by its extension. */
export function loadConfig(path: string): RangefinderConfig {
  return checked(readConfigData(path), `Config file ${path}`);
}

/** The name of the environment variable that may hold the config itself, as YAML. */
export const CONFIG_TEXT_ENV = 'RANGEFINDER_CONFIG_YAML';

/**
 * Reads a config given as text, not as a file: for a host that sets environment variables more
 * easily than it mounts files. `from` names where the text came from, for the messages. The same
 * bounds and checks as a file; the text is never echoed.
 */
export function loadConfigText(text: string, from: string): RangefinderConfig {
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) throw new ConfigError(`${from} is too large`);
  return checked(parseYaml(text, from), from);
}

function checked(raw: unknown, from: string): RangefinderConfig {
  const parsed = RangefinderConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(describeIssue).join('; ');
    throw new ConfigError(`${from} is invalid: ${problems}`);
  }
  return parsed.data;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const base = issue.path.join('.');
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((k) => `${base ? `${base}.` : ''}${k}: unknown setting`).join('; ');
  }
  return `${base || '(root)'}: ${issue.message}`;
}
