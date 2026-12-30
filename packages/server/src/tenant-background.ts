import type { Tenant } from '@rangefinder-dev/compose';
import { runInTenant, tenantLogger } from '@rangefinder-dev/ports';
import { startDocumentSchedule, startSchedule } from './schedule.js';
import type { TenantBackground } from './tenants.js';

export interface ScheduleBackgroundOptions {
  /** Where a line goes. Each one is given the tenant's id first (the default tenant's lines are unchanged). */
  log?: (line: string) => void;
  /** Runs `fn` after `ms`; returns a way to cancel. For tests. */
  setTimer?: (fn: () => void, ms: number) => () => void;
}

/**
 * The morning board summary and the scheduled document check, for each tenant, from that tenant's own `Live`: its notifier, its
 * settings as they are when the summary is due, its schedule. Nothing is shared: two tenants have
 * two timers, and one that fails is logged under its own id and does not touch the other.
 */
export function scheduleBackground(options: ScheduleBackgroundOptions = {}): TenantBackground {
  return {
    wanted: (tenant: Tenant) =>
      tenant.config.schedule.boardSummary !== undefined || tenant.config.schedule.documentCheck !== undefined,
    start: (tenant, runtime) => {
      const log = tenantLogger(tenant.id, options.log ?? (() => undefined));
      // Each wake-up runs as this tenant on its own, rather than relying on the timer to carry the scope.
      const inTenant = (fn: () => void) => () => runInTenant(tenant.id, fn);
      const setTimer =
        options.setTimer ??
        ((fn: () => void, ms: number) => {
          const timer = setTimeout(fn, ms);
          // The schedule alone never keeps the process alive.
          timer.unref();
          return () => clearTimeout(timer);
        });
      const timers = {
        log,
        // The settings in use when the summary is due, not when the tenant was built.
        current: () => runtime.live.deps(),
        setTimer: (fn: () => void, ms: number) => setTimer(inTenant(fn), ms),
        ...(runtime.telemetry ? { telemetry: runtime.telemetry } : {}),
      };
      const started = [
        startSchedule(runtime.live.deps(), timers),
        runtime.jobs ? startDocumentSchedule(runtime.live.deps(), runtime.jobs, timers) : null,
      ].filter((one): one is { stop(): void } => one !== null);
      return started.length === 0
        ? null
        : {
            stop() {
              for (const one of started) one.stop();
            },
          };
    },
  };
}
