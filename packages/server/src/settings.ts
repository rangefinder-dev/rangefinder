import type { Deps } from '@rangefinder-dev/compose';
import {
  type AdminSuggestion,
  AUDIT_RETENTION_KEY,
  AUDIT_STREAM_KEY,
  type AuditStream,
  type BoardLimitSuggestion,
  type DriftReport,
  type EffectiveSetting,
  exportSettings,
  type IdentityDiscovery,
  isAdmin,
  type Live,
  type MainLineSuggestion,
  type PlatformStoriesSuggestion,
  type RepoSuggestion,
  retentionProblem,
  type StatusMapSuggestion,
  settingOf,
  streamProblem,
  type TeamIdSuggestion,
} from '@rangefinder-dev/compose';
import { isClaimed, type User } from '@rangefinder-dev/core';
import { currentTenantId, DEFAULT_TENANT_ID } from '@rangefinder-dev/ports';
import {
  type AuditEntry,
  DEFAULT_AUDIT_LISTED,
  MAX_AUDIT_LISTED,
  SECRET_PURPOSES,
  type SecretSummary,
  type SettingIssue,
  SettingRejectedError,
  type Store,
  StoreError,
  type StoreProblem,
  VaultError,
} from '@rangefinder-dev/store';
import { z } from 'zod';
import { developmentReposOf } from './pull-requests.js';

/**
 * The settings page's API: what may be changed from the app, who changed it, and the vault.
 *
 * Nothing here returns a secret's value, and nothing here can change a setting that is not in the
 * registry: the key in the address is looked up there and nowhere else, and the body is only ever
 * the one value, checked by that key's own schema.
 */

export interface SettingsResponse {
  /** Whether the person asking may change anything. The server checks again on every write. */
  admin: boolean;
  /** True in demo mode, which cannot have a store: the page says so in place of how to turn one on. */
  demo: boolean;
  store: {
    /** False when the config names no store: nothing can be changed from the app. */
    configured: boolean;
    /** Why the store cannot be read just now, when it cannot: the file's values are then in use. */
    problem: string | null;
  };
  settings: EffectiveSetting[];
  /**
   * What the source control in use can help with on this page: the code host's name (null when it
   * is not one that can help) and which suggestions it can make. A button for what it cannot do is
   * shown disabled, with the reason.
   */
  sourceControl: { label: string | null; repos: boolean; mainLine: boolean; admins: boolean; drift: boolean };
  /** Stored values that were left out because they no longer fit. */
  problems: StoreProblem[];
  /**
   * What the config file allows drafting on the server to reach: the app chooses among these and
   * cannot add to them. Null when the file does not set drafting on the server up.
   */
  serverDraft: {
    allowedModelHosts: string[];
    allowedGitHosts: string[];
    /** Empty means no repo can be cloned. */
    allowedRepos: string[];
  } | null;
}

export interface SecretsResponse {
  secrets: SecretSummary[];
}

export interface AuditResponse {
  /** `tenant` is the tenant the entry belongs to; left out for the default tenant, so one config file reads as before. */
  entries: Array<AuditEntry & { tenant?: string }>;
}

/** A refusal: the status, a code the page can turn into words, and for a value that does not fit, where and why. */
export type StatusMapSuggestionResponse = StatusMapSuggestion;

export type TeamIdSuggestionResponse = TeamIdSuggestion;

export interface FieldSuggestionResponse {
  owningTeam: Array<{ id: string; name: string }>;
  flagged: Array<{ id: string; name: string }>;
  sliceOwner: Array<{ id: string; name: string }>;
}

