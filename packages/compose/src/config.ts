import { readFileSync } from 'node:fs';
import { CommandAgentConfigSchema } from '@rangefinder-dev/adapter-agent-command';
import { GitHubConfigSchema } from '@rangefinder-dev/adapter-github';
import { TrustedProxyIdentityConfigSchema } from '@rangefinder-dev/adapter-identity-proxy';
import { JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { WebhookNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-webhook';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { ModulesSchema, UserSchema } from '@rangefinder-dev/core';
import { z } from 'zod';

/** Start-up configuration. Unknown keys are rejected so a typo never becomes a silent default. */
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];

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

export const RangefinderConfigSchema = z
  .strictObject({
    server: z
      .strictObject({
        host: z.string().min(1).default('127.0.0.1'),
        port: z.number().int().min(1).max(65535).default(4400),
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
    /** Where the morning summary is posted. "none" means it is only shown, never sent. */
    notifier: z
      .discriminatedUnion('kind', [z.strictObject({ kind: z.literal('none') }), WebhookNotifierConfigSchema])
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
    /** The headless agent used for the model half of the checks. "none" means rules only. */
    agent: z
      .discriminatedUnion('kind', [z.strictObject({ kind: z.literal('none') }), CommandAgentConfigSchema])
      .default({ kind: 'none' }),
    /** When set, only this team's slices are shown. */
    owningTeam: z.string().min(1).nullable(),
    /** Demo mode: sample data, and local identity allowed on any host. Never set this for real use. */
    demo: z.boolean().default(false),
  })
  .superRefine((config, ctx) => {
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
    if (config.owningTeam && config.tracker.kind === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['owningTeam'],
        message: 'owningTeam needs a tracker to ask about teams: set it to null, or configure a tracker',
      });
    }
    if (config.owningTeam && config.tracker.kind === 'jira' && !config.tracker.owningTeamField) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracker', 'owningTeamField'],
        message: 'is needed when owningTeam is set: it says which Jira field holds the team',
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

export function loadConfig(path: string): RangefinderConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`Cannot read config file ${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`Config file ${path} is not valid JSON`);
  }
  const parsed = RangefinderConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(describeIssue).join('; ');
    throw new ConfigError(`Config file ${path} is invalid: ${problems}`);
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
