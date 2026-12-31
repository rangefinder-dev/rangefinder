import { z } from 'zod';

/**
 * What the server says about settings, secrets and their history, checked on arrival like every
 * other response. There is no field here that could hold a secret's value: the server sends none.
 * A test in the server package parses its real answers with these, so the two cannot drift apart.
 */

const ActorSchema = z.object({ name: z.string(), email: z.string() });

/** What kind of form suits a setting. "json" is the fallback: the value as text. */
/** What a secret was set for. A setting that names a secret takes one kind and no other. */
export const SecretPurposeSchema = z.enum([
  'model-key',
  'git-token',
  'telemetry-headers',
  'audit-stream',
  'other',
]);
export type SecretPurpose = z.infer<typeof SecretPurposeSchema>;

export const SettingHintSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('number'), min: z.number(), max: z.number(), nullable: z.boolean() }),
  z.object({ kind: z.literal('text-list'), maxItems: z.number(), maxLength: z.number() }),
  z.object({
    kind: z.literal('number-map'),
    keys: z.array(z.string()),
    min: z.number(),
    max: z.number(),
    nullable: z.boolean(),
  }),
  z.object({ kind: z.literal('text-map'), keys: z.array(z.string()) }),
  // The three settings of drafting on the server, each with a form of its own.
  z.object({ kind: z.literal('model') }),
  z.object({ kind: z.literal('repos') }),
  z.object({ kind: z.literal('status-map'), stages: z.array(z.string()) }),
  z.object({ kind: z.literal('team-ids') }),
  z.object({ kind: z.literal('branch-list'), maxItems: z.number(), maxLength: z.number() }),
  z.object({ kind: z.literal('repo-list'), maxItems: z.number(), maxLength: z.number() }),
  z.object({ kind: z.literal('field-id'), role: z.enum(['owningTeam', 'flagged', 'sliceOwner']) }),
  z.object({ kind: z.literal('secret-name'), purpose: SecretPurposeSchema.default('other') }),
  // The first-run checklist's put-away flag: shown on that page, not in the list of settings.
  z.object({ kind: z.literal('flag') }),
  // The measures a first diagnosis reads: rows of a name, words, a query, a unit and a mode.
  z.object({ kind: z.literal('measures'), maxItems: z.number(), maxQueryLength: z.number() }),
  // A tenant's own telemetry destination: a section of its own, not a form in the list.
  z.object({ kind: z.literal('telemetry') }),
  // Where the audit log is sent: a form on the Audit log page, not in the list.
  z.object({ kind: z.literal('audit-stream') }),
  z.object({ kind: z.literal('json') }),
]);
export type SettingHint = z.infer<typeof SettingHintSchema>;

export const SettingSchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string(),
  hint: SettingHintSchema,
  value: z.unknown(),
  fileValue: z.unknown(),
  source: z.enum(['file', 'app']),
  /** The parts of the value nobody set: the book's suggestions. Absent when there are none, and from an older server. */
  suggested: z.array(z.string().max(100)).max(50).optional(),
  by: ActorSchema.nullable(),
  at: z.string().nullable(),
  applies: z.boolean(),
  whyNot: z.string().nullable(),
});
export type Setting = z.infer<typeof SettingSchema>;

export const SettingsResponseSchema = z.object({
  admin: z.boolean(),
  demo: z.boolean(),
  store: z.object({ configured: z.boolean(), problem: z.string().nullable() }),
  settings: z.array(SettingSchema),
  /**
   * What the code host in use can help with here: its name (null when it is not one that can) and
   * which suggestions it can make. An older server says nothing, and is taken to be GitHub, as it was.
   */
  sourceControl: z
    .object({
      label: z.string().nullable(),
      repos: z.boolean(),
      mainLine: z.boolean(),
      admins: z.boolean(),
      drift: z.boolean(),
    })
    .default({ label: 'GitHub', repos: true, mainLine: true, admins: true, drift: true }),
  problems: z.array(z.object({ key: z.string(), message: z.string() })),
  /** What the config file lets drafting on the server reach. Null when it is not set up; absent from an older server. */
  serverDraft: z
    .object({
      allowedModelHosts: z.array(z.string()),
      allowedGitHosts: z.array(z.string()),
      allowedRepos: z.array(z.string()),
    })
    .nullable()
    .default(null),
});
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;

export const SecretsResponseSchema = z.object({
  secrets: z.array(
    z.object({
      name: z.string(),
      /** "other" from a server that does not say: such a secret is offered to no setting. */
      purpose: SecretPurposeSchema.default('other'),
      by: ActorSchema,
      at: z.string(),
    }),
  ),
});
export type SecretsResponse = z.infer<typeof SecretsResponseSchema>;

export const AuditResponseSchema = z.object({
  entries: z.array(
    z.object({
      id: z.number(),
      at: z.string(),
      by: ActorSchema,
      /** `connection`: a person connected or disconnected a tracker account of their own. */
      kind: z.enum(['setting', 'secret', 'connection']),
      target: z.string(),
      action: z.enum(['set', 'remove', 'replace', 'delete']),
      before: z.string().nullable(),
      after: z.string().nullable(),
      /** For a secret that was set or replaced: what it was said to be for. */
      purpose: SecretPurposeSchema.nullable().default(null),
    }),
  ),
});
export type AuditResponse = z.infer<typeof AuditResponseSchema>;

