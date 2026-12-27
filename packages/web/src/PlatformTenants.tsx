import type { PlatformAuditHealth, PlatformHealth, PlatformTenant } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { usePageTitle } from './load';
import { platformApi, whyFailed } from './platform-api';
import { auditHealthWords, healthWords, identityWords, STATUS_WORDS } from './platform-words';
import { type DataColumn, DataTable } from './ui/DataTable';
import { PageHeader } from './ui/PageHeader';

/** The tenants this deployment serves, with how each is running. Nothing of any tenant's work. */
export function PlatformTenantsPage() {
  usePageTitle('Tenants');
  const [tenants, setTenants] = useState<PlatformTenant[] | null>(null);
  const [health, setHealth] = useState<Map<string, PlatformHealth>>(new Map());
  const [notes, setNotes] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [auditHealth, setAuditHealth] = useState<PlatformAuditHealth | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const [list, healths] = await Promise.all([platformApi.tenants(), platformApi.healthAll()]);
      setTenants(list);
      setHealth(new Map(healths.tenants.map((one) => [one.id, one])));
      setAuditHealth(healths.audit);
      setNotes(healths.notes);
      setProblem('');
    } catch (error) {
      setProblem(`The tenants could not be read. ${whyFailed(error)}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const change = async (tenant: PlatformTenant, verb: 'suspend' | 'resume') => {
    if (busy) return;
    setBusy(true);
    setSaid('');
    try {
      await platformApi.act(tenant.id, verb);
      setSaid(
        verb === 'suspend'
          ? `${tenant.name} is suspended: it answers "unavailable" to everyone until it is resumed.`
          : `${tenant.name} is active again.`,
      );
      await load();
    } catch (error) {
      setSaid(`That was not done. ${whyFailed(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const expire = async () => {
    if (busy) return;
    setBusy(true);
    setSaid('');
    try {
      const { expired } = await platformApi.expireSignups();
      setSaid(
        expired.length === 0
          ? 'No waiting sign-up has expired.'
          : `${expired.length} expired sign-up${expired.length === 1 ? '' : 's'} removed. Their addresses can be used again.`,
      );
      await load();
    } catch (error) {
      setSaid(`That was not done. ${whyFailed(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (tenant: PlatformTenant, verb: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(true);
    setSaid('');
    setRejecting(null);
    try {
      if (verb === 'approve') await platformApi.approve(tenant.id);
      else await platformApi.reject(tenant.id);
      setSaid(
        verb === 'approve'
          ? `${tenant.name} is approved and active. Its first admin can sign in now.`
          : `${tenant.name} is rejected and removed. Its address can be used again.`,
      );
      await load();
    } catch (error) {
      setSaid(`That was not done. ${whyFailed(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const waiting = tenants?.filter((one) => one.status === 'pending').length ?? 0;

  const columns: DataColumn<PlatformTenant>[] = [
    {
      key: 'tenant',
      header: 'Tenant',
      render: (tenant) => (
        <>
          <Link to={`/tenants/${encodeURIComponent(tenant.id)}`}>{tenant.name}</Link>
          <br />
          <span className="muted">{tenant.id}</span>
        </>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (tenant) => (
        <>
          {STATUS_WORDS[tenant.status]}
          {tenant.status === 'pending' && tenant.requestedBy && (
            <>
              <br />
              <span className="muted">Asked for by {tenant.requestedBy}</span>
            </>
          )}
        </>
      ),
    },
    {
      key: 'hosts',
      header: 'Host names',
      render: (tenant) => tenant.hosts.map((host) => <div key={host}>{host}</div>),
    },
    {
      key: 'signin',
      header: 'Sign-in and admins',
      render: (tenant) => (
        <>
          {identityWords(tenant.identityKind)}
          <br />
          <span className="muted">
            {tenant.adminCount === null
              ? 'Admins not known'
              : `${tenant.adminCount} ${tenant.adminCount === 1 ? 'admin' : 'admins'}`}
          </span>
        </>
      ),
    },
    {
      key: 'health',
      header: 'How it is running',
      render: (tenant) => (
        <ul className="plain-list">
          {healthWords(health.get(tenant.id)).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (tenant) =>
        tenant.source === 'config file' ? (
          <span className="muted">Set in the platform file</span>
        ) : tenant.status === 'pending' ? (
          rejecting === tenant.id ? (
            <>
              <p>Reject {tenant.name} and remove it?</p>
              <button
                type="button"
                className="button"
                aria-label={`Yes, reject it (${tenant.id})`}
                aria-disabled={busy}
                onClick={() => void decide(tenant, 'reject')}
              >
                Yes, reject it
              </button>{' '}
              <button type="button" className="button" onClick={() => setRejecting(null)}>
                Keep waiting
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button"
                aria-label={`Approve ${tenant.id}`}
                aria-disabled={busy}
                onClick={() => void decide(tenant, 'approve')}
              >
                Approve
              </button>{' '}
              <button
                type="button"
                className="button"
                aria-label={`Reject ${tenant.id}`}
                aria-disabled={busy}
                onClick={() => setRejecting(tenant.id)}
              >
                Reject
              </button>
            </>
          )
        ) : tenant.status === 'active' ? (
          <button
            type="button"
            className="button"
            aria-label={`Suspend ${tenant.id}`}
            aria-disabled={busy}
            onClick={() => void change(tenant, 'suspend')}
          >
            Suspend
          </button>
        ) : tenant.status === 'suspended' ? (
          <button
            type="button"
            className="button"
            aria-label={`Resume ${tenant.id}`}
            aria-disabled={busy}
            onClick={() => void change(tenant, 'resume')}
          >
            Resume
          </button>
        ) : (
          <Link to={`/tenants/${encodeURIComponent(tenant.id)}`}>Restore or purge</Link>
        ),
    },
  ];

  return (
    <section className="page">
      <PageHeader
        title="Tenants"
        actions={
          <Link to="/tenants/new" className="button">
            New tenant
          </Link>
        }
      />
      <p className="muted">
        The organisations this deployment serves. You can make, change, suspend and delete tenants here. You
        cannot see anything of their work, settings or secrets.
      </p>
      <div role="status">{said && <p>{said}</p>}</div>
      {waiting > 0 && (
        <>
          <p>
            {waiting} sign-up{waiting === 1 ? ' is' : 's are'} waiting for you to approve or reject.
          </p>
          <p className="muted">
            A sign-up that waits longer than the limit set for this deployment is removed on its own, about
            once an hour.{' '}
            <button type="button" aria-disabled={busy} onClick={() => void expire()}>
              Remove expired sign-ups
            </button>
          </p>
        </>
      )}
      {notes.length > 0 && (
        <div role="status" aria-label="Deployment health">
          {notes.map((note) => (
            <p key={note} className="field-error">
              {note}
            </p>
          ))}
        </div>
      )}
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      {tenants === null && !problem && (
        <p className="muted" role="status">
          Loading tenants
        </p>
      )}
      {tenants && (
        <DataTable
          caption="Tenants"
          columns={columns}
          rows={tenants}
          rowKey={(tenant) => tenant.id}
          empty="No tenants yet. Use New tenant to make the first."
        />
      )}
      {tenants && (
        <section aria-labelledby="platform-health-heading">
          <h2 id="platform-health-heading">Health</h2>
          <p>
            Audit log: {auditHealthWords(auditHealth)} <Link to="/audit">Open the audit log</Link>
          </p>
        </section>
      )}
    </section>
  );
}
