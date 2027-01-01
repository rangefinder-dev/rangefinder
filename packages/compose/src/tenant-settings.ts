import { createHash } from 'node:crypto';
import { DiscoveryRefused, discoverIssuer } from '@rangefinder-dev/adapter-identity-proxy';
import type { JiraTrackerConfig } from '@rangefinder-dev/adapter-jira';
import { STAGES, stageWritten } from '@rangefinder-dev/core';
import type { ConfigVersionSummary, PlatformStore, TenantRecord } from '@rangefinder-dev/store';
import { type BackendCatalog, backendCatalog, checkBackendChange } from './backends.js';
import { asciiLower, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { identityClashMessage } from './identity-clash.js';
import type { PlatformAuditLog } from './platform-audit.js';
import { describePassable, refuseEnv } from './platform-config.js';
import { notForSharedHosting } from './tenant.js';
import type { PlatformTenantRegistry } from './tenant-registry.js';

/**
 * What a tenant's own admins may change about their tenant from the app, in place of editing a
 * config file they cannot reach. It is a narrow door into the platform's one writer: it can replace
 * the editable sections of one tenant's config and nothing else. The tenant's id, name, host names,
 * status, limits, store and key are not reachable from here, and an admin of one tenant is handed
 * only the editor bound to their own.
 *
 * A config holds the NAMES of secrets, never a secret. A secret's value is set in the tenant's own
 * vault (write-only) and is never read, returned, logged or audited by anything in this file.
 */

/** The one status the stand-in map of a Jira lookup holds. Never read: the lookup asks Jira for the real ones. */
const PROBE_STATUS = 'rangefinder-lookup';

/** The one repository the stand-in config of a GitHub lookup holds. Never read: the lookup asks GitHub for the real ones. */
const PROBE_REPO = 'rangefinder-lookup/rangefinder-lookup';

/** The sections of a config a tenant's admins may replace. Everything else is the platform's. */
export const EDITABLE_SECTIONS = [
  'modules',
  'tracker',
  'sourceControl',
  'documents',
  'deployments',
  'notifier',
  'observability',
  'flagService',
  'agent',
  'admins',
  'identity',
  'members',
] as const;
export type EditableSection = (typeof EDITABLE_SECTIONS)[number];
const isEditable = (name: string): name is EditableSection =>
  (EDITABLE_SECTIONS as readonly string[]).includes(name);

/** The start of the platform variable names a tenant may read: `ACME_` for `acme`, `ACME_CORP_` for `acme-corp`. */
const prefixOf = (id: string): string => `${id.toUpperCase().replace(/-/g, '_')}_`;

/** Largest change accepted, as JSON text. A config is a few kilobytes. */
const MAX_CHANGE_BYTES = 64_000;
/** How long a sign-in that was tried and worked may be saved (milliseconds). */
const VALIDATED_FOR_MS = 15 * 60_000;
const MAX_VALIDATED = 500;

export type TenantSettingsErrorCode =
  | 'invalid'
  | 'invalid_config'
  | 'not_found'
  | 'listed_in_file'
  | 'deleted'
  | 'stale'
  | 'identity_clash'
  | 'sign_in_not_validated'
  | 'no_such_version'
  | 'audit_failed';

/** A refusal in plain words that is safe to show: it names no secret and no value. */
export class TenantSettingsError extends Error {
  readonly code: TenantSettingsErrorCode;
  readonly problems: readonly TenantSettingsProblem[];
  constructor(
    code: TenantSettingsErrorCode,
    message: string,
    problems: readonly TenantSettingsProblem[] = [],
  ) {
    super(message);
    this.name = 'TenantSettingsError';
    this.code = code;
    this.problems = problems;
  }
}

export interface TenantSettingsProblem {
  path: string;
  message: string;
  /** Set when the problem is a clash with another tenant, which is a 409 and not a mistake in the settings. */
  code?: 'identity_clash';
}

export interface TenantSettingsActor {
  name: string;
  email: string;
}

/** Where a secret a config names will be read from. Never its value. */
export interface SecretUse {
  name: string;
  /** The setting that names it, such as `tracker.tokenEnv`. */
  path: string;
  /** "secret": set in the tenant's own vault. "platform": passed from the platform. "missing": neither yet. */
  source: 'secret' | 'platform' | 'missing';
}

export interface TenantSettingsView {
  /** The record's version. A save must give it back, so that two admins do not overwrite each other. */
  version: number;
  /** The editable sections, as the tenant's config has them now. No secret is in them: only names. */
  sections: Record<string, unknown>;
  /** The tenant's host names, shown so that a sign-in callback address can be checked against them. Not editable here. */
  hosts: string[];
  /** The configs earlier saves replaced, newest first. Each can be taken back. */
  history: ConfigVersionSummary[];
  /** Which platform variables a config may name; the rest are secrets of the tenant's own. */
  passable: { names: string[]; prefixes: string[] };
  /** Whether the platform's own sign-in can be chosen (the server offers sign-up). */
  platformSignIn: boolean;
  secrets: SecretUse[];
  /** The stages a Jira status may be mapped to, as a config file writes them. */
  statusStages: string[];
  /**
   * The backends that can be chosen for each category, and those that are planned and cannot yet,
   * with the settings each needs described in plain words. The same for every tenant.
   */
  backends: BackendCatalog;
}

export interface TenantSettingsCheck {
  ok: boolean;
  /** Why it cannot be saved. Each says where, and never repeats a value. */
  problems: TenantSettingsProblem[];
  /** Worth knowing, and not a reason to refuse. */
  warnings: string[];
  /** The sections that differ from what is saved. */
  changed: string[];
  secrets: SecretUse[];
  /** "checked": the provider answered and this sign-in may be saved. "unchanged": no change to sign-in. */
  signIn: 'unchanged' | 'checked' | 'failed';
}

export interface TenantSettingsServiceOptions {
  store: PlatformStore;
  registry: PlatformTenantRegistry;
  audit: PlatformAuditLog;
  /** The names (or prefixes ending in "_") a tenant's config may name as platform variables: `platform.passableEnv`. */
  passableEnv?: readonly string[];
  /** The variables the platform itself reads: never nameable by a tenant. */
  ownEnv?: readonly string[];
  /** Refuses (throws) a host the platform's deny list would not let a tenant reach. Left out: no host is refused. */
  checkHost?: (host: string) => Promise<void>;
  /** The fetch for the sign-in provider check: the tenant's guarded one. Left out: the global fetch with the same strict rules. */
  fetchFor?: (tenantId: string) => typeof fetch | undefined;
  /** Whether a platform variable is set (its name only; never read out). Left out: assumed set. */
  envSet?: (name: string) => boolean;
  /** Whether this server offers the platform's own sign-in (`identity.kind: platform`, from sign-up). */
  platformSignIn?: boolean;
  /** The longest sessions and idle time the platform allows (`limits.maxSessionHours`, `limits.maxSessionIdleMinutes`). Left out: none. */
  sessionMaximums?: () => { hours: number; idleMinutes: number } | undefined;
  /** Every address a host resolves to, for the sign-in provider check. For tests; default is the system resolver. */
  resolve?: (host: string) => Promise<string[]>;
  now?: () => number;
}

interface Evaluation {
  check: TenantSettingsCheck;
  next: RangefinderConfig | null;
  passEnv: string[];
  identityHash: string | null;
}

const problemsOf = (error: {
  issues: ReadonlyArray<{ path: PropertyKey[]; code: string; message: string; keys?: string[] }>;
}): TenantSettingsProblem[] =>
  error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    message:
      issue.code === 'unrecognized_keys'
        ? `unknown setting: ${(issue.keys ?? []).join(', ')}`
        : issue.path.map(String).join('.') === 'tracker.statusMap' && /at least one/.test(issue.message)
          ? 'Choose a stage for at least one Jira status. Use "Read statuses from Jira" to fill the list in, then check again.'
          : issue.message,
  }));

