import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { ChangeError, call, whyRefused } from './SettingsPage';
import { SettingsResponseSchema } from './settings-contract';
import { type DataColumn, DataTable } from './ui/DataTable';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * SCIM for an admin (docs/scim.md): whether an identity provider may add and remove people here,
 * its tokens (shown once, kept as a hash), what it has sent, and which group names give which role.
 * SCIM never makes anyone an admin, and nothing here moves a ticket.
 */

const TokenSchema = z.object({
  id: z.string(),
  kind: z.enum(['api', 'scim']),
  label: z.string(),
  scopes: z.array(z.string()),
  createdAt: z.string(),
  createdBy: z.string(),
  expiresAt: z.string(),
  firstUsedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  ratePerMinute: z.number(),
  cidrs: z.array(z.string()),
  state: z.enum(['active', 'expired', 'revoked']),
});
type Token = z.infer<typeof TokenSchema>;
const StateSchema = z.object({
  enabled: z.boolean(),
  why: z.string().nullable(),
  endpoint: z.string(),
  tokens: z.array(TokenSchema),
  counts: z.object({ people: z.number(), active: z.number(), inactive: z.number(), groups: z.number() }),
  lastProvisionedAt: z.string().nullable(),
  limits: z.object({
    maxPeople: z.number(),
    maxDays: z.number(),
    defaultRatePerMinute: z.number(),
    maxRatePerMinute: z.number(),
    maxActiveTokens: z.number(),
    activeTokens: z.number(),
  }),
  mapping: z.object({
    memberGroups: z.array(z.string()),
    viewerGroups: z.array(z.string()),
    fromFile: z.object({ memberGroups: z.array(z.string()), viewerGroups: z.array(z.string()) }),
  }),
  groups: z.array(
    z.object({ name: z.string(), role: z.enum(['member', 'viewer', 'none']), members: z.number() }),
  ),
});
type State = z.infer<typeof StateSchema>;
const MadeSchema = z.object({ token: z.string(), view: TokenSchema });

type Sent<T> = { ok: true; data: T } | { ok: false; reason: string };

async function send<T>(
  path: string,
  schema: z.ZodType<T>,
  method: 'GET' | 'POST' | 'DELETE' = 'GET',
  body?: unknown,
): Promise<Sent<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, reason: 'Rangefinder could not be reached.' };
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const { reason } = (answer ?? {}) as { reason?: unknown };
    return {
      ok: false,
      reason: typeof reason === 'string' ? reason.slice(0, 400) : 'That could not be done just now.',
    };
  }
  const parsed = schema.safeParse(answer);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, reason: 'The page and the server are different versions: rebuild, restart and reload.' };
}

