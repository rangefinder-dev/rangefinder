import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ConfigError,
  type DataKeyRotation,
  enabledSignup,
  FilePlatformAuditLog,
  fileStoreOf,
  InMemoryTenantRegistry,
  type LoadedPlatform,
  loadConfig,
  loadPlatform,
  makePlatformIdentity,
  makeSignupHandoff,
  makeSignupIdentity,
  PlatformAdmin,
  PlatformAdminError,
  type PlatformLimits,
  PlatformTenantRegistry,
  platformLimitsFromFile,
  platformMail,
  platformOwnEnv,
  type SystemMail,
  type TelemetryHub,
  type TenantExporterPolicy,
  type TenantRegistry,
  TenantSignup,
  type TenantSummary,
} from '@rangefinder-dev/compose';
import {
  createPlatformApp,
  createSignupApp,
  type PlatformServing,
  ProxyWatch,
  type SignupServing,
} from '@rangefinder-dev/server';
import {
  KeyError,
  type KeyRotation,
  openPlatformStore,
  type PlatformStore,
  readKey,
  StoreError,
} from '@rangefinder-dev/store';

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
      ...(adminHost
        ? {
            reservedHosts: [
              adminHost,
              ...(enabledSignup(platform.file.signup)?.host
                ? [enabledSignup(platform.file.signup)?.host as string]
                : []),
            ],
          }
        : {}),
      ownEnv: platformOwnEnv(platform.file),
      // With a platform admin, an import follows its allow-list too; with none there is no list to follow.
      ...(platform.file.platform ? { passableEnv: platform.file.platform.passableEnv } : {}),
    });
    return { platform, registry: stored, stored, store, close: () => store.close() };
  } catch (error) {
    store.close();
    throw error;
  }
}

/** Where the platform audit log is: beside the platform store. */
export const platformAuditPath = (storePath: string): string =>
  join(dirname(storePath), 'platform-audit.jsonl');

/**
 * Notes a key rotation in the platform audit log, but only when that log already exists (the
 * deployment uses the platform admin). Returns a line to show when it could not be written: the
 * rotation itself is done by then and is not undone. Records no key, and no name of one.
 */
async function recordRotation(storePath: string, env: Env, tenantKeys: number): Promise<string | null> {
  const path = platformAuditPath(storePath);
  if (!existsSync(path)) return null;
  const user = (env.USER ?? env.USERNAME ?? '').trim() || 'unknown user';
  try {
    await new FilePlatformAuditLog(path).record({
      by: { name: `command line (${user})`, email: 'command-line' },
      action: 'platform.key-rotated',
      tenant: null,
      detail: { tenantKeys },
    });
    return null;
  } catch {
    return 'The key was rotated, but the platform audit log could not be written. Note the rotation in your own change record.';
  }
}

const FAILING = new Set(['unreachable', 'timeout', 'rejected', 'server-error', 'refused']);

/** One line for each exporter whose last send failed: a fixed word, never what the collector said. */
function telemetryNotes(store: PlatformStore | null): string[] {
  if (!store) return [];
  try {
    return store
      .telemetryExporters()
      .filter((row) => row.enabled && !row.suspended && FAILING.has(row.lastStatus))
      .map(
        (row) =>
          `The telemetry exporter for ${row.kind === 'platform' ? 'the platform' : `tenant ${row.id}`} is failing (${row.lastStatus}). See Telemetry.`,
      );
  } catch {
    return [];
  }
}