/** Every `...Env` name in the sections, with where it is. */
/** The names a tenant's config uses for its own store key and sign-in secrets: never for a connection. */
function reservedNames(config: RangefinderConfig): string[] {
  const names: string[] = [];
  if (config.store) names.push(config.store.keyEnv);
  const identity = config.identity as { kind?: string; sessionSecretEnv?: string; clientSecretEnv?: string };
  if (identity.kind === 'oidc') {
    if (identity.sessionSecretEnv) names.push(identity.sessionSecretEnv);
    if (identity.clientSecretEnv) names.push(identity.clientSecretEnv);
  }
  return names;
}

function envUses(value: unknown, path: string[] = [], found: Array<{ name: string; path: string }> = []) {
  if (found.length > 200 || path.length > 12 || value === null || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    value.forEach((one, index) => {
      envUses(one, [...path, String(index)], found);
    });
    return found;
  }
  for (const [key, one] of Object.entries(value)) {
    if (key.endsWith('Env') && typeof one === 'string')
      found.push({ name: one, path: [...path, key].join('.') });
    else envUses(one, [...path, key], found);
  }
  return found;
}

/** The host names of every http(s) address written in a value. */
function hostsIn(value: unknown, depth = 0, found = new Set<string>()): Set<string> {
  if (depth > 12 || found.size > 100) return found;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) {
      try {
        found.add(new URL(value).hostname.toLowerCase());
      } catch {
        // Not an address; the schema says so.
      }
    }
  } else if (Array.isArray(value)) {
    for (const one of value) hostsIn(one, depth + 1, found);
  } else if (value !== null && typeof value === 'object') {
    for (const one of Object.values(value)) hostsIn(one, depth + 1, found);
  }
  return found;
}

