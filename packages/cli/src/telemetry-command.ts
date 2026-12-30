import {
  ConfigError,
  composeLive,
  loadPlatform,
  OtlpExporter,
  type PlatformTelemetryFile,
  parseHeaderText,
  plainExporterFetch,
  type RangefinderConfig,
  resolveExporter,
  TENANT_HEADERS_SECRET,
  type TelemetryFile,
  tenantEndpointProblem,
} from '@rangefinder-dev/compose';
import { openPlatformStore, readKey, StoreError } from '@rangefinder-dev/store';
import { openPlatform } from './tenants-command.js';

type Env = Record<string, string | undefined>;

export class TelemetryUsageError extends Error {}

export interface TelemetryInput {
  sub: string | undefined;
  /** The loaded single-tenant config, when no platform file was given. */
  config: RangefinderConfig | null;
  platformPath: string | undefined;
  /** With the platform file: send the test for this tenant's own exporter (its setting and its vault secret), not the platform's. */
  tenantId?: string | undefined;
  env: Env;
  /** For tests: stands in for the network. */
  fetch?: typeof fetch;
  json?: boolean;
}

export interface TelemetryResult {
  out: string[];
  err: string[];
  /** True when a test send did not come to "ok": the command then exits with the "unavailable" code. */
  failed: boolean;
}

function configProblems(file: TelemetryFile | undefined, setting: string, env: Env): string[] {
  if (!file) return [`${setting} is not set.`];
  const problems: string[] = [];
  if (!file.enabled) problems.push(`${setting}.enabled is not true: nothing is sent.`);
  const resolved = resolveExporter(file, env);
  if (!resolved.ok) problems.push(resolved.reason);
  return problems;
}

/**
 * `rangefinder telemetry test`: sends ONE test metric (`rangefinder.telemetry.test`) to the collector
 * the file names, and says in a fixed word how it went. It is the only way to find out that the
 * address and the headers work (a collector cannot be asked without sending something), and it runs
 * only when somebody runs it. Nothing on a schedule, in a page or in a check ever calls it. It prints
 * neither the headers nor the path of the address, only the host.
 *
 * `rangefinder telemetry status`: what is set, and for a platform file what its store recorded.
 */
export async function telemetryCommand(input: TelemetryInput): Promise<TelemetryResult> {
  if (input.sub !== 'test' && input.sub !== 'status') {
    throw new TelemetryUsageError('telemetry has two sub-commands: test and status.');
  }
  if (input.tenantId !== undefined) return tenantTest(input);
  let file: TelemetryFile | PlatformTelemetryFile | undefined;
  let setting: string;
  let storeRows: ReturnType<ReturnType<typeof openPlatformStore>['telemetryExporters']> | null = null;
  if (input.platformPath) {
    const platform = loadPlatform(input.platformPath, input.env);
    file = platform.file.telemetry;
    setting = 'platform.telemetry';
    const storeConfig = platform.file.store;
    if (input.sub === 'status' && storeConfig) {
      try {
        const text = input.env[storeConfig.keyEnv];
        const store = openPlatformStore({
          path: storeConfig.path,
          key: text && text.trim() !== '' ? readKey(text, storeConfig.keyEnv) : null,
        });
        try {
          storeRows = store.telemetryExporters();
        } finally {
          store.close();
        }
      } catch (error) {
        if (!(error instanceof StoreError)) throw error;
        storeRows = null;
      }
    }
  } else {
    file = input.config?.telemetry;
    setting = 'telemetry';
  }

  if (input.sub === 'status') {
    const out: string[] = [];
    const problems = configProblems(file, setting, input.env);
    if (!file) out.push(`${setting} is not set: Rangefinder sends no telemetry.`);
    else {
      const resolved = resolveExporter(file, input.env);
      out.push(
        `${setting}: ${file.enabled ? 'on' : 'off'}, collector ${resolved.host}, sampling ${file.sampling}, signals ${(['metrics', 'traces', 'logs'] as const).filter((name) => file?.signals[name]).join(', ') || 'none'}.`,
      );
      if (file && 'tenantExportersAllowed' in file) {
        out.push(`Tenants may send their own telemetry: ${file.tenantExportersAllowed ? 'yes' : 'no'}.`);
      }
      for (const problem of problems) out.push(`Problem: ${problem}`);
    }
    if (storeRows) {
      if (storeRows.length === 0) out.push('The platform store has no record of an exporter yet.');
      for (const row of storeRows) {
        out.push(
          `${row.id} (${row.kind}): ${row.enabled ? 'on' : 'off'}${row.suspended ? ', suspended by a platform admin' : ''}, ${row.endpointHost}, sent ${row.sent}, dropped ${row.dropped}, failed ${row.failed}, last ${row.lastStatus}${row.lastAt ? ` at ${row.lastAt}` : ''}.`,
        );
      }
    } else if (input.platformPath) {
      out.push('No record is read: the platform file sets no store, or it has not been made yet.');
    } else {
      out.push(
        'A single-tenant server keeps no record: the Setup check of the running server shows the last send.',
      );
    }
    return { out, err: [], failed: false };
  }

  if (!file) throw new ConfigError(`${setting} is not set. See docs/telemetry.md.`);
  const resolved = resolveExporter(file, input.env);
  if (!resolved.ok) throw new ConfigError(`${setting} cannot be used: ${resolved.reason}`);
  const exporter = new OtlpExporter({
    endpoint: resolved.settings.endpoint,
    headers: resolved.settings.headers,
    resource: { serviceName: resolved.settings.serviceName, serviceVersion: 'test', instanceId: 'test' },
    // Only the one metric: whatever the file asks for, a test sends nothing else.
    signals: { metrics: true, traces: false, logs: false },
    sampling: 0,
    exportIntervalMs: 60_000,
    limits: { ...resolved.settings.limits, shutdownMs: 10_000 },
    fetch: input.fetch ?? fetch,
    platform: true,
  });
  exporter.count('rangefinder.telemetry.test', 1);
  await exporter.flush();
  const status = exporter.stats().lastStatus;
  if (status === 'ok') {
    return {
      out: [
        `The test metric was sent to ${resolved.host} and the collector took it (ok). That does not show that it reached a dashboard.`,
      ],
      err: [],
      failed: false,
    };
  }
  return {
    out: [],
    err: [
      `The test metric was not taken by ${resolved.host}: ${status}. See docs/telemetry.md for what each word means.`,
    ],
    failed: true,
  };
}