/** The platform admin's acts over an opened platform, with the one audit log beside its store. */
function adminOf(
  opened: OpenedPlatform,
  env: Env,
  limits?: PlatformLimits,
  log?: (line: string) => void,
  telemetry?: { exporters?: TenantExporterPolicy; hub?: TelemetryHub },
): { platformAdmin: PlatformAdmin; audit: FilePlatformAuditLog; mail: SystemMail } {
  const admin = opened.platform.file.platform;
  const storeConfig = opened.platform.file.store;
  if (!admin || !storeConfig || !opened.store || !opened.stored) {
    throw new ConfigError(
      'The platform config file sets no platform admin and store (platform and store), so tenants cannot be approved or rejected from here.',
    );
  }
  const signupConfig = enabledSignup(opened.platform.file.signup);
  const audit = new FilePlatformAuditLog(platformAuditPath(storeConfig.path), {
    retentionDays: admin.auditRetentionDays,
  });
  // System email goes out through the same deny list as everything the platform sends. A one-shot
  // command has no running limits, so it builds the file's own for this one purpose.
  const guard =
    limits ??
    platformLimitsFromFile(opened.platform.file.limits, undefined, {
      unsafeAllowPrivateTenantUrls: opened.platform.file.unsafeAllowPrivateTenantUrls,
    });
  const mail = platformMail(opened.platform.file, env, {
    fetch: guard?.platformFetch(),
    ...(log ? { log } : {}),
    ...(telemetry?.hub ? { telemetry: telemetry.hub.platform } : {}),
  });
  const platformAdmin = new PlatformAdmin({
    notices: mail,
    store: opened.store,
    registry: opened.stored,
    audit,
    tenantsDir: join(dirname(storeConfig.path), 'tenants'),
    adminHost: admin.adminHost,
    ...(signupConfig ? { signupHost: signupConfig.host, pendingTtlDays: signupConfig.pendingTtlDays } : {}),
    env,
    platformKeyEnv: storeConfig.keyEnv,
    ownEnv: platformOwnEnv(opened.platform.file),
    telemetry: {
      platformConfigured: opened.platform.file.telemetry?.enabled === true,
      tenantExportersAllowed: opened.platform.file.telemetry?.tenantExportersAllowed === true,
      ...(telemetry?.exporters ? { policy: telemetry.exporters } : {}),
    },
    ...(limits ? { limits } : {}),
    passableEnv: admin.passableEnv,
    // What a tenant's own admins type (addresses, a sign-in provider) is checked as the platform
    // checks every outbound call: the same deny list, and the tenant's own guarded fetch.
    tenantSettings: {
      ...(limits ? { checkHost: (host: string) => limits.assertReachable(host) } : {}),
      fetchFor: (tenantId) => limits?.outboundFor(tenantId)?.fetch,
    },
  });
  return { platformAdmin, audit, mail };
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
  limits?: PlatformLimits,
): PlatformServing | undefined {
  return platformDeployment(opened, env, staticDir, version, log, limits).platform;
}

/**
 * Everything the platform file asks to be served on its own hosts: the platform admin page and, when
 * `signup.enabled`, the public sign-up page. Both share one `PlatformAdmin` and one audit log, so
 * that every act is written once, with the next number.
 */
