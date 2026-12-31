import type { PlatformTenantUsage, PlatformUsageResponse } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { usePageTitle } from './load';
import { platformApi, whyFailed } from './platform-api';
import { STATUS_WORDS, spanWords } from './platform-words';
import { type DataColumn, DataTable } from './ui/DataTable';
import { PageHeader } from './ui/PageHeader';

const NUMBER = new Intl.NumberFormat('en', { useGrouping: true });

/** "120 of 2,000 (resets in 3 hours)", or "off" where the platform has no such limit. */
export function budgetWords(use: PlatformTenantUsage['outbound']): string {
  if (!use) return 'No limit on';
  const reset = use.resetInMs === null ? '' : ` (window ends in ${spanWords(use.resetInMs)})`;
  return `${NUMBER.format(use.used)} of ${NUMBER.format(use.limit)}${reset}`;
}

/** What each tenant has used and may use. Numbers only: nothing of a tenant's work. */
export function PlatformUsagePage() {
  usePageTitle('Usage');
  const [usage, setUsage] = useState<PlatformUsageResponse | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(async () => {
    try {
      setUsage(await platformApi.usage());
      setProblem('');
    } catch (error) {
      setProblem(`The usage could not be read. ${whyFailed(error)}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const columns: DataColumn<PlatformTenantUsage>[] = [
    {
      key: 'tenant',
      header: 'Tenant',
      render: (row) => (
        <>
          <Link to={`/tenants/${encodeURIComponent(row.id)}`}>{row.name}</Link>
          <br />
          <span className="muted">
            {row.id}, {STATUS_WORDS[row.status]}
          </span>
        </>
      ),
    },
    {
      key: 'requests',
      header: 'Requests',
      render: (row) => (
        <>
          {NUMBER.format(row.requests.admitted)} let in, {NUMBER.format(row.requests.refused)} turned away
          <br />
          <span className="muted">
            {row.requestsPerMinute === null
              ? 'No limit on'
              : `Limit ${NUMBER.format(row.requestsPerMinute)} a minute`}
            {row.limits.requestsPerMinute !== undefined ? ' (set for this tenant)' : ''}
          </span>
        </>
      ),
    },
    {
      key: 'outbound',
      header: 'Outbound calls, an hour',
      render: (row) => (
        <>
          {budgetWords(row.outbound)}
          {row.limits.outboundPerHour !== undefined && (
            <>
              <br />
              <span className="muted">Set for this tenant</span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'models',
      header: 'Model calls, a day',
      render: (row) => (
        <>
          {budgetWords(row.models)}
          {row.limits.modelCallsPerDay !== undefined && (
            <>
              <br />
              <span className="muted">Set for this tenant</span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'access',
      header: 'Access tokens',
      render: (row) =>
        row.limits.apiTokens === undefined ? 'Off' : `Up to ${NUMBER.format(row.limits.apiTokens)} active`,
    },
    {
      key: 'scim',
      header: 'SCIM',
      render: (row) =>
        row.limits.scimPeople === undefined ? 'Off' : `Up to ${NUMBER.format(row.limits.scimPeople)} people`,
    },
  ];

  return (
    <section className="page">
      <PageHeader
        title="Usage"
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
      {usage && !usage.limitsOn && (
        <p className="muted">
          This server applies no limits, so nothing is counted. Limits are on for a deployment started with
          the platform file unless it says "limits: off".
        </p>
      )}
      {usage && (
        <>
          <p className="muted">
            Requests are counted by the running server since it last started, and are not kept when it
            restarts. Outbound and model calls are the budgets' own windows. Change a tenant's limits on its
            own page.
          </p>
          <DataTable
            caption="Each tenant's use and limits"
            columns={columns}
            rows={usage.tenants}
            rowKey={(row) => row.id}
            empty="No tenants yet."
          />
        </>
      )}
    </section>
  );
}
