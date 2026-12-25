import { dirname, join } from 'node:path';
import {
  ConfigError,
  FilePlatformAuditLog,
  InMemoryTenantRegistry,
  type LoadedPlatform,
  loadConfig,
  loadPlatform,
  makePlatformIdentity,
  PlatformAdmin,
  PlatformTenantRegistry,
  type TenantRegistry,
  type TenantSummary,
} from '@rangefinder-dev/compose';
import { createPlatformApp, type PlatformServing } from '@rangefinder-dev/server';
import { KeyError, openPlatformStore, type PlatformStore, readKey, StoreError } from '@rangefinder-dev/store';

type Env = Record<string, string | undefined>;

/** A platform config file opened: its tenants read, and its store (if it has one) open. */
export interface OpenedPlatform {
  platform: LoadedPlatform;
  /** What serves requests: the listed tenants alone, or those and the platform store's. */
  registry: TenantRegistry;
  /** Null where the file sets no store. */
  stored: PlatformTenantRegistry | null;
  /** The platform store itself, for the platform admin. Null where the file sets none. */
  store: PlatformStore | null;
  close(): void;
}

/**
 * Opens a platform config file. `key` says what the platform key is needed for: "needed" refuses
 * without it (serving, importing), "if-set" uses it when the environment has it (listing, suspending,
 * resuming: they touch nothing sealed).
 */
export function openPlatform(path: string, env: Env, key: 'needed' | 'if-set'): OpenedPlatform {
  const platform = loadPlatform(path, env);
  const config = platform.file.store;
  if (!config) {
    return {
      platform,
      registry: new InMemoryTenantRegistry(platform.tenants),
      stored: null,
      store: null,
      close: () => undefined,
    };
  }
  let platformKey: Buffer | null = null;
  const text = env[config.keyEnv];
  if (key === 'needed' || (text !== undefined && text.trim() !== '')) {
    try {
      platformKey = readKey(text, config.keyEnv);
    } catch (error) {
      if (error instanceof KeyError)
        throw new ConfigError(`${error.message} (store.keyEnv of the platform config file)`);
      throw error;
    }
  }
  let store: PlatformStore;
  try {
    store = openPlatformStore({ path: config.path, key: platformKey });
  } catch (error) {
    if (error instanceof StoreError) {
      // Read-only commands on a store not made yet see the listed tenants alone.
      if (error.reason === 'absent' && key === 'if-set') {
        return {
          platform,
          registry: new InMemoryTenantRegistry(platform.tenants),
          stored: null,
          store: null,
          close: () => undefined,
        };
      }
      throw new ConfigError(`The platform store at ${config.path} cannot be used: ${error.message}`);
    }
    throw error;
  }
  try {
    const adminHost = platform.file.platform?.adminHost;
    const stored = new PlatformTenantRegistry({
      store,
      fixed: platform.tenants,
      env,
      ...(adminHost ? { reservedHosts: [adminHost] } : {}),
    });
    return { platform, registry: stored, stored, store, close: () => store.close() };
  } catch (error) {
    store.close();
    throw error;
  }
}

/**
 * The platform admin page and API for a deployment whose platform file names one: its own sign-in,
 * its admins, the platform store and an audit log beside it. Undefined where the file names none.
 */
export function platformServing(
  opened: OpenedPlatform,
  env: Env,
  staticDir: string | undefined,
  version: string | undefined,
  log: (line: string) => void,
): PlatformServing | undefined {
  const admin = opened.platform.file.platform;
  const storeConfig = opened.platform.file.store;
  if (!admin || !storeConfig || !opened.store || !opened.stored) return undefined;
  const { identity, signIn } = makePlatformIdentity(admin, env);
  const base = dirname(storeConfig.path);
  const platformAdmin = new PlatformAdmin({
    store: opened.store,
    registry: opened.stored,
    audit: new FilePlatformAuditLog(join(base, 'platform-audit.jsonl')),
    tenantsDir: join(base, 'tenants'),
    adminHost: admin.adminHost,
    env,
    platformKeyEnv: storeConfig.keyEnv,
  });
  return {
    host: admin.adminHost,
    app: (health) =>
      createPlatformApp({
        admin: platformAdmin,
        identity,
        signIn,
        access: admin,
        adminHost: admin.adminHost,
        health,
        ...(staticDir ? { staticDir } : {}),
        ...(version ? { version } : {}),
        logError: () => log('The platform admin could not do that.'),
      }),
  };
}

export interface TenantsInput {
  sub: string | undefined;
  rest: readonly string[];
  platformPath: string | undefined;
  id: string | undefined;
  hosts: readonly string[];
  name: string | undefined;
  env: Env;
}

