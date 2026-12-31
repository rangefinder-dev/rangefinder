import { AsyncLocalStorage } from 'node:async_hooks';
import { formatLogLine, type LogLevel, logFormatOf } from './log-format.js';

/** The tenant of a deployment that is not multi-tenant, and the one an existing config becomes. */
export const DEFAULT_TENANT_ID = 'default';

const scope = new AsyncLocalStorage<string>();

/**
 * Runs `work` as one tenant. Anything in this process that holds state shared by every request
 * (a queue of writers, say) reads the tenant from here and keeps a separate copy for each, so
 * that two tenants never wait on each other or see each other's entries.
 */
export function runInTenant<T>(tenantId: string, work: () => T): T {
  return scope.run(tenantId, work);
}

/** The tenant the running request belongs to. Outside any request: the default tenant. */
export function currentTenantId(): string {
  return scope.getStore() ?? DEFAULT_TENANT_ID;
}

/**
 * A log line with the running tenant in front of it, so that lines from different tenants can be
 * told apart. The default tenant's line is returned exactly as it was: a deployment with one
 * config file sees no change.
 */
export function tenantLine(line: string, tenantId: string = currentTenantId()): string {
  if (tenantId === DEFAULT_TENANT_ID) return line;
  // Words from a tenant's own tracker or provider must not start a line of their own that reads as
  // another tenant's: a line break (or a Unicode line separator) becomes a space.
  return `[tenant ${tenantId}] ${line.replace(/[\r\n\u2028\u2029]/g, ' ')}`;
}

/** Wraps a line logger so that every line carries the tenant. */
export function tenantLogger(tenantId: string, log: (line: string) => void): (line: string) => void {
  return (line) => log(tenantLine(line, tenantId));
}

type Sink = (...args: unknown[]) => void;

/**
 * Heard by telemetry: each console line the server writes through `tenantConsole`, with the level and
 * the tenant it belongs to. One at a time for the process; null takes it away. A tap that throws is ignored.
 */
type ConsoleTap = (level: 'error' | 'warn', args: readonly unknown[], tenantId: string) => void;
let consoleTap: ConsoleTap | null = null;
export function setConsoleTap(tap: ConsoleTap | null): void {
  consoleTap = tap;
}

/**
 * Writes to the console with the running tenant first. For the default tenant it is the plain
 * console call, with the same arguments. For another tenant the id is added as a leading
 * argument, so an error object is still logged as an object.
 */
export const tenantConsole = {
  error: ((...args: unknown[]) => emit(console.error, args)) as Sink,
  warn: ((...args: unknown[]) => emit(console.warn, args)) as Sink,
};

function emit(sink: Sink, args: unknown[]): void {
  const tenant = currentTenantId();
  const level: LogLevel = sink === console.warn ? 'warn' : 'error';
  if (consoleTap) {
    try {
      consoleTap(level, args, tenant);
    } catch {
      // Telemetry never stops a line from being written.
    }
  }
  const [first, ...rest] = args;
  const format = logFormatOf();
  if (format === 'json') {
    // One object a line: the tenant is a field of its own, and an error is its name and message, never its stack.
    const words = args.map((one) => (one instanceof Error ? `${one.name}: ${one.message}` : String(one)));
    sink(
      formatLogLine(level, words.join(' ').replace(/[\r\n\u2028\u2029]/g, ' '), {
        format,
        ...(tenant === DEFAULT_TENANT_ID ? {} : { tenant }),
      }),
    );
    return;
  }
  if (format === 'text') {
    // The time and the level in front; an error object that follows is still logged as one.
    if (typeof first === 'string') sink(formatLogLine(level, tenantLine(first, tenant), { format }), ...rest);
    else sink(formatLogLine(level, tenantLine('', tenant).trim(), { format }), ...args);
    return;
  }
  if (tenant === DEFAULT_TENANT_ID) sink(...args);
  else if (typeof first === 'string') sink(tenantLine(first, tenant), ...rest);
  else sink(`[tenant ${tenant}]`, ...args);
}