const day = (iso: string | null): string =>
  iso === null ? 'never' : `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((one) => one.trim())
    .filter((one) => one !== '');

export function ScimPage() {
  usePageTitle('SCIM');
  const [state, setState] = useState<State | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [made, setMade] = useState<{ token: string; view: Token } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('90');
  const [members, setMembers] = useState('');
  const [viewers, setViewers] = useState('');

  const load = useCallback(async () => {
    const got = await send('/api/scim', StateSchema);
    if (got.ok) {
      setState(got.data);
      setMembers(got.data.mapping.memberGroups.join('\n'));
      setViewers(got.data.mapping.viewerGroups.join('\n'));
      setFailure(null);
    } else setFailure(got.reason);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !state) return;
    const daysNumber = /^[0-9]{1,4}$/.test(days.trim()) ? Number(days.trim()) : Number.NaN;
    if (!Number.isInteger(daysNumber) || daysNumber < 1 || daysNumber > state.limits.maxDays) {
      setFailure(`Say in how many days it expires: from 1 to ${state.limits.maxDays}.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    const got = await send('/api/tokens', MadeSchema, 'POST', {
      kind: 'scim',
      label: label.trim(),
      scopes: ['scim:provision'],
      expiresInDays: daysNumber,
    });
    if (got.ok) {
      setMade(got.data);
      setCopied(false);
      setLabel('');
      await load();
    } else setFailure(got.reason);
    setBusy(false);
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setFailure(null);
    const got = await send(`/api/tokens/${encodeURIComponent(id)}`, z.unknown(), 'DELETE');
    if (!got.ok) setFailure(got.reason);
    setRevoking(null);
    await load();
    setBusy(false);
  };

  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setFailure('The token could not be copied: select it and copy it by hand.');
    }
  };

  const saveMapping = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setSaid('');
    try {
      await call('PUT', '/api/settings/scim.memberGroups', SettingsResponseSchema, { value: lines(members) });
      await call('PUT', '/api/settings/scim.viewerGroups', SettingsResponseSchema, { value: lines(viewers) });
      setSaid('Saved. Roles follow the groups at once.');
      await load();
    } catch (error) {
      setFailure(
        error instanceof ChangeError && error.issues.length > 0
          ? error.issues.map((issue) => issue.message).join(' ')
          : whyRefused(error),
      );
    }
    setBusy(false);
  };

  const columns: DataColumn<Token>[] = [
    {
      key: 'label',
      header: 'Token',
      render: (row) => (
        <>
          {row.label}
          <br />
          <span className="muted">
            {row.id}, made by {row.createdBy}
          </span>
        </>
      ),
    },
    {
      key: 'state',
      header: 'State',
      render: (row) => (
        <>
          {row.state === 'active' ? 'Active' : row.state === 'expired' ? 'Expired' : 'Revoked'}
          <br />
          <span className="muted">
            {row.state === 'revoked' ? `Revoked ${day(row.revokedAt)}` : `Expires ${day(row.expiresAt)}`}
          </span>
        </>
      ),
    },
    { key: 'use', header: 'Last used', render: (row) => day(row.lastUsedAt) },
    {
      key: 'act',
      header: 'Revoke',
      render: (row) =>
        row.state !== 'active' ? null : revoking === row.id ? (
          <>
            <button type="button" className="button" disabled={busy} onClick={() => void revoke(row.id)}>
              Yes, revoke {row.label}
            </button>{' '}
            <button type="button" className="button" onClick={() => setRevoking(null)}>
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button"
            aria-label={`Revoke ${row.label}`}
            onClick={() => setRevoking(row.id)}
          >
            Revoke
          </button>
        ),
    },
  ];

  return (
    <section className="page">
      <PageHeader title="SCIM" />
      <p className="muted">
        SCIM lets your identity provider add and remove people here without anyone clicking. A person who is
        removed there is deactivated here and their sessions end at once; nothing is ever deleted. SCIM never
        makes anyone an admin, and a person has no password here. Setup steps are in the SCIM guide
        (docs/scim.md).
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {said && <p role="status">{said}</p>}
      {made && (
        <div role="status" className="notice notice-warning">
          <p>
            <strong>Copy the token for {made.view.label} now.</strong> It is shown this once and cannot be
            read again.
          </p>
          <p>
            <code data-testid="new-scim-token">{made.token}</code>
          </p>
          <p>
            <button type="button" className="button" onClick={() => void copy(made.token)}>
              {copied ? 'Copied' : 'Copy the token'}
            </button>{' '}
            <button
              type="button"
              className="button"
              onClick={() => {
                setMade(null);
                setCopied(false);
              }}
            >
              I have kept it
            </button>
          </p>
        </div>
      )}
      {state && (
        <Panel title="State">
          <p>
            <strong>{state.enabled ? 'SCIM is on.' : 'SCIM is off.'}</strong>
          </p>
          {!state.enabled && <p className="notice notice-warning">{state.why}</p>}
          <p>
            Point your identity provider at <code>{state.endpoint}</code>
          </p>
          <p>
            {state.counts.people} {state.counts.people === 1 ? 'person' : 'people'} provisioned (
            {state.counts.active} active, {state.counts.inactive} deactivated), {state.counts.groups}{' '}
            {state.counts.groups === 1 ? 'group' : 'groups'}. At most {state.limits.maxPeople} may be active.
          </p>
          <p>Last provisioning: {day(state.lastProvisionedAt)}.</p>
        </Panel>
      )}
      {state?.enabled && (
        <Panel title="Make a SCIM token">
          <form onSubmit={(event) => void make(event)} noValidate>
            <FormField label="Label (which identity provider it is for)">
              <input
                type="text"
                value={label}
                maxLength={80}
                onChange={(event) => setLabel(event.target.value)}
              />
            </FormField>
            <FormField label={`Expires in (days, 1 to ${state.limits.maxDays})`}>
              <input
                type="text"
                inputMode="numeric"
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </FormField>
            <p className="muted">
              {state.limits.activeTokens} of {state.limits.maxActiveTokens} active SCIM tokens in use. A SCIM
              token works for SCIM only, and a read token never works here.
            </p>
            <p>
              <button type="submit" className="button" aria-disabled={busy}>
                Make the token
              </button>
            </p>
          </form>
        </Panel>
      )}
      {state && (
        <DataTable
          caption="SCIM tokens"
          columns={columns}
          rows={state.tokens}
          rowKey={(row) => row.id}
          empty="No SCIM tokens yet."
        />
      )}
      {state && (
        <Panel title="Which groups give which role">
          <p className="muted">
            One group name a line, spelled exactly as your identity provider sends it. A group named nowhere
            gives nothing. A person in a member group and a viewer group is a member. There is no admin list:
            admins stay in the config file.
          </p>
          <form onSubmit={(event) => void saveMapping(event)} noValidate>
            <FormField label="Groups whose people are members">
              <textarea rows={4} value={members} onChange={(event) => setMembers(event.target.value)} />
            </FormField>
            <FormField label="Groups whose people can only look">
              <textarea rows={4} value={viewers} onChange={(event) => setViewers(event.target.value)} />
            </FormField>
            {(state.mapping.fromFile.memberGroups.length > 0 ||
              state.mapping.fromFile.viewerGroups.length > 0) && (
              <p className="muted">
                The config file adds member groups [{state.mapping.fromFile.memberGroups.join(', ')}] and
                viewer groups [{state.mapping.fromFile.viewerGroups.join(', ')}].
              </p>
            )}
            <p>
              <button type="submit" className="button" aria-disabled={busy}>
                Save the groups
              </button>
            </p>
          </form>
          {state.groups.length > 0 && (
            <table>
              <caption>Groups your identity provider has sent</caption>
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">People</th>
                  <th scope="col">Role it gives</th>
                </tr>
              </thead>
              <tbody>
                {state.groups.map((group) => (
                  <tr key={group.name}>
                    <td>{group.name}</td>
                    <td>{group.members}</td>
                    <td>{group.role === 'none' ? 'none' : group.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
    </section>
  );
}
