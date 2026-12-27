import type { PlatformAuditEntrySchema, PlatformAuditHealth } from '@rangefinder-dev/core/model';
import { useEffect, useId, useState } from 'react';
import type { z } from 'zod';
import { usePageTitle } from './load';
import { platformApi, whyFailed } from './platform-api';
import { AUDIT_ACTION_CHOICES, actionWords, auditHealthWords } from './platform-words';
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

/** What the platform admins did, newest first, a page at a time. Holds ids and counts only, never a tenant's content. */
export function PlatformAuditPage() {
  usePageTitle('Audit log');
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [problem, setProblem] = useState('');
  const [more, setMore] = useState(false);
  const [tenant, setTenant] = useState('');
  const [action, setAction] = useState('');
  const [shown, setShown] = useState({ tenant: '', action: '' });
  const [health, setHealth] = useState<PlatformAuditHealth | undefined>(undefined);
  const filterId = useId();
  const actionId = useId();

  useEffect(() => {
    let current = true;
    setEntries(null);
    setNext(null);
    setProblem('');
    platformApi.auditPage({ tenant: shown.tenant, action: shown.action }).then(
      (page) => {
        if (!current) return;
        setEntries(page.entries);
        setNext(page.nextCursor);
      },
      (error: unknown) => {
        if (current) setProblem(`The audit log could not be read. ${whyFailed(error)}`);
      },
    );
    return () => {
      current = false;
    };
  }, [shown]);

  useEffect(() => {
    let current = true;
    platformApi.healthAndAudit().then(
      (answer) => {
        if (current) setHealth(answer.audit);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const loadMore = async () => {
    if (next === null || more) return;
    setMore(true);
    try {
      const page = await platformApi.auditPage({ tenant: shown.tenant, action: shown.action, cursor: next });
      setEntries((now) => [...(now ?? []), ...page.entries]);
      setNext(page.nextCursor);
      setProblem('');
    } catch (error) {
      setProblem(`The next page of the audit log could not be read. ${whyFailed(error)}`);
    } finally {
      setMore(false);
    }
  };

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
      <p className="muted">{auditHealthWords(health)}</p>
      <form
        className="toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setShown({ tenant: tenant.trim(), action });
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
        <label htmlFor={actionId}>Kind of act</label>
        <select id={actionId} value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Any</option>
          {AUDIT_ACTION_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.words}
            </option>
          ))}
        </select>
        <button type="submit" className="button">
          Show
        </button>
      </form>
      <p>
        Download everything that matches the choice above (not only the rows shown):{' '}
        <a href={platformApi.auditExportUrl('csv', shown)} download>
          CSV file
        </a>{' '}
        or{' '}
        <a href={platformApi.auditExportUrl('json', shown)} download>
          JSON file
        </a>
        .
      </p>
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
      {entries && (
        <p role="status" className="muted">
          {next === null
            ? `Showing all ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.`
            : `Showing the newest ${entries.length} entries.`}{' '}
          {next !== null && (
            <button type="button" className="button" aria-disabled={more} onClick={() => void loadMore()}>
              {more ? 'Loading older entries' : 'Show older entries'}
            </button>
          )}
        </p>
      )}
    </section>
  );
}
