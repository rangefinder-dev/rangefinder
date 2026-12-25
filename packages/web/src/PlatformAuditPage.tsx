import type { PlatformAuditEntrySchema } from '@rangefinder-dev/core/model';
import { useEffect, useId, useState } from 'react';
import type { z } from 'zod';
import { usePageTitle } from './load';
import { platformApi, whyFailed } from './platform-api';
import { actionWords } from './platform-words';
import { type DataColumn, DataTable } from './ui/DataTable';
import { PageHeader } from './ui/PageHeader';

type Entry = z.infer<typeof PlatformAuditEntrySchema>;

const detailWords = (detail: Entry['detail']): string =>
  Object.entries(detail)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(', ');

/** An act on the platform itself (a sign-in, a key rotation) names no tenant: say so, never show "null" or a blank. */
export const tenantWords = (tenant: string | null): string =>
  tenant === null || tenant.trim() === '' ? 'Platform (no tenant)' : tenant;

/** What the platform admins did, newest first. Holds ids and counts only, never a tenant's content. */
export function PlatformAuditPage() {
  usePageTitle('Audit log');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [problem, setProblem] = useState('');
  const [tenant, setTenant] = useState('');
  const [shown, setShown] = useState('');
  const filterId = useId();

  useEffect(() => {
    let current = true;
    setEntries(null);
    platformApi.audit(shown === '' ? undefined : shown).then(
      (list) => {
        if (!current) return;
        setEntries(list);
        setProblem('');
      },
      (error: unknown) => {
        if (current) setProblem(`The audit log could not be read. ${whyFailed(error)}`);
      },
    );
    return () => {
      current = false;
    };
  }, [shown]);

  const columns: DataColumn<Entry>[] = [
    { key: 'at', header: 'When (UTC)', render: (entry) => entry.at.replace('T', ' ').slice(0, 19) },
    { key: 'by', header: 'Who', render: (entry) => `${entry.by.name} (${entry.by.email})` },
    { key: 'what', header: 'What', render: (entry) => actionWords(entry.action) },
    { key: 'tenant', header: 'Tenant', render: (entry) => tenantWords(entry.tenant) },
    { key: 'detail', header: 'Details', render: (entry) => detailWords(entry.detail) },
  ];

  return (
    <section className="page">
      <PageHeader title="Audit log" />
      <p className="muted">
        Every act of a platform admin on a tenant, newest first. It holds who, what, when and short facts such
        as how many host names, and nothing of any tenant's work.
      </p>
      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setShown(tenant.trim());
        }}
      >
        <label htmlFor={filterId}>Show only this tenant</label>
        <input
          id={filterId}
          type="text"
          value={tenant}
          autoComplete="off"
          onChange={(e) => setTenant(e.target.value)}
        />
        <button type="submit" className="button">
          Show
        </button>
      </form>
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      {entries === null && !problem && (
        <p className="muted" role="status">
          Loading the audit log
        </p>
      )}
      {entries && (
        <DataTable
          caption="Audit log"
          columns={columns}
          rows={entries}
          rowKey={(entry) => String(entry.id)}
          empty="Nothing has been done yet."
        />
      )}
    </section>
  );
}