export class SettingsRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 503;
  readonly code: string;
  readonly issues: SettingIssue[] | undefined;
  constructor(status: 400 | 403 | 404 | 409 | 503, code: string, issues?: SettingIssue[]) {
    super(code);
    this.name = 'SettingsRequestError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

/** Exactly the one value. Anything else in the body is refused, so nothing can ride along with it. */
const SettingBodySchema = z.strictObject({ value: z.json() });
/** What the secret is for, from the fixed list. Left out, it is "other", which no setting takes. */
const SecretBodySchema = z.strictObject({
  value: z.string(),
  purpose: z.enum(SECRET_PURPOSES).default('other'),
});

/**
 * Names that mean something to JavaScript itself. No setting has a part called any of these, so a
 * body that holds one, at any depth, is refused outright and never reaches a schema: some parsers
 * drop such a key quietly, and a value must be kept exactly as sent or not at all.
 */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BODY_DEPTH = 8;
const MAX_SETTING_KEY_CHARS = 200;

function isPlain(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (depth >= MAX_BODY_DEPTH) return false;
  if (Array.isArray(value)) return value.every((item) => isPlain(item, depth + 1));
  return Object.entries(value).every(([key, item]) => !RESERVED_KEYS.has(key) && isPlain(item, depth + 1));
}

/** What the platform's audit terms say against a value, as the issues of a refusal. */
function auditBoundsProblems(
  live: Live,
  key: string,
  value: unknown,
): Array<{ path: string; message: string }> {
  const policy = live.auditLog();
  const terms = {
    defaultRetentionDays: policy.defaultDays,
    maxRetentionDays: policy.maxDays,
    streamAllowed: policy.streamAllowed,
    allowedHosts: policy.allowedHosts,
  };
  const problem =
    key === AUDIT_RETENTION_KEY
      ? typeof value === 'number'
        ? retentionProblem(value, terms)
        : null
      : streamProblem(value as AuditStream | null, terms);
  return problem === null ? [] : [{ path: '', message: problem }];
}

const actor = (user: User) => ({ name: user.name, email: user.email });

function mustBeAdmin(live: Live, user: User): void {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
}

/** The store, for a write: an admin of a deployment with no store is told so plainly. */
function storeFor(live: Live, user: User): Store {
  mustBeAdmin(live, user);
  if (!live.store) throw new SettingsRequestError(409, 'no_store');
  return live.store;
}

/** A failure of the store itself is the deployment's, not the caller's: said as such, and without its cause. */
function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof StoreError) throw new SettingsRequestError(503, 'store_unavailable');
    throw error;
  }
}

export function readSettings(live: Live, user: User): SettingsResponse {
  const { settings, problems } = live.settings();
  return {
    admin: isAdmin(live.file, user),
    demo: live.file.demo === true,
    store: { configured: live.store !== null, problem: live.storeProblem() },
    settings,
    sourceControl: live.sourceHelp(),
    problems,
    serverDraft: live.file.plan.serverDraft
      ? {
          allowedModelHosts: [...live.file.plan.serverDraft.allowedModelHosts],
          allowedGitHosts: [...live.file.plan.serverDraft.allowedGitHosts],
          allowedRepos: [...live.file.plan.serverDraft.allowedRepos],
        }
      : null,
  };
}

/**
 * The settings in use as YAML for the config file: the same text "rangefinder settings export"
 * prints, with a warning as a comment for each stored value that was left out.
 */
export function exportSettingsText(live: Live): string {
  const { out, err } = exportSettings(live.settings());
  return `${[...err.map((line) => `# ${line}`), ...out].join('\n')}\n`;
}

/**
 * What Jira's workflow suggests for `tracker.statusMap`. Admin only, like the setting. It reads and
 * changes nothing: the suggestion is saved only when an admin saves it as the setting.
 */
