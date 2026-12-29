import { existsSync } from 'node:fs';
import {
  newKey,
  PlatformConflictError,
  type PlatformStore,
  readKey,
  type TenantRecord,
} from '@rangefinder-dev/store';
import type { Env } from './compose.js';
import { ConfigError, fileStoreOf, RangefinderConfigSchema } from './config.js';
import { firstIdentityClash, identityClashMessage, oidcClientKey } from './identity-clash.js';
import { openConfiguredStore } from './live.js';
import { envNamesOf, pickEnv, refuseEnv } from './platform-config.js';
import {
  InMemoryTenantRegistry,
  notForSharedHosting,
  PLATFORM_ID,
  TENANT_HOST,
  TENANT_ID,
  type Tenant,
  type TenantRegistry,
} from './tenant.js';
import { chooseOpeningKey } from './tenant-key-rotation.js';

export interface PlatformRegistryOptions {
  store: PlatformStore;
  /** Tenants listed in the platform config file: served as written, and checked against any imported. */
  fixed?: readonly Tenant[];
  /** The platform's own environment, of which a tenant sees only the names it was passed. */
  env?: Env;
  /** What is held back when a stored tenant cannot be built (its config is no longer valid). Fixed words, no detail. */
  logError?: (line: string) => void;
  now?: () => number;
  /** Host names no tenant may answer to (the platform admin host). A stored tenant that has one stops start-up. */
  reservedHosts?: readonly string[];
  /**
   * Variables the platform itself reads (its key, its sign-in and session secrets). No tenant is
   * ever passed one: an import that names one is refused, and a stored tenant whose record still
   * lists one (made before this rule) is simply not given it.
   */
  ownEnv?: readonly string[];
  /**
   * `platform.passableEnv`: the names (or prefixes ending in "_") an imported tenant may be passed.
   * Left out: no allow-list (a deployment with no platform admin; the importer is the operator).
   */
  passableEnv?: readonly string[] | undefined;
}

export interface ImportRequest {
  id: string;
  name?: string;
  hosts: readonly string[];
  /** The existing deployment's config, read and checked. */
  config: ReturnType<typeof RangefinderConfigSchema.parse>;
  /** Where the existing deployment's secrets are: its store key is read from here, to be sealed. */
  env: Env;
}

export interface ImportResult {
  tenant: Tenant;
  /** Variables of the platform environment the tenant keeps reading (names only). Move them into its vault when it suits. */
  passEnv: string[];
  /** Whether the store key was read from the environment (an existing store) or made new. */
  keyFrom: 'environment' | 'new' | 'none';
  /** Until when the old sign-in cookie is still accepted, or null. */
  carryOverUntil: number | null;
}

/** What a person is shown of a tenant: nothing of its config but the facts that name it. */
export interface TenantSummary {
  id: string;
  name: string;
  /** "deleted" is a tenant taken out from the platform page and kept (suspended) until it is purged. */
  status: 'active' | 'suspended' | 'pending' | 'deleted';
  hosts: readonly string[];
  source: 'config file' | 'platform store';
  storePath: string | null;
  carryOverUntil: number | null;
  /** For a tenant made by sign-up: who asked for it (lower case address). Null for any other. */
  requestedBy: string | null;
  /** When a tenant waiting for approval began to wait (ISO 8601). Null for any other. */
  pendingSince: string | null;
}

const DEFAULT_SESSION_HOURS = 8;

/**
 * Tenants listed in the platform config file together with those kept in the platform store. The
 * store is asked on every call (one small query, in the same process), so a tenant suspended or
 * imported from the command line is seen by a running server at once. A tenant built from a record
 * is built once per version of that record, so that the host knows when one has changed.
 */
export class PlatformTenantRegistry implements TenantRegistry {
  readonly #store: PlatformStore;
  readonly #fixed: InMemoryTenantRegistry;
  readonly #fixedList: readonly Tenant[];
  readonly #env: Env;
  readonly #logError: (line: string) => void;
  readonly #now: () => number;
  readonly #reserved: readonly string[];
  readonly #ownEnv: readonly string[];
  readonly #passable: readonly string[] | undefined;
  readonly #built = new Map<string, { version: number; createdAt: string; tenant: Tenant }>();

