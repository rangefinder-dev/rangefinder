import { useCallback, useEffect, useId, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { explainRefusal, noteRequest } from './note-api';
import { when } from './SessionsPage';
import { ChangeError, call, whyRefused } from './SettingsPage';
import { SettingsResponseSchema } from './settings-contract';
import { PageHeader } from './ui/PageHeader';

/**
 * For an admin: who did what in this organisation, kept in a chain a person can check (docs/audit-log.md).
 * The list, its filters, the two files, whether the chain holds, how long rows are kept, and where
 * they are sent on. No setting value, no secret and no ticket text is in any of it.
 */

const EntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  action: z.string(),
  by: z.object({ name: z.string(), email: z.string() }),
  target: z.string().nullable(),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  hash: z.string().nullable(),
  prevHash: z.string().nullable(),
  tenant: z.string(),
});
const PageSchema = z.object({
  kept: z.boolean(),
  tenant: z.string(),
  entries: z.array(EntrySchema),
  nextCursor: z.number().nullable(),
});
const ChainSchema = z.object({
  kept: z.boolean(),
  chain: z.object({
    ok: z.boolean(),
    checked: z.number(),
    unchained: z.number(),
    headId: z.number().nullable(),
    headHash: z.string().nullable(),
    anchored: z.boolean(),
    broken: z.object({ id: z.number(), reason: z.string() }).nullable(),
  }),
});
const STREAM_STATES = ['sending', 'off', 'not-allowed', 'host-not-allowed', 'no-secret', 'failing'] as const;
const StatusSchema = z.object({
  kept: z.boolean(),
  tenant: z.string(),
  stats: z.object({
    rows: z.number(),
    oldestAt: z.string().nullable(),
    newestAt: z.string().nullable(),
    headId: z.number().nullable(),
    headHash: z.string().nullable(),
    anchored: z.boolean(),
  }),
  retention: z.object({
    days: z.number(),
    setDays: z.number().nullable(),
    defaultDays: z.number(),
    maxDays: z.number(),
    cappedByPlatform: z.boolean(),
  }),
  stream: z.object({
    setting: z.object({ enabled: z.boolean(), kind: z.literal('webhook'), url: z.string() }).nullable(),
    state: z.enum(STREAM_STATES),
    allowedByPlatform: z.boolean(),
    allowedHosts: z.array(z.string()),
    secret: z.object({ name: z.string(), set: z.boolean() }),
    lastSentId: z.number().nullable(),
    behind: z.number(),
    lastSentAt: z.string().nullable(),
    lastFailure: z.string().nullable(),
  }),
  actions: z.array(z.object({ action: z.string(), group: z.string(), summary: z.string() })),
});
type Entry = z.infer<typeof EntrySchema>;
type Status = z.infer<typeof StatusSchema>;

const SAID: Record<string, string> = {
  bad_filter: 'One of the filters is not valid: check the dates and the person.',
  not_admin: 'Only an admin can read the audit log.',
  no_store: 'This deployment has no store, so no audit log is kept.',
  store_unavailable: 'The store could not be used just now. Try again.',
  cross_site: 'That request came from another site, so it was refused.',
};

const STATE_WORDS: Record<(typeof STREAM_STATES)[number], string> = {
  sending: 'Sending.',
  off: 'Not sending: it is switched off or not set.',
  'not-allowed': 'Not sending: the platform admin has not allowed organisations to send their audit log on.',
  'host-not-allowed':
    'Not sending: the platform admin allows only some hosts, and this one is not among them.',
  'no-secret': 'Not sending: the signing key is not in the vault yet.',
  failing:
    'Trying again: the destination did not accept the last rows. Nothing is lost; they are sent when it does.',
};

const detailText = (entry: Entry): string =>
  Object.entries(entry.detail)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(', ');

interface Filters {
  action: string;
  person: string;
  from: string;
  to: string;
}
const NO_FILTERS: Filters = { action: '', person: '', from: '', to: '' };

function filterParams(filters: Filters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value.trim() !== '') params.set(key, value.trim());
  return params;
}