const canonical = (value: unknown): string => JSON.stringify(value) ?? 'null';

function sectionsOf(config: RangefinderConfig): Record<string, unknown> {
  const all = config as unknown as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const name of EDITABLE_SECTIONS) {
    if (all[name] !== undefined) picked[name] = JSON.parse(canonical(all[name]));
  }
  return picked;
}

/**
 * The one place tenant-initiated config edits are made. Made once by the platform (with the
 * platform's writer, `PlatformAdmin`) and handed out per tenant with `forTenant`.
 */
export class TenantSettingsService {
  readonly #options: TenantSettingsServiceOptions;
  readonly #now: () => number;
  /** Sign-ins that were tried and answered, until when. Kept in memory: a restart asks to try again. */
  readonly #validated = new Map<string, number>();

  constructor(options: TenantSettingsServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The editor for one tenant. It cannot reach any other. */
  forTenant(id: string): TenantSettingsEditor {
    return new TenantSettingsEditor(this, id);
  }

  // ---- used by the editor only ----

  /** @internal */
  record(id: string): TenantRecord {
    const record = this.#options.store.get(id);
    if (record) {
      if (record.deletedAt !== null) {
        throw new TenantSettingsError('deleted', 'This tenant is deleted and cannot be changed.');
      }
      return record;
    }
    if (this.#options.registry.summaries().some((one) => one.id === id)) {
      throw new TenantSettingsError(
        'listed_in_file',
        'This tenant is set up in the platform file, so its settings are changed there.',
      );
    }
    throw new TenantSettingsError('not_found', 'This tenant is not kept in the platform store.');
  }

  /**
   * Whether this tenant may read a platform variable by this name: one it was passed already, or a
   * new one that the platform lists as passable AND that starts with the tenant's own prefix
   * (`ACME_` for the tenant `acme`), so a shared prefix cannot reach another tenant's variable.
   */
  #mayPass(name: string, record: TenantRecord): boolean {
    if (record.passEnv.includes(name)) return true;
    const own = (this.#options.ownEnv ?? []).map(asciiLower);
    if (own.includes(asciiLower(name))) return false;
    if (refuseEnv([name], { passable: this.#options.passableEnv ?? [], own: [] }) !== null) return false;
    const mine = prefixOf(record.id);
    if (!name.startsWith(mine)) return false;
    // The prefix of "acme" is also the start of the prefix of "acme-corp": a name that is the longer
    // tenant's belongs to that tenant, not to this one.
    return !this.#belongsToAnother(name, record);
  }

  /** Whether a name starts with the prefix of another tenant whose prefix is longer than this one's. */
  #belongsToAnother(name: string, record: TenantRecord): boolean {
    const mine = prefixOf(record.id);
    return this.#options.registry
      .summaries()
      .some(
        (other) =>
          other.id !== record.id &&
          prefixOf(other.id).length > mine.length &&
          name.startsWith(prefixOf(other.id)),
      );
  }

  /**
   * What this tenant is told of `platform.passableEnv`: only what it could use, never another
   * tenant's names or prefixes (they would give its neighbours away).
   */
  #passableFor(record: TenantRecord): { names: string[]; prefixes: string[] } {
    const all = describePassable(this.#options.passableEnv ?? []);
    const mine = prefixOf(record.id);
    return {
      names: all.names.filter(
        (name) =>
          record.passEnv.includes(name) || (name.startsWith(mine) && !this.#belongsToAnother(name, record)),
      ),
      prefixes: all.prefixes.filter(
        (entry) =>
          mine.startsWith(entry) || (entry.startsWith(mine) && !this.#belongsToAnother(entry, record)),
      ),
    };
  }

  #config(record: TenantRecord): RangefinderConfig {
    try {
      return RangefinderConfigSchema.parse(JSON.parse(record.config));
    } catch {
      throw new TenantSettingsError('invalid', 'The saved settings of this tenant cannot be read.');
    }
  }

  /** @internal */
  view(id: string, secretNames: readonly string[]): TenantSettingsView {
    const record = this.record(id);
    const config = this.#config(record);
    const sections = sectionsOf(config);
    return {
      version: record.version,
      sections,
      hosts: record.hosts,
      history: this.#options.store.configVersions(id),
      passable: this.#passableFor(record),
      platformSignIn: this.#options.platformSignIn === true,
      secrets: this.#uses(sections, secretNames, record, config).uses,
      statusStages: STAGES.map(stageWritten),
      backends: backendCatalog(),
    };
  }

  #uses(
    sections: Record<string, unknown>,
    secretNames: readonly string[],
    record: TenantRecord,
    config: RangefinderConfig,
  ): { uses: SecretUse[]; problems: TenantSettingsProblem[] } {
    const own = (this.#options.ownEnv ?? []).map(asciiLower);
    const reserved = reservedNames(config);
    const uses: SecretUse[] = [];
    const problems: TenantSettingsProblem[] = [];
    for (const one of envUses(sections)) {
      if (own.includes(asciiLower(one.name))) {
        problems.push({
          path: one.path,
          message: `The name ${one.name} belongs to the platform itself and cannot be used here: choose another name.`,
        });
        uses.push({ name: one.name, path: one.path, source: 'missing' });
      } else if (reserved.includes(one.name) && !one.path.startsWith('identity.')) {
        problems.push({
          path: one.path,
          message: `The name ${one.name} is this tenant's own store key or sign-in secret and cannot be used for a connection: choose another name.`,
        });
        uses.push({ name: one.name, path: one.path, source: 'missing' });
      } else if (secretNames.includes(one.name)) {
        uses.push({ ...one, source: 'secret' });
      } else if (this.#mayPass(one.name, record) && (this.#options.envSet?.(one.name) ?? true)) {
        uses.push({ ...one, source: 'platform' });
      } else {
        uses.push({ ...one, source: 'missing' });
      }
    }
    return { uses, problems };
  }

  /** @internal Everything that is checked before a save, and by a dry run. Throws nothing a person caused. */
  async evaluate(
    id: string,
    input: unknown,
    actor: TenantSettingsActor,
    secretNames: readonly string[],
    options: { signInMustBeChecked: boolean; tryProvider: boolean },
  ): Promise<Evaluation> {
    const record = this.record(id);
    const current = this.#config(record);
    const problems: TenantSettingsProblem[] = [];
    const warnings: string[] = [];
    const fail = (error: TenantSettingsProblem[]): Evaluation => ({
      check: { ok: false, problems: error, warnings, changed: [], secrets: [], signIn: 'unchanged' },
      next: null,
      passEnv: [],
      identityHash: null,
    });

    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return fail([{ path: '(root)', message: 'Send the sections to change as an object.' }]);
    }
    const sent = input as Record<string, unknown>;
    if (canonical(sent).length > MAX_CHANGE_BYTES) {
      return fail([{ path: '(root)', message: 'That is much larger than any settings: it was not read.' }]);
    }
    const keys = Object.keys(sent);
    if (keys.length === 0) return fail([{ path: '(root)', message: 'Says nothing to change.' }]);
    const unknown = keys.filter((key) => !isEditable(key));
    if (unknown.length > 0) {
      return fail(
        unknown.slice(0, 10).map((key) => ({
          path: key,
          message: 'is not a setting you can change here (it is kept by the platform).',
        })),
      );
    }

    const saved = JSON.parse(record.config) as Record<string, unknown>;
    // Which backend each part names: a kind that does not exist or is only planned is refused here, in
    // plain words, and a change of kind leaves the old kind's settings behind (and says which).
    const backend = checkBackendChange(sent, saved);
    if (backend.problems.length > 0) return fail(backend.problems);
    warnings.push(...backend.warnings);
    const merged: Record<string, unknown> = { ...saved };
    for (const key of keys) {
      if (backend.sent[key] === null) delete merged[key];
      else merged[key] = backend.sent[key];
    }
    const parsed = RangefinderConfigSchema.safeParse(merged);
    if (!parsed.success) return fail(problemsOf(parsed.error));
    const next = parsed.data;

    const shared = notForSharedHosting(next);
    if (shared) problems.push({ path: '(root)', message: `Not for a shared server: ${shared}` });
    if (next.admins.length === 0) {
      problems.push({
        path: 'admins',
        message: 'Needs at least one admin. With none, nobody could change these settings again.',
      });
    } else if (!next.admins.includes(asciiLower(actor.email))) {
      warnings.push(
        'You are not in the admins list you are saving, so you will not be able to change these settings again.',
      );
    }

    const before = sectionsOf(current);
    const after = sectionsOf(next);
    const changed = EDITABLE_SECTIONS.filter((name) => canonical(before[name]) !== canonical(after[name]));

    // The names of secrets a config uses, and where each will come from.
    const { uses, problems: nameProblems } = this.#uses(after, secretNames, record, next);
    problems.push(...nameProblems);
    // A name that is neither a secret of the tenant nor passed from the platform stops the tenant
    // from being built at all (its connection cannot be made), and then nobody could open this page
    // to fix it. So a change that names one is refused, and the secret is set first.
    for (const use of uses) {
      if (use.source !== 'missing' || nameProblems.some((one) => one.path === use.path)) continue;
      const section = use.path.split('.')[0] ?? '';
      const message = `${use.path} names ${use.name}, which is not set. Add it under Secrets first (capital letters, digits and underscores), then save this.`;
      if (changed.includes(section as EditableSection)) problems.push({ path: use.path, message });
      else warnings.push(message);
    }

    // Addresses the tenant typed: refused here if the platform would refuse to reach them later.
    const check = this.#options.checkHost;
    if (check) {
      const touched = changed.length === 0 ? [] : [...hostsIn(changed.map((name) => after[name]))];
      for (const host of touched.slice(0, 20)) {
        try {
          await check(host);
        } catch {
          problems.push({
            path: '(address)',
            message: `The address ${host.slice(0, 100)} is not one this server may reach (it is not a public name, or it could not be found).`,
          });
        }
      }
    }

    // Sign-in: the one change that can lock everyone out, so it is tried before it can be saved.
    let signIn: TenantSettingsCheck['signIn'] = 'unchanged';
    let identityHash: string | null = null;
    if (changed.includes('identity')) {
      identityHash = createHash('sha256')
        .update(`${id}\n${canonical(after.identity)}`)
        .digest('hex');
      const identity = next.identity;
      // The platform's own bounds on how long a sign-in lasts: a value past them would only be cut at the next request.
      const maximums = this.#options.sessionMaximums?.();
      if (maximums && (identity.kind === 'oidc' || identity.kind === 'platform')) {
        if (identity.sessionHours > maximums.hours) {
          problems.push({
            path: 'identity.sessionHours',
            message: `This platform does not allow a sign-in to last more than ${maximums.hours} hours.`,
          });
        }
        if (
          maximums.idleMinutes > 0 &&
          (identity.idleMinutes === 0 || identity.idleMinutes > maximums.idleMinutes)
        ) {
          problems.push({
            path: 'identity.idleMinutes',
            message: `This platform requires a sign-in to end after at most ${maximums.idleMinutes} idle minutes (0, no limit, is not allowed).`,
          });
        }
      }
      if (identity.kind === 'oidc') {
        if (identity.redirectUri !== undefined) {
          let host = '';
          try {
            host = new URL(identity.redirectUri).hostname.toLowerCase();
          } catch {
            // The schema has said so.
          }
          if (!record.hosts.includes(host) && host !== '') {
            problems.push({
              path: 'identity.redirectUri',
              message: `The callback address must be on one of this tenant's own host names (${record.hosts.join(', ')}), or nobody could sign in.`,
            });
          }
        }
        const other = this.#options.registry.identityClash(id, identity);
        if (other !== null) {
          problems.push({
            path: 'identity.clientId',
            message: identityClashMessage(id, other),
            code: 'identity_clash',
          });
        }
        if (options.tryProvider && problems.length === 0) {
          try {
            const fetchWith = this.#options.fetchFor?.(id);
            await discoverIssuer(identity.issuer, {
              ...(fetchWith ? { fetch: fetchWith } : {}),
              ...(this.#options.resolve ? { resolve: this.#options.resolve } : {}),
            });
            signIn = 'checked';
          } catch (error) {
            signIn = 'failed';
            problems.push({
              path: 'identity.issuer',
              message:
                error instanceof DiscoveryRefused
                  ? `The sign-in provider was not accepted: ${error.message}`
                  : 'The sign-in provider could not be reached.',
            });
          }
        }
      } else if (identity.kind === 'platform') {
        // The platform's own sign-in (from sign-up): nothing to ask a provider, but the server must offer it
        // and the people let in are the admins and the members lists, which the schema has already read.
        if (this.#options.platformSignIn === false) {
          problems.push({
            path: 'identity.kind',
            message: 'This server does not offer sign-in through the platform, so it cannot be chosen.',
          });
        } else if (options.tryProvider && problems.length === 0) {
          signIn = 'checked';
        }
        const members = next.members;
        warnings.push(
          members && (members.emails.length > 0 || members.domains.length > 0)
            ? 'After this, only the admins and the people listed under Members can sign in, through the platform sign-in.'
            : 'After this, only the admins can sign in, through the platform sign-in. Add members if others need to.',
        );
      } else {
        // A proxy or load balancer answers on its own; only its addresses can be looked at from here.
        if (options.tryProvider && problems.length === 0) signIn = 'checked';
        warnings.push(
          'This kind of sign-in cannot be tried from here. Keep another browser signed in until you have seen it work.',
        );
      }
      if (options.signInMustBeChecked && signIn !== 'checked' && !this.#wasValidated(identityHash)) {
        problems.push({
          path: 'identity',
          message: 'A change to sign-in must be checked first: use "Check these settings", then save.',
        });
      }
    }

    // The names this tenant may read from the platform: those it was passed already and still
    // uses, and any new one that the platform lists as passable. Never one the platform itself reads.
    const own = (this.#options.ownEnv ?? []).map(asciiLower);
    const outside = envUses(
      Object.fromEntries(
        Object.entries(next as unknown as Record<string, unknown>).filter(
          ([key]) => !isEditable(key) && key !== 'store',
        ),
      ),
    ).map((one) => one.name);
    const used = new Set([...uses.map((use) => use.name), ...outside]);
    const passEnv = [...used]
      .filter((name) => !own.includes(asciiLower(name)) && this.#mayPass(name, record))
      .sort();

    return {
      check: {
        ok: problems.length === 0,
        problems,
        warnings,
        changed,
        secrets: uses,
        signIn,
      },
      next,
      passEnv,
      identityHash,
    };
  }

  /** @internal Problems with an address the tenant typed, as the platform's deny list sees it: none when it would be reached. */
  async addressProblems(address: string): Promise<TenantSettingsProblem[]> {
    const check = this.#options.checkHost;
    if (!check) return [];
    let host = '';
    try {
      host = new URL(address).hostname.toLowerCase();
    } catch {
      return [];
    }
    try {
      await check(host);
      return [];
    } catch {
      return [
        {
          path: '(address)',
          message: `The address ${host.slice(0, 100)} is not one this server may reach (it is not a public name, or it could not be found).`,
        },
      ];
    }
  }

  #wasValidated(hash: string): boolean {
    const until = this.#validated.get(hash);
    if (until === undefined) return false;
    if (until <= this.#now()) {
      this.#validated.delete(hash);
      return false;
    }
    return true;
  }

  /** @internal */
  markValidated(hash: string): void {
    this.#validated.set(hash, this.#now() + VALIDATED_FOR_MS);
    if (this.#validated.size > MAX_VALIDATED) {
      const oldest = this.#validated.keys().next().value;
      if (oldest !== undefined) this.#validated.delete(oldest);
    }
  }

  /** @internal */
  async write(
    id: string,
    actor: TenantSettingsActor,
    done: Evaluation,
    version: number,
    action: 'tenant.settings-saved' | 'tenant.settings-reverted',
  ): Promise<void> {
    if (!done.next) throw new TenantSettingsError('invalid', 'Nothing to save.');
    const result = this.#options.store.replaceConfig(id, {
      config: JSON.stringify(done.next),
      passEnv: done.passEnv,
      expectedVersion: version,
      by: { name: actor.name.slice(0, 200), email: actor.email.slice(0, 254) },
      sections: done.check.changed,
    });
    if (result === null) throw new TenantSettingsError('deleted', 'This tenant cannot be changed now.');
    if (result === 'stale') {
      throw new TenantSettingsError(
        'stale',
        'The settings were changed by someone else since you opened them. Reload, then make your change again.',
      );
    }
    try {
      await this.#options.audit.record({
        // The platform's log names no tenant person: their addresses are the tenant's, and the platform
        // admin is shown only how many admins a tenant has. Who made the change is in the tenant's own
        // list of earlier versions, which only its admins read.
        by: { name: 'A tenant admin', email: `tenant:${id}` },
        action,
        tenant: id,
        detail: { sections: done.check.changed.join(', ') || 'none', changed: done.check.changed.length },
      });
    } catch {
      throw new TenantSettingsError(
        'audit_failed',
        'It was saved, but the audit log could not be written. Tell the platform operator.',
      );
    }
  }

  /** @internal */
  versionConfig(id: string, seq: number): { config: string; passEnv: string[] } {
    this.record(id);
    const found = this.#options.store.configVersion(id, seq);
    if (!found) throw new TenantSettingsError('no_such_version', 'That earlier version is no longer kept.');
    return found;
  }
}

/** A sign-in that another tenant already has is a conflict (409), not a mistake in what was typed. */
function refuseClash(problems: readonly TenantSettingsProblem[]): void {
  const clash = problems.find((one) => one.code === 'identity_clash');
  if (clash) throw new TenantSettingsError('identity_clash', clash.message, problems);
}

/** What one tenant's admins can do about their own tenant's settings. Bound to that tenant. */
export class TenantSettingsEditor {
  readonly #service: TenantSettingsService;
  readonly #id: string;