  constructor(options: PlatformRegistryOptions) {
    this.#store = options.store;
    this.#fixedList = options.fixed ?? [];
    this.#fixed = new InMemoryTenantRegistry(this.#fixedList);
    this.#env = options.env ?? process.env;
    this.#logError = options.logError ?? ((line) => console.error(line));
    this.#now = options.now ?? Date.now;
    this.#reserved = options.reservedHosts ?? [];
    this.#ownEnv = options.ownEnv ?? [];
    this.#passable = options.passableEnv;
    // A stored tenant that collides with a listed one is a mistake of whoever made the file: said before serving.
    for (const record of this.#store.list()) this.refuseClash(record.id, record.hosts, record.storePath);
    // A tenant listed in the file wins: a stored tenant that shares its OIDC client is a mistake, said before serving.
    for (const record of this.#store.list()) {
      const other = this.#identityClashWithFixed(record.id, this.#identityOfRecord(record));
      if (other !== null) throw new ConfigError(identityClashMessage(other, record.id));
    }
    // Two stored tenants that share one cannot be told apart by age: said in the log, not refused (they were allowed once).
    const pair = firstIdentityClash(
      this.#store.list().map((record) => ({ id: record.id, identity: this.#identityOfRecord(record) })),
    );
    if (pair !== null) {
      this.#logError(
        `The tenants "${pair[0]}" and "${pair[1]}" share one OpenID Connect issuer and client id. Give one a client of its own.`,
      );
    }
  }

