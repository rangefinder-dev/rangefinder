import type { PlatformStore, TelemetryStatusWord } from '@rangefinder-dev/store';
import { type ExporterStats, endpointHost } from '@rangefinder-dev/telemetry';
import type { ExporterResolution, TelemetryFile } from './telemetry.js';

type Recorded = Pick<PlatformStore, 'setTelemetryExporter' | 'addTelemetryCounters'>;

/**
 * Keeps the platform store's record of the exporters up to date (docs/design/telemetry.md): how each
 * is set (the host only, never the path or a header) and, as exports happen, what was sent, dropped
 * and failed, and what the last send came to in one fixed word. The exporter's own counters start from
 * zero in each process, so what is added is the change since this was last told. Never throws.
 */
export function telemetryRecorder(store: Recorded | null, now: () => Date = () => new Date()) {
  const seen = new Map<
    string,
    { sent: number; dropped: number; failed: number; attributesDropped: number }
  >();
  return {
    /** Records how the platform's own exporter is set by the file: on, or why not, and since when it was this. */
    declarePlatform(file: TelemetryFile | undefined, resolution: ExporterResolution | null): void {
      if (!store || !file) return;
      try {
        store.setTelemetryExporter({
          id: 'platform',
          kind: 'platform',
          enabled: file.enabled && resolution?.ok === true,
          endpointHost: resolution?.host ?? endpointHost(file.endpoint),
          sampling: file.sampling,
          signals: file.signals,
          setBy: 'config file',
          setAt: now().toISOString(),
        });
      } catch {
        // The record failing never stops the server.
      }
    },
    onStats(id: string, _kind: 'platform' | 'tenant', stats: ExporterStats): void {
      if (!store) return;
      try {
        const before = seen.get(id) ?? { sent: 0, dropped: 0, failed: 0, attributesDropped: 0 };
        const delta = {
          sent: stats.sent - before.sent,
          dropped: stats.dropped - before.dropped,
          failed: stats.failed - before.failed,
          attributesDropped: stats.attributesDropped - before.attributesDropped,
        };
        seen.set(id, {
          sent: stats.sent,
          dropped: stats.dropped,
          failed: stats.failed,
          attributesDropped: stats.attributesDropped,
        });
        store.addTelemetryCounters(id, {
          ...delta,
          lastStatus: stats.lastStatus as TelemetryStatusWord,
          lastAt: stats.lastAt,
        });
      } catch {
        // The record failing never stops the server.
      }
    },
  };
}