export function AuditLogPage() {
  usePageTitle('Audit log');
  const [status, setStatus] = useState<Status | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [kept, setKept] = useState(true);
  const [chain, setChain] = useState<z.infer<typeof ChainSchema>['chain'] | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [days, setDays] = useState('');
  const [url, setUrl] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [said, setSaid] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const ids = { action: useId(), person: useId(), from: useId(), to: useId(), days: useId(), url: useId() };

  const loadStatus = useCallback(async () => {
    try {
      const got = await noteRequest('/api/audit-log/status', StatusSchema);
      setStatus(got);
      setDays(got.retention.setDays === null ? '' : String(got.retention.setDays));
      if (got.stream.setting) {
        setUrl(got.stream.setting.url);
        setEnabled(got.stream.setting.enabled);
      }
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    }
  }, []);

  const loadRows = useCallback(async (filters: Filters, cursor: number | null) => {
    const params = filterParams(filters);
    params.set('limit', '50');
    if (cursor !== null) params.set('cursor', String(cursor));
    try {
      const got = await noteRequest(`/api/audit-log?${params.toString()}`, PageSchema);
      setKept(got.kept);
      setEntries((before) => (cursor === null ? got.entries : [...before, ...got.entries]));
      setNext(got.nextCursor);
      setProblem('');
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadRows(NO_FILTERS, null);
  }, [loadStatus, loadRows]);

  const check = async () => {
    setBusy(true);
    try {
      setChain((await noteRequest('/api/audit-log/verify', ChainSchema)).chain);
      setProblem('');
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  const saveRetention = async () => {
    setErrors([]);
    setSaid('');
    try {
      if (days.trim() === '')
        await call('DELETE', '/api/settings/auditLog.retentionDays', SettingsResponseSchema);
      else {
        const value = Number(days);
        if (!Number.isInteger(value)) {
          setErrors(['Days must be a whole number.']);
          return;
        }
        await call('PUT', '/api/settings/auditLog.retentionDays', SettingsResponseSchema, { value });
      }
      setSaid('Saved. Rows older than that are removed within the hour.');
      await loadStatus();
    } catch (error) {
      setErrors(
        error instanceof ChangeError && error.issues.length > 0
          ? error.issues.map((issue) => issue.message)
          : [whyRefused(error)],
      );
    }
  };

  const saveStream = async () => {
    setErrors([]);
    setSaid('');
    try {
      await call('PUT', '/api/settings/auditLog.stream', SettingsResponseSchema, {
        value: { enabled, kind: 'webhook', url: url.trim() },
      });
      setSaid('Saved. Rows from now on are sent; earlier ones are not.');
      await loadStatus();
    } catch (error) {
      setErrors(
        error instanceof ChangeError && error.issues.length > 0
          ? error.issues.map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message}`)
          : [whyRefused(error)],
      );
    }
  };

  const removeStream = async () => {
    setErrors([]);
    try {
      await call('DELETE', '/api/settings/auditLog.stream', SettingsResponseSchema);
      setUrl('');
      setSaid('Taken away. Nothing of the audit log is sent on.');
      await loadStatus();
    } catch (error) {
      setErrors([whyRefused(error)]);
    }
  };

  const exportLink = (format: 'csv' | 'json') => {
    const params = filterParams(applied);
    params.set('format', format);
    return `/api/audit-log/export?${params.toString()}`;
  };

  return (
    <section className="page">
      <PageHeader title="Audit log" />
      <p className="muted">
        Who did what in this organisation: sign-ins, people, settings, secrets and moves. It never holds a
        setting's value, a secret or a ticket's text. Each row is chained to the one before, so a row that was
        changed or taken out of the middle can be found.
      </p>
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
      {!kept && <p className="muted">This deployment has no store, so no audit log is kept.</p>}

      <section className="panel" aria-labelledby="chain-heading">
        <h2 id="chain-heading">Chain</h2>
        {status && (
          <p className="muted">
            {status.stats.rows} rows kept
            {status.stats.oldestAt ? `, from ${when(status.stats.oldestAt)}` : ''}
            {status.stats.anchored ? '. Older rows were removed by retention' : ''}.
          </p>
        )}
        <button type="button" className="button" disabled={busy} onClick={() => void check()}>
          Check now
        </button>
        {chain && (
          <p role="status">
            {chain.ok
              ? `The chain holds: ${chain.checked} rows checked.`
              : `The chain does not hold. The first break is at row ${chain.broken?.id} (${chain.broken?.reason}).`}
            {chain.unchained > 0 ? ` ${chain.unchained} older rows come from before the chain.` : ''}
          </p>
        )}
        <p className="muted">
          A row taken off the end cannot be seen by the check. If you send the log on, compare the newest row
          with what the other side last received.
        </p>
      </section>

      <h2>Rows</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setApplied(draft);
          void loadRows(draft, null);
        }}
      >
        <p>
          <label htmlFor={ids.action}>What happened</label>{' '}
          <select
            id={ids.action}
            value={draft.action}
            onChange={(event) => setDraft({ ...draft, action: event.target.value })}
          >
            <option value="">Anything</option>
            {(status?.actions ?? []).map((one) => (
              <option key={one.action} value={one.action}>
                {one.action}
              </option>
            ))}
          </select>{' '}
          <label htmlFor={ids.person}>Person (email)</label>{' '}
          <input
            id={ids.person}
            type="text"
            value={draft.person}
            onChange={(event) => setDraft({ ...draft, person: event.target.value })}
          />{' '}
          <label htmlFor={ids.from}>From</label>{' '}
          <input
            id={ids.from}
            type="date"
            value={draft.from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />{' '}
          <label htmlFor={ids.to}>To</label>{' '}
          <input
            id={ids.to}
            type="date"
            value={draft.to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />{' '}
          <button type="submit" className="button">
            Show
          </button>
        </p>
      </form>
      <p>
        <a className="button" href={exportLink('csv')} download>
          Download CSV
        </a>{' '}
        <a className="button" href={exportLink('json')} download>
          Download JSON
        </a>{' '}
        <span className="muted">Downloads use the filters above and are themselves noted in the log.</span>
      </p>
      {entries.length === 0 ? (
        <p className="muted">No rows match.</p>
      ) : (
        <table aria-label="Audit log rows">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Who</th>
              <th scope="col">What</th>
              <th scope="col">About</th>
              <th scope="col">Facts</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td>{when(entry.at)}</td>
                <td>
                  {entry.by.name} <span className="muted">{entry.by.email}</span>
                </td>
                <td>{entry.action}</td>
                <td>{entry.target ?? ''}</td>
                <td>{detailText(entry)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {next !== null && (
        <p>
          <button type="button" className="button" onClick={() => void loadRows(applied, next)}>
            Show older
          </button>
        </p>
      )}

      {status && (
        <>
          <section className="panel" aria-labelledby="keep-heading">
            <h2 id="keep-heading">How long rows are kept</h2>
            <p className="muted">
              Rows older than this are removed, and nothing else removes one. Now {status.retention.days}{' '}
              days. The platform's most is {status.retention.maxDays} days
              {status.retention.cappedByPlatform ? ', and it is applying that' : ''}; left empty, it is{' '}
              {status.retention.defaultDays}.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveRetention();
              }}
            >
              <label htmlFor={ids.days}>Days to keep</label>{' '}
              <input
                id={ids.days}
                type="text"
                inputMode="numeric"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />{' '}
              <button type="submit" className="button">
                Save retention
              </button>
            </form>
          </section>

          <section className="panel" aria-labelledby="send-heading">
            <h2 id="send-heading">Send the log on</h2>
            <p className="muted">
              Sends new rows to a webhook of your own, over https, signed with the vault secret{' '}
              {status.stream.secret.name} (set it under Secrets, for "The key that signs what the audit log
              sends"). Rows are kept here too; nothing is lost while the destination is down.
            </p>
            <p>{STATE_WORDS[status.stream.state]}</p>
            {status.stream.allowedHosts.length > 0 && (
              <p className="muted">
                The platform allows these hosts: {status.stream.allowedHosts.join(', ')}.
              </p>
            )}
            {status.stream.setting && (
              <p className="muted">
                {status.stream.behind} rows wait.
                {status.stream.lastSentAt ? ` Last sent ${when(status.stream.lastSentAt)}.` : ''}
              </p>
            )}
            {!status.stream.secret.set && (
              <p className="field-error">The signing key is not in the vault yet.</p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveStream();
              }}
            >
              <p>
                <label htmlFor={ids.url}>Webhook address (https)</label>
                <br />
                <input id={ids.url} type="text" value={url} onChange={(e) => setUrl(e.target.value)} />
              </p>
              <p>
                <label>
                  <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{' '}
                  Send
                </label>
              </p>
              <button type="submit" className="button">
                Save destination
              </button>{' '}
              {status.stream.setting && (
                <button type="button" className="button" onClick={() => void removeStream()}>
                  Take it away
                </button>
              )}
            </form>
          </section>
          {errors.length > 0 && (
            <ul role="alert" className="field-error">
              {errors.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <p role="status" className="muted">
            {said}
          </p>
        </>
      )}
    </section>
  );
}