  #identityOfRecord(record: TenantRecord): unknown {
    try {
      return (JSON.parse(record.config) as { identity?: unknown }).identity;
    } catch {
      return undefined;
    }
  }

  #identityClashWithFixed(id: string, identity: unknown): string | null {
    const key = oidcClientKey(identity);
    if (key === null) return null;
    for (const one of this.#fixedList) {
      if (one.id !== id && oidcClientKey(one.config.identity) === key) return one.id;
    }
    return null;
  }

  /**
   * The id of another tenant (listed in the platform file, or kept in the store) that signs in with
   * the same OpenID Connect issuer and client id as `identity`, or null. A tenant listed in the
   * platform file is looked at first: it wins, and the one being made or changed is the one refused.
   * `id` is the tenant being made or changed, which is never compared with itself.
   */
  identityClash(id: string, identity: unknown): string | null {
    const key = oidcClientKey(identity);
    if (key === null) return null;
    const fixed = this.#identityClashWithFixed(id, identity);
    if (fixed !== null) return fixed;
    for (const record of this.#store.list()) {
      if (record.id !== id && oidcClientKey(this.#identityOfRecord(record)) === key) return record.id;
    }
    return null;
  }

  /** Refuses an id, a host or a store file that a tenant listed in the platform file, or the platform itself, already has. */
  refuseClash(id: string, hosts: readonly string[], storePath: string | null): void {
    const reserved = hosts.find((name) => this.#reserved.includes(name));
    if (reserved !== undefined) {
      throw new ConfigError(
        `The host ${reserved} is the platform admin host (platform.adminHost): the tenant "${id}" may not answer to it.`,
      );
    }
    if (this.#fixedList.some((one) => one.id === id)) {
      throw new ConfigError(
        `The tenant "${id}" is in the platform store and also listed in the platform config file.`,
      );
    }
    for (const one of this.#fixedList) {
      const host = hosts.find((name) => one.hosts.includes(name));
      if (host !== undefined) {
        throw new ConfigError(
          `The host ${host} of the tenant "${id}" already belongs to the tenant "${one.id}", listed in the platform config file.`,
        );
      }
      if (storePath !== null && fileStoreOf(one.config.store)?.path === storePath) {
        throw new ConfigError(`The tenants "${one.id}" and "${id}" must not share a store file.`);
      }
    }
  }

  #fromRecord(record: TenantRecord): Tenant {
    const held = this.#built.get(record.id);
    if (held && held.version === record.version && held.createdAt === record.createdAt) return held.tenant;
    let config: ReturnType<typeof RangefinderConfigSchema.parse>;
    try {
      config = RangefinderConfigSchema.parse(JSON.parse(record.config));
    } catch {
      throw new ConfigError(`The stored config of the tenant "${record.id}" is not valid.`);
    }
    const own = this.#ownEnv.map((name) => name.toLowerCase());
    const env: Record<string, string | undefined> = {
      ...pickEnv(
        this.#env,
        record.passEnv.filter((name) => !own.includes(name.toLowerCase())),
      ),
    };
    if (record.hasDataKey) {
      if (!config.store)
        throw new ConfigError(`The tenant "${record.id}" has a key but its config has no store.`);
      // Opened with the platform key; the tenant sees its own data key, under the name its config gives, and nothing else of the platform's.
      // That is the current key, except where a change of it stopped after the store was sealed under the new one.
      const key = chooseOpeningKey(this.#store, record.id, record.storePath);
      if (key) {
        env[config.store.keyEnv] = key.toString('base64');
        key.fill(0);
      }
    }
    const tenant: Tenant = {
      id: record.id,
      name: record.name,
      status: record.status,
      hosts: record.hosts,
      config,
      env,
      ...(record.legacySessionsUntil !== null ? { carryOverUntil: record.legacySessionsUntil } : {}),
    };
    this.#built.set(record.id, { version: record.version, createdAt: record.createdAt, tenant });
    return tenant;
  }

  /** Forgets the tenant as it was built, so that its next use reads its key again (after its data key was changed or a change failed). */
  refresh(id: string): void {
    this.#built.delete(id);
  }

  async get(id: string): Promise<Tenant | null> {
    const fixed = await this.#fixed.get(id);
    if (fixed) return fixed;
    const record = this.#store.get(id);
    return record ? this.#fromRecord(record) : null;
  }

  async byHost(host: string): Promise<Tenant | null> {
    const fixed = await this.#fixed.byHost(host);
    if (fixed) return fixed;
    const record = this.#store.byHost(host);
    return record ? this.#fromRecord(record) : null;
  }

  async list(): Promise<readonly Tenant[]> {
    const stored: Tenant[] = [];
    for (const record of this.#store.list()) {
      try {
        stored.push(this.#fromRecord(record));
      } catch {
        this.#logError(`The tenant "${record.id}" cannot be built from the platform store.`);
      }
    }
    return [...this.#fixedList, ...stored];
  }

  /** Every tenant as a person is shown it. Reads no config, so it works when one cannot be built. */
  summaries(): TenantSummary[] {
    const fixed = this.#fixedList.map(
      (one): TenantSummary => ({
        id: one.id,
        name: one.name,
        status: one.status,
        hosts: one.hosts,
        source: 'config file',
        storePath: fileStoreOf(one.config.store)?.path ?? null,
        carryOverUntil: null,
        requestedBy: null,
        pendingSince: null,
      }),
    );
    const stored = this.#store.list().map(
      (record): TenantSummary => ({
        id: record.id,
        name: record.name,
        status: record.deletedAt !== null ? 'deleted' : record.status,
        hosts: record.hosts,
        source: 'platform store',
        storePath: record.storePath,
        carryOverUntil: record.legacySessionsUntil,
        requestedBy: record.createdBy,
        pendingSince: record.pendingSince,
      }),
    );
    return [...fixed, ...stored];
  }

  /**
   * Takes an existing deployment's config in as a tenant, keeping its store file: the store's key is
   * read from the environment the old deployment used, checked against the file, and sealed under the
   * platform key. Refuses an id, a host or a store file another tenant has.
   */
  importTenant(request: ImportRequest): ImportResult {
    const { id, config } = request;
    if (!TENANT_ID.test(id)) {
      throw new ConfigError(
        'A tenant id must be lower case letters, digits and hyphens, starting with a letter.',
      );
    }
    if (id === PLATFORM_ID) throw new ConfigError(`The id "${PLATFORM_ID}" is kept for the platform admin.`);
    if (id === 'default')
      throw new ConfigError('The id "default" is the single-tenant deployment: choose another.');
    const hosts = request.hosts.map((host) => host.toLowerCase());
    if (hosts.length === 0) throw new ConfigError('A tenant needs at least one host name.');
    for (const host of hosts) {
      if (!TENANT_HOST.test(host)) {
        throw new ConfigError(
          `${host} is not a host name a tenant can answer to (lower case, no port, no wildcard).`,
        );
      }
    }
    const problem = notForSharedHosting(config);
    if (problem) throw new ConfigError(`The tenant "${id}" cannot be served here: ${problem}`);
    const fileStore = fileStoreOf(config.store);
    const storePath = fileStore?.path ?? null;
    this.refuseClash(id, hosts, storePath);
    const sharing = this.identityClash(id, config.identity);
    if (sharing !== null) throw new ConfigError(identityClashMessage(id, sharing));
    const passEnv = envNamesOf(config).filter((name) => name !== fileStore?.keyEnv);
    const refused = refuseEnv(passEnv, { passable: this.#passable, own: this.#ownEnv });
    if (refused) throw new ConfigError(`The tenant "${id}": ${refused}`);

    let dataKey: Buffer | null = null;
    let keyFrom: ImportResult['keyFrom'] = 'none';
    if (fileStore) {
      const given = request.env[fileStore.keyEnv];
      const present = existsSync(fileStore.path);
      if (given !== undefined && given.trim() !== '') {
        try {
          dataKey = readKey(given, fileStore.keyEnv);
        } catch (error) {
          throw new ConfigError(
            `${error instanceof Error ? error.message : 'The key is not valid.'} (store.keyEnv)`,
          );
        }
        // Sealed only once it is shown to open the file: a wrong key sealed here would lock the tenant out.
        if (present) openConfiguredStore(config, request.env)?.close();
        keyFrom = 'environment';
      } else if (present) {
        throw new ConfigError(
          `The store ${fileStore.path} exists, so its key is needed: set ${fileStore.keyEnv} (store.keyEnv) for this command to the key it uses now.`,
        );
      } else {
        dataKey = readKey(newKey(), 'tenant key');
        keyFrom = 'new';
      }
    }
    const carryOverUntil =
      config.identity.kind === 'oidc'
        ? this.#now() + (config.identity.sessionHours ?? DEFAULT_SESSION_HOURS) * 3_600_000
        : null;
    if (carryOverUntil !== null && config.identity.kind === 'oidc') {
      this.#refuseSharedSessionSecret(id, config.identity.sessionSecretEnv);
    }
    let record: TenantRecord;
    try {
      record = this.#store.insert(
        {
          id,
          name: request.name ?? id,
          hosts,
          config: JSON.stringify(config),
          passEnv,
          storePath,
          legacySessionsUntil: carryOverUntil,
        },
        dataKey,
      );
    } catch (error) {
      if (error instanceof PlatformConflictError) throw new ConfigError(error.message);
      throw error;
    }
    return { tenant: this.#fromRecord(record), passEnv, keyFrom, carryOverUntil };
  }

  /**
   * The old, pre-tenant sign-in cookie has no tenant in its name or its key. Two tenants that both
   * still accept it, and hold the same session secret, would accept each other's old sessions: so
   * the second import is refused until the first one's carry-over has run out.
   */
  #refuseSharedSessionSecret(id: string, secretEnv: string): void {
    const mine = this.#env[secretEnv];
    if (mine === undefined || mine === '') return;
    const at = this.#now();
    for (const record of this.#store.list()) {
      if (record.legacySessionsUntil === null || record.legacySessionsUntil <= at) continue;
      let other: Tenant;
      try {
        other = this.#fromRecord(record);
      } catch {
        continue;
      }
      const identity = other.config.identity;
      if (identity.kind === 'oidc' && other.env[identity.sessionSecretEnv] === mine) {
        throw new ConfigError(
          `The tenant "${id}" has the same session secret as the tenant "${record.id}", and both still accept the sign-in cookie from before there were tenants, so each would accept the other's sessions. Give one of them its own session secret (identity.sessionSecretEnv), or import it after the carry-over of "${record.id}" has run out.`,
        );
      }
    }
  }

  /** Suspends or resumes a stored tenant. One listed in the platform config file is changed in that file. */
  setStatus(id: string, status: 'active' | 'suspended'): TenantSummary {
    if (this.#fixedList.some((one) => one.id === id)) {
      throw new ConfigError(`The tenant "${id}" is listed in the platform config file: change it there.`);
    }
    if (this.#store.get(id)?.deletedAt) {
      throw new ConfigError(`The tenant "${id}" is deleted: restore it from the platform page first.`);
    }
    if (this.#store.get(id)?.status === 'pending') {
      throw new ConfigError(
        `The tenant "${id}" waits for approval: approve or reject it from the platform page.`,
      );
    }
    if (!this.#store.setStatus(id, status)) throw new ConfigError(`There is no tenant "${id}".`);
    const found = this.summaries().find((one) => one.id === id);
    if (!found) throw new ConfigError(`There is no tenant "${id}".`);
    return found;
  }
}
