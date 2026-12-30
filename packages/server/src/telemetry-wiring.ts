import type { PlatformLimits, TelemetryHub, TenantRegistry } from '@rangefinder-dev/compose';
import { setConsoleTap } from '@rangefinder-dev/ports';

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

/**
 * What a console line comes to as a log record: a line the server wrote in its own words as it is
 * (the hub cleans it), and an error object as its class and code alone, never its message (a message
 * can carry text from a tracker, an address or a name).
 */
export function logRecordOf(args: readonly unknown[]): { body: string; type?: string; code?: string } {
  const first = args[0];
  if (typeof first === 'string') return { body: first.slice(0, 500) };
  if (first instanceof Error) {
    const type = ERROR_NAME.test(first.name) ? first.name : 'Error';
    const raw = (first as { code?: unknown }).code;
    const code = typeof raw === 'string' && ERROR_NAME.test(raw) ? raw : undefined;
    return { body: code ? `${type} (${code})` : type, type, ...(code ? { code } : {}) };
  }
  return { body: 'An error was logged.' };
}

const TROUBLE = /could not|cannot|can't|failed|stopped|refused|unavailable/i;

export interface AttachedTelemetry {
  /** The server's own line logger, which also tells telemetry. */
  log: ((line: string) => void) | undefined;
  /** Stops listening and sends what is held (within the exporter's own deadline). */
  close(): Promise<void>;
}

/**
 * Connects a running server to its telemetry hub: the console lines and the server's own log lines
 * become log records, the tenants gauge is kept up to date, the limits report what they refuse, and
 * the hub starts. `close` flushes and stops it. Nothing here can fail the server.
 */
export function attachTelemetry(
  hub: TelemetryHub,
  options: {
    log?: ((line: string) => void) | undefined;
    registry?: TenantRegistry | undefined;
    limits?: PlatformLimits | undefined;
  },
): AttachedTelemetry {
  setConsoleTap((level, args, tenantId) => {
    const { body, type, code } = logRecordOf(args);
    hub.forTenant(tenantId).log(level === 'warn' ? 'warn' : 'error', body, {
      ...(type ? { 'error.type': type } : {}),
      ...(code ? { 'rangefinder.code': code } : {}),
    });
  });
  const { limits, registry } = options;
  if (limits) {
    limits.onRefused = (what, tenantId) => {
      const attrs = { 'rangefinder.limit': what };
      (tenantId ? hub.forTenant(tenantId) : hub.platform).count('rangefinder.limit.hits', 1, attrs);
    };
  }
  if (registry) {
    let counts = { total: 0, active: 0, suspended: 0, pending: 0 };
    hub.addCollector(() => {
      for (const [status, n] of Object.entries(counts)) {
        hub.platform.gauge('rangefinder.tenants', n, { 'rangefinder.tenant.status': status });
      }
      void Promise.resolve(registry.list())
        .then((tenants) => {
          counts = { total: tenants.length, active: 0, suspended: 0, pending: 0 };
          for (const tenant of tenants) {
            if (tenant.status === 'active') counts.active += 1;
            else if (tenant.status === 'suspended') counts.suspended += 1;
            else counts.pending += 1;
          }
        })
        .catch(() => undefined);
    });
  }
  hub.start();
  const log = options.log;
  return {
    log: log
      ? (line) => {
          log(line);
          hub.platform.log(TROUBLE.test(line) ? 'warn' : 'info', line);
        }
      : undefined,
    close: async () => {
      setConsoleTap(null);
      if (limits) limits.onRefused = undefined;
      await hub.shutdown();
    },
  };
}
