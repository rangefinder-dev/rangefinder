import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';
import { ApiAgentConfigSchema } from '@rangefinder-dev/adapter-agent-api';
import { CommandAgentConfigSchema } from '@rangefinder-dev/adapter-agent-command';
import { GitHubConfigSchema } from '@rangefinder-dev/adapter-github';
import { TrustedProxyIdentityConfigSchema } from '@rangefinder-dev/adapter-identity-proxy';
import { JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { TeamsNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-teams';
import { WebhookNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-webhook';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { AuditConfigSchema, ModulesSchema, UserSchema } from '@rangefinder-dev/core';
import { parseAllDocuments } from 'yaml';
import { z } from 'zod';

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

/** A variable NAME. A key does not fit, so one pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .max(100)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** Letter case in ASCII only: Unicode's lower-casing turns some look-alikes into ordinary letters. */
export const asciiLower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

/**
 * Where Rangefinder keeps what is changed from the app: the settings admins override, the secrets
 * in the vault and the history of both. Only the shape is checked here; the file and the key are
 * checked when the store is opened.
 */
export const StoreConfigSchema = z.strictObject({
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
export type StoreConfig = z.infer<typeof StoreConfigSchema>;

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
    tracker: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('none') }),
      z.strictObject({ kind: z.literal('memory') }),
      JiraTrackerConfigSchema,
    ]),
    /** Later plans add members: trusted proxy, ... */
    identity: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('local'), user: UserSchema.strict() }),
      TrustedProxyIdentityConfigSchema,
    ]),
    /** The team board's limits and when a slice counts as stuck. Defaults are the book's. */
    board: BoardSummaryConfigSchema.prefault({}),
    /** When `rangefinder audit` points a ticket out. Defaults are in core's audit.ts. */
    audit: AuditConfigSchema.prefault({}),
    /** Where the morning summary is posted. "none" means it is only shown, never sent. */
    notifier: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('none') }),
        WebhookNotifierConfigSchema,
        TeamsNotifierConfigSchema,
      ])
      .default({ kind: 'none' }),
    /** Where code and pull requests live. "memory" is the sample data; "none" hides everything that needs it. */
    sourceControl: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('none') }),
        z.strictObject({ kind: z.literal('memory') }),
        GitHubConfigSchema,
      ])
      .default({ kind: 'none' }),
    /** Things the server does on its own at set times. Nothing, unless configured. */
    schedule: z
      .strictObject({
        /** Post the walk-the-board summary through the notifier. */
        boardSummary: ScheduleSpecSchema.optional(),
      })
      .default({}),
    /**
     * What answers the model half of the checks: a headless agent run as a command, or a model
     * asked over its API. "none" means rules only.
     */
    agent: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('none') }),
        CommandAgentConfigSchema,
        ApiAgentConfigSchema,
      ])
      .default({ kind: 'none' }),
    /** Settings of the plan module beyond its switch. Nothing, unless configured. */
    plan: z
      .strictObject({
        /** Left out, plans are not drafted here and nothing else changes. */
        draft: PlanDraftConfigSchema.optional(),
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
    /** Left out, there is no store: nothing can be changed from the app, and nothing else changes. */
    store: StoreConfigSchema.optional(),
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
    if (config.modules.review && config.sourceControl.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['modules', 'review'],
        message: 'the review module needs source control: set "sourceControl"',
      });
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

/** Reads a config file: YAML (`.yaml`, `.yml`) or JSON (`.json`), chosen by its extension. */
export function loadConfig(path: string): RangefinderConfig {
  const extension = extname(path).toLowerCase();
  if (!['.yaml', '.yml', '.json'].includes(extension)) {
    throw new ConfigError(`Config file ${path} must end in .yaml, .yml or .json`);
  }
  let text: string;
  try {
    if (statSync(path).size > MAX_CONFIG_BYTES) throw new ConfigError(`Config file ${path} is too large`);
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Cannot read config file ${path}`);
  }
  let raw: unknown;
  if (extension === '.json') {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ConfigError(`Config file ${path} is not valid JSON`);
    }
  } else {
    raw = parseYaml(text, `Config file ${path}`);
  }
  return checked(raw, `Config file ${path}`);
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