/** A refusal: a code, and for a value that does not fit, where and why. */
export const SettingsErrorSchema = z.object({
  error: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

/** What a test of the saved model said: fixed words from the server. */
export const ModelTestResponseSchema = z.object({ ok: z.boolean(), message: z.string() });
export type ModelTestResponse = z.infer<typeof ModelTestResponseSchema>;

/** What Jira's workflow suggests for the status map. */
export const StatusMapSuggestionSchema = z.object({
  statuses: z.array(
    z.object({ status: z.string(), stage: z.string().nullable(), category: z.string().nullable() }),
  ),
  map: z.record(z.string(), z.string()),
  unplaced: z.array(z.string()),
});
export type StatusMapSuggestion = z.infer<typeof StatusMapSuggestionSchema>;

/** Slices in delivery with no repo from a task or from the tracker's development information. */
export const UnlinkedSlicesSchema = z.object({
  checked: z.number(),
  unlinked: z.array(z.object({ key: z.string(), title: z.string() })),
  notes: z.array(z.string()),
});

/** Titles that repeat under several "[Prefix]"es: for a person to turn into tracker.platformStories. */
export const PlatformStoriesSuggestionSchema = z.object({
  groups: z.array(z.object({ title: z.string(), prefixes: z.array(z.string()) })),
  prefixes: z.array(z.object({ prefix: z.string(), groups: z.number() })),
  notes: z.array(z.string()),
});

/** Who Jira and GitHub say are admins: for a person to copy into the config file. */
export const AdminSuggestionSchema = z.object({
  emails: z.array(z.string()),
  hidden: z.array(z.string()),
  owners: z.array(
    z.object({
      org: z.string(),
      logins: z.array(z.string()),
      /** Names and roles beside the logins, where the code host gives them (GitLab does). */
      people: z.array(z.object({ login: z.string(), name: z.string(), role: z.string() })).optional(),
      /** What these people are, in the code host's words. Absent: "owners". */
      what: z.string().optional(),
    }),
  ),
  /** The code host's name. Absent from an older server: GitHub. */
  sourceLabel: z.string().nullable().default('GitHub'),
  notes: z.array(z.string()),
});

/** Where the configured values and what Jira and GitHub hold do not agree. */
export const DriftReportSchema = z.object({
  compared: z.array(z.string()),
  items: z.array(z.object({ area: z.string(), message: z.string() })),
  notes: z.array(z.string()),
});

/** What a provider says to put in the file for sign-in by a proxy, or why it could not be asked. */
export const IdentityDiscoverySchema = z.union([
  z.object({
    found: z.object({
      issuer: z.string(),
      jwksUrl: z.string(),
      header: z.string().nullable(),
      algorithms: z.array(z.string()),
      notes: z.array(z.string()),
    }),
  }),
  z.object({ refused: z.string() }),
]);

/** What a Jira board's column maximums suggest for the limits. */
export const BoardLimitSuggestionSchema = z.object({
  board: z.object({ id: z.number(), name: z.string() }).nullable(),
  columns: z.array(z.object({ name: z.string(), max: z.number().nullable(), stage: z.string().nullable() })),
  limits: z.record(z.string(), z.number()),
  notes: z.array(z.string()),
});

/** The default branch of each repo, and the branch names they come to. */
export const MainLineSuggestionSchema = z.object({
  repos: z.array(z.object({ repo: z.string(), branch: z.string() })),
  branches: z.array(z.string()),
});

/** The repos the credential can see, of the owners or groups the file lists. */
export const RepoSuggestionSchema = z.object({ repos: z.array(z.string()), cut: z.boolean() });

/** The teams on recent tickets, with the ids Jira gave them. */
export const TeamIdSuggestionSchema = z.object({
  teams: z.array(z.object({ name: z.string(), id: z.string().nullable() })),
  map: z.record(z.string(), z.string()),
});

/** The site's fields that could be each field setting. */
export const FieldSuggestionSchema = z.object({
  owningTeam: z.array(z.object({ id: z.string(), name: z.string() })),
  flagged: z.array(z.object({ id: z.string(), name: z.string() })),
  sliceOwner: z.array(z.object({ id: z.string(), name: z.string() })),
});

/** What a test of the repos listed by hand said of each. */
export const ReposTestResponseSchema = z.object({
  repos: z.array(z.object({ name: z.string(), ok: z.boolean(), message: z.string() })),
});
export type ReposTestResponse = z.infer<typeof ReposTestResponseSchema>;

/** The words for how a tenant's own telemetry exporter stands (the server's fixed words). */
export const TELEMETRY_STATES = [
  'sending',
  'off',
  'not-allowed',
  'host-not-allowed',
  'suspended',
  'no-secret',
  'bad-headers',
] as const;

/** How this tenant's own telemetry exporter stands: a state word, a host and counters. Never a path, a header or a secret. */
export const TelemetryStatusSchema = z.object({
  allowedByPlatform: z.boolean(),
  allowedHosts: z.array(z.string()),
  state: z.enum(TELEMETRY_STATES),
  headersSecret: z.object({ name: z.string(), set: z.boolean() }),
  record: z
    .object({
      host: z.string(),
      enabled: z.boolean(),
      sampling: z.number(),
      signals: z.object({ metrics: z.boolean(), traces: z.boolean(), logs: z.boolean() }),
      setBy: z.string(),
      setAt: z.string(),
      suspended: z.boolean(),
      suspendedBy: z.string().nullable(),
      sent: z.number(),
      dropped: z.number(),
      failed: z.number(),
      attributesDropped: z.number(),
      lastStatus: z.string(),
      lastAt: z.string().nullable(),
    })
    .nullable(),
});
export type TelemetryStatus = z.infer<typeof TelemetryStatusSchema>;
