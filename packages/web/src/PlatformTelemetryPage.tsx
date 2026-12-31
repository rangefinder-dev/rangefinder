import type { PlatformTelemetryExporter, PlatformTelemetryResponse } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { usePageTitle } from './load';
import { platformApi, whyFailed } from './platform-api';
import { type DataColumn, DataTable } from './ui/DataTable';
import { PageHeader } from './ui/PageHeader';

const NUMBER = new Intl.NumberFormat('en', { useGrouping: true });

/** What each fixed word the exporter records means, for a person. */
export const TELEMETRY_STATUS_WORDS: Record<PlatformTelemetryExporter['lastStatus'], string> = {
  ok: 'The collector took it',
  partial: 'The collector took some of it and refused the rest',
  rejected: 'The collector refused it (check the headers and the address)',
  'server-error': 'The collector had an error',
  unreachable: 'The collector could not be reached',
  timeout: 'The collector did not answer in time',
  refused: 'Not sent: the address was refused or it redirected',
  'not-sent': 'Nothing has been sent yet',
};

const signalsWords = (signals: PlatformTelemetryExporter['signals']): string =>
  (['metrics', 'traces', 'logs'] as const).filter((name) => signals[name]).join(', ') || 'none';

/**
 * Where Rangefinder's own telemetry goes: the platform's exporter and, where tenants may send their
 * own, each one's, with what was sent, dropped and failed. A host and counters and fixed words:
 * never an address with a path, a header or anything of a tenant's work.
 */
export function PlatformTelemetryPage() {
  usePageTitle('Telemetry');
  const [view, setView] = useState<PlatformTelemetryResponse | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await platformApi.telemetry());
      setProblem('');
    } catch (error) {
      setProblem(`The telemetry could not be read. ${whyFailed(error)}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (row: PlatformTelemetryExporter) => {
    try {
      setView(await platformApi.setExporterSuspended(row.id, !row.suspended));
      setProblem('');
    } catch (error) {
      setProblem(`The exporter could not be ${row.suspended ? 'let go' : 'stopped'}. ${whyFailed(error)}`);
    }
  };

  const columns: DataColumn<PlatformTelemetryExporter>[] = [
    {
      key: 'exporter',
      header: 'Exporter',
      render: (row) => (
        <>
          {row.kind === 'platform' ? 'The platform' : `Tenant ${row.id}`}
          <br />
          <span className="muted">
            {row.enabled ? 'On' : 'Off'}
            {row.suspended ? `, stopped by ${row.suspendedBy ?? 'a platform admin'}` : ''}
          </span>
        </>
      ),
    },
    {
      key: 'where',
      header: 'Goes to',
      render: (row) => (
        <>
          {row.endpointHost}
          <br />
          <span className="muted">
            {signalsWords(row.signals)}; traces sampled {Math.round(row.sampling * 100)}%
          </span>
        </>
      ),
    },
    {
      key: 'set',
      header: 'Set by',
      render: (row) => (
        <>
          {row.setBy}
          <br />
          <span className="muted">{row.setAt}</span>
        </>
      ),
    },
    {
      key: 'counts',
      header: 'Sent, dropped, failed',
      render: (row) => (
        <>
          {NUMBER.format(row.sent)} sent, {NUMBER.format(row.dropped)} dropped, {NUMBER.format(row.failed)}{' '}
          failed
          {row.attributesDropped > 0 && (
            <>
              <br />
              <span className="muted">
                {NUMBER.format(row.attributesDropped)} values left out as not allowed
              </span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'switch',
      header: 'Stop',
      render: (row) =>
        row.kind === 'platform' ? (
          <span className="muted">Set in the platform file</span>
        ) : (
          <button
            type="button"
            className="button"
            aria-label={`${row.suspended ? 'Let go again' : 'Stop'} the exporter of ${row.id}`}
            onClick={() => void toggle(row)}
          >
            {row.suspended ? 'Let go again' : 'Stop it'}
          </button>
        ),
    },
    {
      key: 'last',
      header: 'Last send',
      render: (row) => (
        <>
          {TELEMETRY_STATUS_WORDS[row.lastStatus]}
          {row.lastAt && (
            <>
              <br />
              <span className="muted">{row.lastAt}</span>
            </>
          )}
        </>
      ),
    },
  ];

  return (
    <section className="page">
      <PageHeader
        title="Telemetry"
        actions={
          <button type="button" className="button" onClick={() => void load()}>
            Refresh
          </button>
        }
      />
      {problem && (
        <p role="alert" className="notice notice-warning">
          {problem}
        </p>
      )}
      {view && (
        <>
          <p className="muted">
            This is Rangefinder's own metrics, traces and logs, sent to an OpenTelemetry collector. It is not
            the Prometheus and Grafana reading under Operate. The platform's exporter always gets the
            platform's and every tenant's metrics, with the tenant's id. Counters are kept across restarts and
            updated each time an export is made.
          </p>
          <p>
            {view.platformConfigured
              ? "The platform's exporter is set in the platform file."
              : "The platform file sets no exporter (platform.telemetry), so the platform's own telemetry goes nowhere."}{' '}
            Tenants may point their own at a collector: {view.tenantExportersAllowed ? 'yes' : 'no'}.
          </p>
          <DataTable
            caption="Exporters and how sending is going"
            columns={columns}
            rows={view.exporters}
            rowKey={(row) => row.id}
            empty="No exporter has been recorded yet."
          />
        </>
      )}
    </section>
  );
}