export async function suggestStatusMapFor(live: Live, user: User): Promise<StatusMapSuggestionResponse> {
  mustBeAdmin(live, user);
  const got = await live.suggestStatusMap();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** The site's fields that could be each of the field settings. Admin only; reads and changes nothing. */
export async function suggestFieldsFor(live: Live, user: User): Promise<FieldSuggestionResponse> {
  mustBeAdmin(live, user);
  const got = await live.suggestFields();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return {
    owningTeam: [...got.owningTeam],
    flagged: [...got.flagged],
    sliceOwner: [...got.sliceOwner],
  };
}

/** The teams on recent tickets and the ids Jira gave them. Admin only; reads and changes nothing. */
export async function suggestTeamIdsFor(live: Live, user: User): Promise<TeamIdSuggestionResponse> {
  mustBeAdmin(live, user);
  const got = await live.suggestTeamIds();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** The repos the credential can see, of the owners or groups the file lists. Admin only; reads and changes nothing. */
export async function suggestReposFor(live: Live, user: User): Promise<RepoSuggestion> {
  mustBeAdmin(live, user);
  const got = await live.suggestRepos();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** Slices in delivery with no repo from a task label or the tracker's development information. */
export interface UnlinkedSlices {
  checked: number;
  unlinked: Array<{ key: string; title: string }>;
  /** Plain-words notes: what was cut, and that the development information was not available. */
  notes: string[];
}

const UNLINKED_AT_MOST = 30;

/** Admin only. Asks of at most 30 slices, newest first, so a big board is read in part and says so. */
export async function unlinkedSlicesFor(live: Live, deps: Deps, user: User): Promise<UnlinkedSlices> {
  mustBeAdmin(live, user);
  const { slices } = await deps.tracker.listSlices({});
  const open = slices.filter((slice) => isClaimed(slice.stage));
  const notes: string[] = [];
  if (open.length > UNLINKED_AT_MOST) {
    notes.push(`${open.length} slices are in delivery; only the first ${UNLINKED_AT_MOST} were checked.`);
  }
  if (!deps.tracker.developmentRepos) {
    notes.push('This tracker has no development information, so only the repos on tasks were looked at.');
  }
  const unlinked: UnlinkedSlices['unlinked'] = [];
  const chosen = open.slice(0, UNLINKED_AT_MOST);
  for (const slice of chosen) {
    const { tasks } = await deps.tracker.listTasks(slice.key);
    const named = tasks.some((task) => task.repo !== null);
    if (named) continue;
    const developed = await developmentReposOf(deps, [slice.key, ...tasks.map((task) => task.key)]);
    if (developed.length === 0) unlinked.push({ key: slice.key, title: slice.title.slice(0, 200) });
  }
  return { checked: chosen.length, unlinked, notes };
}

/** The default branch of each repo. Admin only; reads and changes nothing. */
export async function suggestMainLineFor(live: Live, user: User): Promise<MainLineSuggestion> {
  mustBeAdmin(live, user);
  const got = await live.suggestMainLine();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** Which title prefixes repeat across stories. Admin only; reads and changes nothing. */
export async function suggestPlatformStoriesFor(live: Live, user: User): Promise<PlatformStoriesSuggestion> {
  mustBeAdmin(live, user);
  const got = await live.suggestPlatformStories();
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** What a Jira board's column maximums suggest for the limits. Admin only; reads and changes nothing. */
export async function suggestBoardLimitsFor(
  live: Live,
  user: User,
  board: string | undefined,
): Promise<BoardLimitSuggestion> {
  mustBeAdmin(live, user);
  let id: number | undefined;
  if (board !== undefined && board !== '') {
    id = /^\d{1,9}$/.test(board) ? Number(board) : Number.NaN;
    if (!Number.isInteger(id) || id < 1) throw new SettingsRequestError(400, 'invalid_board');
  }
  const got = await live.suggestBoardLimits(id);
  if (got === null) throw new SettingsRequestError(409, 'setting_not_applicable');
  return got;
}

/** The configured values set against what Jira and the code host hold now. Admin only; reads and changes nothing. */
export async function checkDriftFor(live: Live, user: User): Promise<DriftReport> {
  mustBeAdmin(live, user);
  return live.checkDrift();
}

/** How this tenant's own telemetry exporter stands. Admin only; reads and changes nothing. */
export async function telemetryStatusFor(
  live: Live,
  user: User,
  sync: { status(): Promise<unknown> } | undefined,
): Promise<unknown> {
  mustBeAdmin(live, user);
  return sync ? sync.status() : null;
}

/** What a provider says to put in the file for sign-in by a proxy. Admin only; reads and changes nothing. */
export async function suggestIdentityFor(
  live: Live,
  user: User,
  team: string | undefined,
  issuer: string | undefined,
): Promise<IdentityDiscovery> {
  mustBeAdmin(live, user);
  return live.suggestIdentity({
    ...(team ? { team: team.slice(0, 300) } : {}),
    ...(issuer ? { issuer: issuer.slice(0, 500) } : {}),
  });
}

/** Who Jira and the code host say run the place. Admin only; reads and changes nothing, and never adds an admin. */
export async function suggestAdminsRoute(live: Live, user: User): Promise<AdminSuggestion> {
  mustBeAdmin(live, user);
  return live.suggestAdmins();
}

export function putSetting(live: Live, user: User, key: string, body: unknown): SettingsResponse {
  const store = storeFor(live, user);
  const setting = settingOf(key);
  if (!setting) throw new SettingsRequestError(404, 'unknown_setting');
  const sent = isPlain(body) ? SettingBodySchema.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  // Whether defects are read, or which tracker is in use, is the file's to say: the app cannot
  // switch a setting on by giving it a value.
  if ('whyNot' in setting.read(live.file)) throw new SettingsRequestError(409, 'setting_not_applicable');
  // What the file bounds (which hosts, which repos) is asked here, before anything is kept: a
  // value the schema passes may still point somewhere the file does not allow.
  if (setting.check) {
    const fits = setting.schema.safeParse(sent.data.value);
    const against = fits.success ? setting.check(live.file, fits.data) : [];
    if (against.length > 0) throw new SettingsRequestError(400, 'invalid_setting', against);
  }
  // What the platform bounds for the audit log (the longest retention, whether a destination is
  // allowed, at which hosts) is asked here: the file cannot say it, the platform's terms do.
  if (key === AUDIT_RETENTION_KEY || key === AUDIT_STREAM_KEY) {
    const fits = setting.schema.safeParse(sent.data.value);
    const against = fits.success ? auditBoundsProblems(live, key, fits.data) : [];
    if (against.length > 0) throw new SettingsRequestError(400, 'invalid_setting', against);
  }
  // A secret a setting names must be in the vault, and kept for exactly the purpose the setting
  // takes: the tracker's token cannot be named as a model's key. Asked again each time it is used.
  if (setting.secrets) {
    const fits = setting.schema.safeParse(sent.data.value);
    const named = fits.success ? setting.secrets(fits.data) : [];
    const held = named.length === 0 ? [] : guarded(() => store.vault.list());
    const wrong = named.flatMap((one) => {
      const found = held.find((secret) => secret.name === one.name);
      if (found?.purpose === one.purpose) return [];
      return [
        {
          path: one.path,
          message: found
            ? `names a secret that is kept for another purpose. Only a secret set with the purpose "${one.purpose}" can be used here: set it again with that purpose`
            : `names a secret that is not in the vault. Add it under Secrets first, with the purpose "${one.purpose}"`,
        },
      ];
    });
    if (wrong.length > 0) throw new SettingsRequestError(400, 'invalid_setting', wrong);
  }
  // A value may be written another way that means the same (a stage by its newer name): it is
  // read here, what is wrong with it is said as it was written, and what it reads as is kept.
  let value: unknown = sent.data.value;
  if (setting.stored) {
    const read = setting.stored.safeParse(value);
    if (!read.success) {
      throw new SettingsRequestError(
        400,
        'invalid_setting',
        read.error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.map(String).join('.').slice(0, 200),
          message: issue.message.slice(0, 300),
        })),
      );
    }
    value = read.data;
  }
  guarded(() => {
    try {
      store.settings.set(setting.key, value, actor(user));
    } catch (error) {
      if (error instanceof SettingRejectedError) {
        if (error.code === 'unknown_setting') throw new SettingsRequestError(404, 'unknown_setting');
        throw new SettingsRequestError(400, 'invalid_setting', error.issues);
      }
      throw error;
    }
  });
  return readSettings(live, user);
}

export function deleteSetting(live: Live, user: User, key: string): SettingsResponse {
  const store = storeFor(live, user);
  // A setting returns to the file's value. A name that is no longer a setting but still has a row
  // in the store (left by an older version) can be cleared too, and is recorded like any change;
  // a name that is neither is not there at all.
  if (typeof key !== 'string' || key.length > MAX_SETTING_KEY_CHARS) {
    throw new SettingsRequestError(404, 'unknown_setting');
  }
  guarded(() => {
    try {
      const known = settingOf(key);
      const removed = store.settings.remove(known?.key ?? key, actor(user));
      if (!known && !removed) throw new SettingsRequestError(404, 'unknown_setting');
    } catch (error) {
      if (error instanceof SettingRejectedError) throw new SettingsRequestError(404, 'unknown_setting');
      throw error;
    }
  });
  return readSettings(live, user);
}

export function listSecrets(live: Live, user: User): SecretsResponse {
  mustBeAdmin(live, user);
  return { secrets: live.store ? guarded(() => live.store?.vault.list() ?? []) : [] };
}

export function putSecret(live: Live, user: User, name: string, body: unknown): SecretsResponse {
  const store = storeFor(live, user);
  const sent = isPlain(body) ? SecretBodySchema.safeParse(body) : null;
  // Why the body was refused is not said: the words of a parse failure can repeat what was sent.
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  guarded(() => {
    try {
      store.vault.set(name, sent.data.value, actor(user), sent.data.purpose);
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      if (error.code === 'bad_name') throw new SettingsRequestError(400, 'bad_secret_name');
      if (error.code === 'bad_value') throw new SettingsRequestError(400, 'bad_secret_value');
      if (error.code === 'bad_purpose') throw new SettingsRequestError(400, 'bad_request');
      if (error.code === 'too_many') throw new SettingsRequestError(409, 'too_many_secrets');
      throw new SettingsRequestError(503, 'store_unavailable');
    }
  });
  return listSecrets(live, user);
}

export function deleteSecret(live: Live, user: User, name: string): SecretsResponse {
  const store = storeFor(live, user);
  if (!guarded(() => store.vault.delete(name, actor(user)))) {
    throw new SettingsRequestError(404, 'secret_not_found');
  }
  return listSecrets(live, user);
}

export function listAudit(live: Live, user: User, limit: string | undefined): AuditResponse {
  mustBeAdmin(live, user);
  const asked = limit !== undefined && /^[0-9]{1,6}$/.test(limit) ? Number(limit) : DEFAULT_AUDIT_LISTED;
  const bounded = Math.min(MAX_AUDIT_LISTED, Math.max(1, asked));
  const entries = live.store ? guarded(() => live.store?.audit.list(bounded) ?? []) : [];
  const tenant = currentTenantId();
  return { entries: tenant === DEFAULT_TENANT_ID ? entries : entries.map((entry) => ({ ...entry, tenant })) };
}