  constructor(service: TenantSettingsService, id: string) {
    this.#service = service;
    this.#id = id;
  }

  /** The editable settings, the earlier versions and where each secret a setting names is read from. */
  read(secretNames: readonly string[]): TenantSettingsView {
    return this.#service.view(this.#id, secretNames);
  }

  /** A dry run of a change: everything a save checks, and nothing kept. A sign-in that works is remembered for a while, so that it can be saved. */
  async validate(
    actor: TenantSettingsActor,
    sections: unknown,
    secretNames: readonly string[],
  ): Promise<TenantSettingsCheck> {
    const done = await this.#service.evaluate(this.#id, sections, actor, secretNames, {
      signInMustBeChecked: false,
      tryProvider: true,
    });
    if (done.check.ok && done.check.signIn === 'checked' && done.identityHash) {
      this.#service.markValidated(done.identityHash);
    }
    return done.check;
  }

  /**
   * A Jira connection that is typed but not saved, read the way a save would read it, so that its
   * statuses can be looked up before it is connected: the same checks (the names of the secrets, the
   * address) with a stand-in status map, which the lookup does not use. Throws `invalid_config` with
   * what to fix; returns the connection as the settings schema reads it.
   */
  async probeJira(
    actor: TenantSettingsActor,
    candidate: { baseUrl: string; projectKey: string; auth: { emailEnv: string; tokenEnv: string } },
    secretNames: readonly string[],
  ): Promise<JiraTrackerConfig> {
    const done = await this.#service.evaluate(
      this.#id,
      { tracker: { kind: 'jira', ...candidate, statusMap: { [PROBE_STATUS]: 'ready' } } },
      actor,
      secretNames,
      { signInMustBeChecked: false, tryProvider: false },
    );
    const problems = [...done.check.problems];
    // Looked at now whether or not it is what is saved: the lookup is a request to that address.
    if (!problems.some((one) => one.path === '(address)')) {
      problems.push(...(await this.#service.addressProblems(candidate.baseUrl)));
    }
    for (const use of done.check.secrets) {
      if (use.source !== 'missing' || !use.path.startsWith('tracker.')) continue;
      if (problems.some((one) => one.path === use.path)) continue;
      problems.push({
        path: use.path,
        message: `${use.path} names ${use.name}, which is not set. Add it under Secrets first (capital letters, digits and underscores).`,
      });
    }
    if (problems.length > 0 || !done.next || done.next.tracker.kind !== 'jira') {
      throw new TenantSettingsError('invalid_config', 'Jira cannot be read yet.', problems);
    }
    return done.next.tracker;
  }

  /**
   * A GitHub connection that is typed but not saved, read the way a save would read it, so that the
   * repositories its token can see can be listed before it is connected: the same checks (the name of the
   * secret, the address) with a stand-in repository, which the lookup does not use. Throws
   * `invalid_config` with what to fix.
   */
  async probeGithub(
    actor: TenantSettingsActor,
    candidate: { apiUrl: string; tokenEnv: string },
    secretNames: readonly string[],
  ): Promise<{ apiUrl: string; tokenEnv: string }> {
    const done = await this.#service.evaluate(
      this.#id,
      { sourceControl: { kind: 'github', ...candidate, repos: [PROBE_REPO] } },
      actor,
      secretNames,
      { signInMustBeChecked: false, tryProvider: false },
    );
    const problems = [...done.check.problems];
    if (!problems.some((one) => one.path === '(address)')) {
      problems.push(...(await this.#service.addressProblems(candidate.apiUrl)));
    }
    for (const use of done.check.secrets) {
      if (use.source !== 'missing' || !use.path.startsWith('sourceControl.')) continue;
      if (problems.some((one) => one.path === use.path)) continue;
      problems.push({
        path: use.path,
        message: `${use.path} names ${use.name}, which is not set. Add it under Secrets first (capital letters, digits and underscores).`,
      });
    }
    if (problems.length > 0 || !done.next || done.next.sourceControl.kind !== 'github') {
      throw new TenantSettingsError('invalid_config', 'GitHub cannot be read yet.', problems);
    }
    return { apiUrl: done.next.sourceControl.apiUrl, tokenEnv: candidate.tokenEnv };
  }

  /** Saves a change, after the same checks. The previous config is kept for one-step revert. */
  async save(
    actor: TenantSettingsActor,
    input: { sections: unknown; version: number },
    secretNames: readonly string[],
  ): Promise<TenantSettingsView> {
    const done = await this.#service.evaluate(this.#id, input.sections, actor, secretNames, {
      signInMustBeChecked: true,
      tryProvider: false,
    });
    refuseClash(done.check.problems);
    if (!done.check.ok) {
      throw new TenantSettingsError('invalid_config', 'These settings cannot be saved.', done.check.problems);
    }
    await this.#service.write(this.#id, actor, done, input.version, 'tenant.settings-saved');
    return this.read(secretNames);
  }

  /** Puts an earlier config back (the newest earlier one when `seq` is left out). The config it replaces is kept, so a revert can be undone. */
  async revert(
    actor: TenantSettingsActor,
    input: { seq?: number; version: number },
    secretNames: readonly string[],
  ): Promise<TenantSettingsView> {
    const view = this.read(secretNames);
    const seq = input.seq ?? view.history[0]?.seq;
    if (seq === undefined) {
      throw new TenantSettingsError('no_such_version', 'There is no earlier version to go back to.');
    }
    const older = this.#service.versionConfig(this.#id, seq);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(older.config) as Record<string, unknown>;
    } catch {
      throw new TenantSettingsError('invalid', 'That earlier version cannot be read.');
    }
    const sections: Record<string, unknown> = {};
    for (const name of EDITABLE_SECTIONS) sections[name] = parsed[name] ?? null;
    // Going back is the way out of a bad save, so a sign-in need not be tried again first;
    // every other check still applies.
    const done = await this.#service.evaluate(this.#id, sections, actor, secretNames, {
      signInMustBeChecked: false,
      tryProvider: false,
    });
    refuseClash(done.check.problems);
    if (!done.check.ok) {
      throw new TenantSettingsError(
        'invalid_config',
        'That earlier version is no longer valid, so it was not put back.',
        done.check.problems,
      );
    }
    await this.#service.write(this.#id, actor, done, input.version, 'tenant.settings-reverted');
    return this.read(secretNames);
  }
}