/**
 * `rangefinder telemetry test --platform F --tenant ID`: the same one test metric, for one tenant's own
 * exporter: its `tenantTelemetry` setting, its vault secret TELEMETRY_HEADERS, and the guarded fetch
 * (the deny list) the server uses for it. Prints the host and a fixed word, never the headers.
 */
async function tenantTest(input: TelemetryInput): Promise<TelemetryResult> {
  if (input.sub !== 'test') throw new TelemetryUsageError('--tenant works with telemetry test.');
  if (!input.platformPath)
    throw new TelemetryUsageError('--tenant needs --platform (a tenant lives in a platform file).');
  const id = input.tenantId ?? '';
  const opened = openPlatform(input.platformPath, input.env, 'needed');
  try {
    const tenant = (await opened.registry.list()).find((one) => one.id === id);
    if (!tenant) throw new ConfigError(`There is no tenant "${id}" in this platform.`);
    const file = opened.platform.file.telemetry;
    if (!file?.tenantExportersAllowed) {
      throw new ConfigError(
        'platform.telemetry.tenantExportersAllowed is not true: no tenant sends its own telemetry.',
      );
    }
    const live = composeLive(tenant.config, tenant.env, { tenant: id });
    try {
      const value = live.settings().config.tenantTelemetry ?? null;
      if (!value) throw new ConfigError(`The tenant "${id}" sets no telemetry destination of its own.`);
      const problem = tenantEndpointProblem(value.endpoint);
      if (problem) throw new ConfigError(`The tenant's endpoint ${problem}.`);
      const host = new URL(value.endpoint).host;
      if (
        file.tenantAllowedHosts.length > 0 &&
        !file.tenantAllowedHosts.includes(new URL(value.endpoint).hostname)
      ) {
        throw new ConfigError(
          `The host ${host} is not one the platform allows (platform.telemetry.tenantAllowedHosts).`,
        );
      }
      let headers: Record<string, string> = {};
      if (value.headers) {
        const text = live.store?.hasKey
          ? live.store.vault.reveal(TENANT_HEADERS_SECRET, 'telemetry-headers')
          : null;
        if (text === null) {
          throw new ConfigError(
            `The secret ${TENANT_HEADERS_SECRET} is not in the tenant's vault for sending telemetry.`,
          );
        }
        headers = parseHeaderText(text);
      }
      const exporter = new OtlpExporter({
        endpoint: value.endpoint,
        headers,
        resource: { serviceName: file.serviceName, serviceVersion: 'test', instanceId: 'test' },
        signals: { metrics: true, traces: false, logs: false },
        sampling: 0,
        exportIntervalMs: 60_000,
        limits: { shutdownMs: 10_000 },
        fetch: input.fetch ?? plainExporterFetch(id),
        platform: false,
      });
      exporter.count('rangefinder.telemetry.test', 1);
      await exporter.flush();
      const status = exporter.stats().lastStatus;
      return status === 'ok'
        ? {
            out: [`The test metric was sent to ${host} for tenant ${id} and the collector took it (ok).`],
            err: [],
            failed: false,
          }
        : {
            out: [],
            err: [
              `The test metric was not taken by ${host}: ${status}. See docs/telemetry.md for what each word means.`,
            ],
            failed: true,
          };
    } finally {
      live.store?.close?.();
    }
  } finally {
    opened.close();
  }
}