const when = (ms: number): string => new Date(ms).toISOString();

export function formatTenants(rows: readonly TenantSummary[]): string[] {
  if (rows.length === 0) return ['No tenants.'];
  const width = Math.max(...rows.map((row) => row.id.length));
  return rows.map(
    (row) =>
      `${row.id.padEnd(width)}  ${row.status.padEnd(9)}  ${row.hosts.join(',')}  (${row.source}${
        row.carryOverUntil !== null
          ? `; earlier sign-in cookie accepted until ${when(row.carryOverUntil)}`
          : ''
      })`,
  );
}

/** `rangefinder tenants import|list|suspend|resume`. Returns lines for stdout and stderr; throws ConfigError. */
export function tenantsCommand(input: TenantsInput): { out: string[]; err: string[] } {
  const { sub, rest } = input;
  if (sub !== 'import' && sub !== 'list' && sub !== 'suspend' && sub !== 'resume') {
    throw new UsageError(
      sub
        ? `Unknown tenants command: ${sub}`
        : 'tenants needs a sub-command: import, list, suspend or resume.',
    );
  }
  if (!input.platformPath) {
    throw new ConfigError('No platform config given: use --platform or RANGEFINDER_PLATFORM.');
  }
  if (sub === 'list') {
    if (rest.length > 0) throw new UsageError('tenants list takes no argument.');
    const opened = openPlatform(input.platformPath, input.env, 'if-set');
    try {
      return { out: formatTenants(opened.stored?.summaries() ?? summariesOf(opened.platform)), err: [] };
    } finally {
      opened.close();
    }
  }
  if (sub === 'suspend' || sub === 'resume') {
    const [id, ...extra] = rest;
    if (!id || extra.length > 0) throw new UsageError(`tenants ${sub} needs exactly one tenant id.`);
    const opened = openPlatform(input.platformPath, input.env, 'if-set');
    try {
      if (!opened.stored)
        throw new ConfigError(
          'The platform config file sets no store, so there is no tenant to change from here.',
        );
      const row = opened.stored.setStatus(id, sub === 'suspend' ? 'suspended' : 'active');
      return {
        out: [
          `The tenant "${row.id}" is ${row.status === 'suspended' ? 'suspended: it answers 503 until it is resumed' : 'active'}. A running server sees this on the next request.`,
        ],
        err: [],
      };
    } finally {
      opened.close();
    }
  }
  // import
  const [file, ...extra] = rest;
  if (!file || extra.length > 0) throw new UsageError('tenants import needs exactly one config file.');
  if (!input.id) throw new UsageError('tenants import needs --id.');
  if (input.hosts.length === 0) throw new UsageError('tenants import needs at least one --host.');
  const config = loadConfig(file);
  const opened = openPlatform(input.platformPath, input.env, 'needed');
  try {
    if (!opened.stored) {
      throw new ConfigError(
        'The platform config file sets no store (store.path and store.keyEnv), so tenants cannot be imported.',
      );
    }
    const result = opened.stored.importTenant({
      id: input.id,
      ...(input.name ? { name: input.name } : {}),
      hosts: input.hosts,
      config,
      env: input.env,
    });
    const out = [
      `Imported the tenant "${result.tenant.id}" for ${result.tenant.hosts.join(', ')}.`,
      config.store
        ? result.keyFrom === 'environment'
          ? `Its store ${config.store.path} is kept; its key was read from ${config.store.keyEnv}, checked against the file and sealed under the platform key. ${config.store.keyEnv} is no longer needed for it.`
          : `Its store ${config.store.path} will be made when it first answers, under a new key sealed under the platform key.`
        : 'Its config sets no store, so it keeps no settings or vault.',
    ];
    if (result.passEnv.length > 0) {
      out.push(
        `It still reads these variables from the platform environment (names only): ${result.passEnv.join(', ')}. Move them into its vault when it suits.`,
      );
    }
    if (result.carryOverUntil !== null) {
      out.push(
        `People signed in before the move stay signed in until ${when(result.carryOverUntil)}, by their earlier cookie. Serve it at the same host as before.`,
      );
    }
    out.push(
      'The old config file is not read any more by this deployment; the tenant is kept in the platform store.',
    );
    return { out, err: [] };
  } finally {
    opened.close();
  }
}

function summariesOf(platform: LoadedPlatform): TenantSummary[] {
  return platform.tenants.map((one) => ({
    id: one.id,
    name: one.name,
    status: one.status,
    hosts: one.hosts,
    source: 'config file',
    storePath: one.config.store?.path ?? null,
    carryOverUntil: null,
  }));
}

/** A command used wrongly: the caller prints the usage and exits 2. */
export class UsageError extends Error {}