export function platformDeployment(
  opened: OpenedPlatform,
  env: Env,
  staticDir: string | undefined,
  version: string | undefined,
  log: (line: string) => void,
  limits?: PlatformLimits,
  telemetry?: { exporters?: TenantExporterPolicy; hub?: TelemetryHub },
): { platform?: PlatformServing; signup?: SignupServing } {
  const admin = opened.platform.file.platform;
  const storeConfig = opened.platform.file.store;
  if (!admin || !storeConfig || !opened.store || !opened.stored) return {};
  const signupConfig = enabledSignup(opened.platform.file.signup);
  const { identity, signIn } = makePlatformIdentity(admin, env);
  const { platformAdmin, audit, mail } = adminOf(opened, env, limits, log, telemetry);
  // Entries past the retention go at start as well as on writes, so that a quiet platform is kept to it too.
  audit
    .prune()
    .catch(() => log('The platform audit log could not be pruned. It is tried again at the next write.'));
  const stored = opened.stored;
  // With trustedProxyHops 0 behind a proxy, every visitor shares one sign-up bucket: said once in the log, and in the health panel.
  const proxyWatch =
    signupConfig && signupConfig.trustedProxyHops < 1 ? new ProxyWatch({ warn: log }) : undefined;
  const platform: PlatformServing = {
    host: admin.adminHost,
    // Only a tenant kept in the platform store can change its own settings from the app: one listed in the file is changed there.
    tenantSettings: (tenantId) =>
      stored.summaries().some((one) => one.id === tenantId && one.source === 'platform store')
        ? platformAdmin.settingsFor(tenantId)
        : undefined,
    app: (health) =>
      createPlatformApp({
        admin: platformAdmin,
        identity,
        signIn,
        access: admin,
        adminHost: admin.adminHost,
        health: {
          ...health,
          notes: () => [...(proxyWatch?.notes() ?? []), ...mail.notes(), ...telemetryNotes(opened.store)],
        },
        ...(staticDir ? { staticDir } : {}),
        ...(version ? { version } : {}),
        logError: () => log('The platform admin could not do that.'),
      }),
  };
  if (!signupConfig) return { platform };
  const signedIn = makeSignupIdentity(admin, signupConfig, env);
  const hand = makeSignupHandoff(signupConfig, env);
  const service = new TenantSignup({
    config: signupConfig,
    store: opened.store,
    registry: opened.stored,
    admin: platformAdmin,
    audit,
    notices: mail,
    env,
    platformHosts: [admin.adminHost, signupConfig.host],
    logError: log,
  });
  const app = createSignupApp({
    signup: service,
    registry: opened.stored,
    identity: signedIn.identity,
    signIn: signedIn.signIn,
    handoff: hand.handoff,
    secret: hand.secret,
    host: signupConfig.host,
    scheme: signupConfig.scheme,
    trustedProxyHops: signupConfig.trustedProxyHops,
    ...(proxyWatch ? { proxyWatch } : {}),
    ...(staticDir ? { staticDir } : {}),
    ...(version ? { version } : {}),
    logError: () => log('Sign-up could not do that.'),
  });
  return {
    platform,
    signup: {
      host: signupConfig.host,
      app,
      tenantSignIn: hand.tenantSignIn,
      // The server's hourly look removes sign-ups that waited too long for approval.
      housekeeping: () => platformAdmin.expirePending(null),
    },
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
  /** With rotate-key: the NAME of the variable holding the current platform key. Default: the platform file's store.keyEnv. */
  oldKeyEnv?: string | undefined;
  /** With rotate-key: the NAME of the variable holding the new platform key. */
  newKeyEnv?: string | undefined;
  /** With rotate-key: do everything, check it, and roll it back. */
  dryRun?: boolean | undefined;
}

const when = (ms: number): string => new Date(ms).toISOString();

export function formatTenants(rows: readonly TenantSummary[]): string[] {
  if (rows.length === 0) return ['No tenants.'];
  const width = Math.max(...rows.map((row) => row.id.length));
  // Only what the record says (no health, no tenant data is read): its name, hosts, where it is kept and whether it has its own store.
  return rows.map((row) => {
    const named = row.name && row.name !== row.id ? `"${row.name}"; ` : '';
    const store = row.storePath !== null ? '; own store' : '; no store';
    const carried =
      row.carryOverUntil !== null
        ? `; earlier sign-in cookie accepted until ${when(row.carryOverUntil)}`
        : '';
    return `${row.id.padEnd(width)}  ${row.status.padEnd(9)}  ${row.hosts.join(',')}  (${named}${row.source}${store}${carried})`;
  });
}

/**
 * `tenants rotate-key`: seals every tenant's data key again under a new platform key, in one
 * transaction, and (unless a dry run) opens each of them again with the new key afterwards. Names
 * of variables only are ever printed.
 */
async function rotatePlatformKey(
  input: TenantsInput,
  platformPath: string,
): Promise<{ out: string[]; err: string[] }> {
  const platform = loadPlatform(platformPath, input.env);
  const config = platform.file.store;
  if (!config) {
    throw new ConfigError(
      'The platform config file sets no store (store.path and store.keyEnv), so there is no platform key to rotate.',
    );
  }
  const oldName = input.oldKeyEnv ?? config.keyEnv;
  const newName = input.newKeyEnv;
  if (!newName)
    throw new UsageError(
      'tenants rotate-key needs --new-key-env: the NAME of the variable that holds the new key.',
    );
  if (oldName === newName) {
    throw new UsageError(
      'The current and the new key must be in different variables: --old-key-env and --new-key-env name the same one.',
    );
  }
  const read = (name: string, what: string): Buffer => {
    try {
      return readKey(input.env[name], name);
    } catch (error) {
      if (error instanceof KeyError) throw new ConfigError(`${error.message} (the ${what} platform key)`);
      throw error;
    }
  };
  const oldKey = read(oldName, 'current');
  const newKey = read(newName, 'new');
  if (oldKey.equals(newKey)) {
    throw new ConfigError(
      `${newName} holds the same key as ${oldName}: a rotation needs a new one ("rangefinder store new-key" prints one).`,
    );
  }
  const dryRun = input.dryRun === true;
  const openWith = (key: Buffer): PlatformStore => {
    try {
      return openPlatformStore({ path: config.path, key });
    } catch (error) {
      if (error instanceof StoreError) {
        throw new ConfigError(`The platform store at ${config.path} cannot be used: ${error.message}`);
      }
      throw error;
    }
  };
  const store = openWith(oldKey);
  let result: KeyRotation;
  try {
    try {
      result = store.rotateKey(newKey, { dryRun });
    } catch (error) {
      if (error instanceof StoreError) throw new ConfigError(`${error.message} Nothing was changed.`);
      throw error;
    }
  } finally {
    store.close();
  }
  const count = `${result.rotated.length} tenant data key${result.rotated.length === 1 ? '' : 's'}`;
  const none =
    result.withoutKey.length > 0
      ? [
          `${result.withoutKey.length} tenant${result.withoutKey.length === 1 ? ' holds' : 's hold'} no data key and ${result.withoutKey.length === 1 ? 'was' : 'were'} left as they are: ${result.withoutKey.join(', ')}.`,
        ]
      : [];
  if (dryRun) {
    return {
      out: [
        `Dry run: ${count} would be sealed again under the key in ${newName}, and each opened again with it. Every one did, and nothing was changed.`,
        ...none,
        `Run it again without --dry-run to do it, with the server stopped.`,
      ],
      err: [],
    };
  }
  // The file as it is now, opened as the next start would open it.
  const problems: string[] = [];
  const after = openWith(newKey);
  try {
    for (const id of result.rotated) {
      try {
        if (after.dataKeyOf(id) === null) problems.push(id);
      } catch {
        problems.push(id);
      }
    }
  } finally {
    after.close();
  }
  let oldStillOpens = false;
  try {
    openPlatformStore({ path: config.path, key: oldKey }).close();
    oldStillOpens = true;
  } catch {
    // Expected: the old key must no longer be the store's.
  }
  if (problems.length > 0 || oldStillOpens) {
    throw new ConfigError(
      `The key was changed, but checking it afterwards failed${problems.length > 0 ? ` for: ${problems.join(', ')}` : ''}${oldStillOpens ? ' (the old key still opens the store)' : ''}. Restore the platform store from the backup made before the rotation and keep the old key.`,
    );
  }
  const auditWarning = await recordRotation(config.path, input.env, result.rotated.length);
  return {
    out: [
      `Sealed ${count} again under the key in ${newName}, in one transaction, and opened each of them again with it. The key in ${oldName} no longer opens the platform store.`,
      ...none,
      ...(existsSync(platformAuditPath(config.path)) && !auditWarning
        ? ['Noted in the platform audit log as "platform.key-rotated".']
        : []),
      `Next: put the new key in ${config.keyEnv}, remove ${newName}, and restart the server. Keep the old key until every backup made before this is gone.`,
    ],
    err: auditWarning ? [auditWarning] : [],
  };
}

/**
 * `tenants rotate-data-key <id>`: changes one tenant's own data key (see `PlatformAdmin.rotateDataKey`).
 * This program cannot stop a running server's requests, so it changes only a tenant that is not
 * active: suspend it first (and a running server lets go of it within a minute), or stop the server.
 * Prints counts and never a key.
 */
async function rotateTenantKey(
  opened: OpenedPlatform,
  input: TenantsInput,
  id: string,
): Promise<{ out: string[]; err: string[] }> {
  const dryRun = input.dryRun === true;
  const { platformAdmin } = adminOf(opened, input.env);
  const user = (input.env.USER ?? input.env.USERNAME ?? '').trim() || 'unknown user';
  const actor = { name: `command line (${user})`, email: 'command-line' };
  let result: DataKeyRotation;
  try {
    result = await platformAdmin.rotateDataKey(actor, id, {
      confirm: id,
      ...(dryRun ? { dryRun: true } : {}),
    });
  } catch (error) {
    if (error instanceof PlatformAdminError) {
      if (error.code === 'audit_failed') {
        return {
          out: [`The data key of "${id}" was changed.`],
          err: [
            'It was done, but the platform audit log could not be written. Note it in your own change record.',
          ],
        };
      }
      throw new ConfigError(
        error.code === 'rotation_failed'
          ? `${error.message} (Nothing was left half done: run it again.)`
          : error.message,
      );
    }
    throw error;
  }
  const counts = `${result.secrets} secret${result.secrets === 1 ? '' : 's'} and ${result.people} personal token${result.people === 1 ? '' : 's'}`;
  const dropped =
    result.peopleDropped > 0
      ? [
          `${result.peopleDropped} personal token${result.peopleDropped === 1 ? ' was' : 's were'} saved in an older way that cannot be moved to a new key: ${dryRun ? 'they would be removed' : 'they were removed'}, and those people connect again.`,
        ]
      : [];
  if (dryRun) {
    return {
      out: [
        result.noStoreFile
          ? `Dry run: the tenant "${id}" has no settings file yet, so there is nothing to seal again. Nothing was changed.`
          : result.alreadySealed
            ? `Dry run: an earlier change of the data key of "${id}" stopped part way. Its settings file is already sealed under the new key; running it again only makes that key current. Nothing was changed.`
            : `Dry run: ${counts} would be sealed again under a new data key, and every one opened with the current key. Nothing was changed.`,
        ...dropped,
      ],
      err: [],
    };
  }
  return {
    out: [
      result.noStoreFile
        ? `The data key of "${id}" is changed. It had no settings file yet, so nothing needed sealing again.`
        : `The data key of "${id}" is changed: ${counts} sealed again under it, in one transaction, and the new key is current.${result.resumed ? ' (An earlier change had stopped part way: this one finished it.)' : ''}`,
      ...dropped,
      ...(result.vacuumed
        ? ['The settings file was rewritten, so that free pages no longer hold the old ciphertext.']
        : [
            'The settings file could not be rewritten (VACUUM): free pages may still hold old ciphertext. Run VACUUM on it later.',
          ]),
      'Noted in the platform audit log as "tenant.key-rotated".',
      'A running server builds the tenant again from the new key on its next request.',
    ],
    err: [],
  };
}

const count = (n: number): string => new Intl.NumberFormat('en').format(n);

/** One line for each tenant: its budgets as used of the limit, and the limits set for it. */
export function formatUsage(view: Awaited<ReturnType<PlatformAdmin['usage']>>): string[] {
  const budget = (use: { used: number; limit: number } | null): string =>
    use ? `${count(use.used)} of ${count(use.limit)}` : 'no limit';
  const lines = view.tenants.map((row) => {
    const own = Object.entries(row.limits)
      .map(([name, value]) => `${name}=${count(value)}`)
      .join(' ');
    return [
      row.id.padEnd(24),
      row.status.padEnd(10),
      `outbound ${budget(row.outbound)}`,
      `models ${budget(row.models)}`,
      own ? `set for this tenant: ${own}` : 'platform limits',
    ].join('  ');
  });
  return [
    ...(lines.length === 0 ? ['No tenants.'] : lines),
    'Outbound calls are counted in an hour, model calls in a day: what the running server last saved (within 30 seconds).',
    'Requests are counted only in the running server: see the Usage page on the platform admin host.',
  ];
}

/** `rangefinder tenants import|list|suspend|resume|rotate-key|rotate-data-key`. Returns lines for stdout and stderr; throws ConfigError. */
export async function tenantsCommand(input: TenantsInput): Promise<{ out: string[]; err: string[] }> {
  const { sub, rest } = input;
  if (
    sub !== 'import' &&
    sub !== 'list' &&
    sub !== 'suspend' &&
    sub !== 'resume' &&
    sub !== 'approve' &&
    sub !== 'reject' &&
    sub !== 'expire' &&
    sub !== 'usage' &&
    sub !== 'rotate-key' &&
    sub !== 'rotate-data-key'
  ) {
    throw new UsageError(
      sub
        ? `Unknown tenants command: ${sub}`
        : 'tenants needs a sub-command: import, list, suspend, resume, approve, reject, expire, usage, rotate-key or rotate-data-key.',
    );
  }
  if (!input.platformPath) {
    throw new ConfigError('No platform config given: use --platform or RANGEFINDER_PLATFORM.');
  }
  if (sub === 'rotate-key') {
    if (rest.length > 0) throw new UsageError('tenants rotate-key takes no argument.');
    return await rotatePlatformKey(input, input.platformPath);
  }
  if (sub === 'rotate-data-key') {
    const [id, ...extra] = rest;
    if (!id || extra.length > 0) throw new UsageError('tenants rotate-data-key needs exactly one tenant id.');
    const opened = openPlatform(input.platformPath, input.env, 'needed');
    try {
      return await rotateTenantKey(opened, input, id);
    } finally {
      opened.close();
    }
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
  if (sub === 'usage') {
    if (rest.length > 0) throw new UsageError('tenants usage takes no argument.');
    const opened = openPlatform(input.platformPath, input.env, 'needed');
    try {
      // The limits as the file sets them, with what a platform admin set for single tenants and what
      // the running server last saved of its budgets. Requests are counted in the server and are not saved.
      const limits = platformLimitsFromFile(opened.platform.file.limits, undefined, {
        unsafeAllowPrivateTenantUrls: opened.platform.file.unsafeAllowPrivateTenantUrls,
      });
      if (limits && opened.store) limits.restoreFrom(opened.store);
      const { platformAdmin } = adminOf(opened, input.env, limits);
      return { out: formatUsage(await platformAdmin.usage()), err: [] };
    } finally {
      opened.close();
    }
  }
  if (sub === 'expire') {
    if (rest.length > 0) throw new UsageError('tenants expire takes no argument.');
    const opened = openPlatform(input.platformPath, input.env, 'needed');
    try {
      const { platformAdmin, mail } = adminOf(opened, input.env);
      try {
        const { expired } = await platformAdmin.expirePending({
          name: 'Command line',
          email: 'command-line',
        });
        await mail.idle();
        return {
          out: [
            expired.length === 0
              ? 'No waiting sign-up has expired.'
              : `${expired.length} expired sign-up${expired.length === 1 ? '' : 's'} removed: ${expired.join(', ')}. Their addresses are free again.`,
          ],
          err: [],
        };
      } catch (error) {
        if (error instanceof PlatformAdminError) throw new ConfigError(error.message);
        throw error;
      }
    } finally {
      opened.close();
    }
  }
  if (sub === 'approve' || sub === 'reject') {
    const [id, ...extra] = rest;
    if (!id || extra.length > 0) throw new UsageError(`tenants ${sub} needs exactly one tenant id.`);
    const opened = openPlatform(input.platformPath, input.env, 'needed');
    try {
      const { platformAdmin, mail } = adminOf(opened, input.env);
      const actor = { name: 'Command line', email: 'command-line' };
      try {
        if (sub === 'approve') {
          await platformAdmin.approve(actor, id);
          await mail.idle();
          return {
            out: [
              `The tenant "${id}" is approved: it answers from now on. A running server sees this on the next request.`,
            ],
            err: [],
          };
        }
        await platformAdmin.reject(actor, id);
        await mail.idle();
        return { out: [`The tenant "${id}" is rejected and removed. Its address is free again.`], err: [] };
      } catch (error) {
        if (error instanceof PlatformAdminError) throw new ConfigError(error.message);
        throw error;
      }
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
    const fileStore = fileStoreOf(config.store);
    const out = [
      `Imported the tenant "${result.tenant.id}" for ${result.tenant.hosts.join(', ')}.`,
      fileStore
        ? result.keyFrom === 'environment'
          ? `Its store ${fileStore.path} is kept; its key was read from ${fileStore.keyEnv}, checked against the file and sealed under the platform key. ${fileStore.keyEnv} is no longer needed for it.`
          : `Its store ${fileStore.path} will be made when it first answers, under a new key sealed under the platform key.`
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
    storePath: fileStoreOf(one.config.store)?.path ?? null,
    carryOverUntil: null,
    requestedBy: null,
    pendingSince: null,
  }));
}

/** A command used wrongly: the caller prints the usage and exits 2. */
export class UsageError extends Error {}
