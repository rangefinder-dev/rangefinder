import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { type DataColumn, DataTable } from './ui/DataTable';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * Access tokens for the public read API, for an admin. A token is shown once, when it is made, and
 * only a hash is kept: the page cannot show it again. Every scope is a read. Nothing here moves a
 * ticket, and a token cannot.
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
const ScopeSchema = z.object({ name: z.string(), description: z.string() });
const ListSchema = z.object({
  enabled: z.boolean(),
  why: z.string().nullable(),
  tokens: z.array(TokenSchema),
  scopes: z.array(ScopeSchema),
  limits: z.object({
    maxDays: z.number(),
    defaultRatePerMinute: z.number(),
    maxRatePerMinute: z.number(),
    maxActive: z.number(),
    active: z.number(),
  }),
});
type List = z.infer<typeof ListSchema>;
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

export function TokensPage() {
  usePageTitle('Access tokens');
  const [list, setList] = useState<List | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [made, setMade] = useState<{ token: string; view: Token } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [days, setDays] = useState('90');
  const [rate, setRate] = useState('');
  const [ranges, setRanges] = useState('');

  const load = useCallback(async () => {
    const got = await send('/api/tokens', ListSchema);
    if (got.ok) {
      setList(got.data);
      setFailure(null);
    } else setFailure(got.reason);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !list) return;
    const daysNumber = /^[0-9]{1,4}$/.test(days.trim()) ? Number(days.trim()) : Number.NaN;
    if (!Number.isInteger(daysNumber) || daysNumber < 1 || daysNumber > list.limits.maxDays) {
      setFailure(`Say in how many days it expires: from 1 to ${list.limits.maxDays}.`);
      return;
    }
    if (rate.trim() !== '' && !/^[0-9]{1,5}$/.test(rate.trim())) {
      setFailure('The rate is a whole number of requests a minute.');
      return;
    }
    setBusy(true);
    setFailure(null);
    const cidrs = ranges
      .split(/[\s,]+/)
      .map((one) => one.trim())
      .filter((one) => one !== '');
    const got = await send('/api/tokens', MadeSchema, 'POST', {
      label: label.trim(),
      scopes,
      expiresInDays: daysNumber,
      ...(rate.trim() !== '' ? { ratePerMinute: Number(rate.trim()) } : {}),
      ...(cidrs.length > 0 ? { cidrs } : {}),
    });
    if (got.ok) {
      setMade(got.data);
      setCopied(false);
      setLabel('');
      setScopes([]);
      setRate('');
      setRanges('');
      await load();
    } else setFailure(got.reason);
    setBusy(false);
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setFailure(null);
    const got = await send(`/api/tokens/${encodeURIComponent(id)}`, ListSchema, 'DELETE');
    if (got.ok) setList(got.data);
    else setFailure(got.reason);
    setRevoking(null);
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
    { key: 'scopes', header: 'May read', render: (row) => row.scopes.join(', ') },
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
    {
      key: 'use',
      header: 'Used',
      render: (row) => (
        <>
          Last {day(row.lastUsedAt)}
          <br />
          <span className="muted">
            {row.ratePerMinute} a minute
            {row.cidrs.length > 0 ? `, from ${row.cidrs.join(', ')}` : ', from anywhere'}
          </span>
        </>
      ),
    },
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

  const apiTokens = list?.tokens.filter((one) => one.kind === 'api') ?? [];

  return (
    <section className="page">
      <PageHeader title="Access tokens" />
      <p className="muted">
        A token lets a script or a dashboard read what Rangefinder reads, through the read API under /api/v1/.
        Every scope is a read: a token cannot move a ticket, approve or merge anything. It is shown once, when
        it is made, and Rangefinder keeps only a hash.
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {made && (
        <div role="status" className="notice notice-warning">
          <p>
            <strong>Copy the token for {made.view.label} now.</strong> It is shown this once and cannot be
            read again.
          </p>
          <p>
            <code data-testid="new-token">{made.token}</code>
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
      {list && !list.enabled && <p className="notice notice-warning">{list.why}</p>}
      {list?.enabled && (
        <Panel title="Make a token">
          <form onSubmit={(event) => void make(event)} noValidate>
            <FormField label="Label (what it is for)">
              <input
                type="text"
                value={label}
                maxLength={80}
                onChange={(event) => setLabel(event.target.value)}
              />
            </FormField>
            <fieldset>
              <legend>May read</legend>
              {list.scopes.map((scope) => (
                <p key={scope.name}>
                  <label>
                    <input
                      type="checkbox"
                      checked={scopes.includes(scope.name)}
                      onChange={(event) =>
                        setScopes(
                          event.target.checked
                            ? [...scopes, scope.name]
                            : scopes.filter((one) => one !== scope.name),
                        )
                      }
                    />{' '}
                    {scope.name}
                  </label>
                  <br />
                  <span className="muted">{scope.description}</span>
                </p>
              ))}
            </fieldset>
            <FormField label={`Expires in (days, 1 to ${list.limits.maxDays})`}>
              <input
                type="text"
                inputMode="numeric"
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </FormField>
            <FormField
              label={`Requests a minute (empty: ${list.limits.defaultRatePerMinute}; at most ${list.limits.maxRatePerMinute})`}
            >
              <input
                type="text"
                inputMode="numeric"
                value={rate}
                onChange={(event) => setRate(event.target.value)}
              />
            </FormField>
            <FormField label="Only from these addresses (optional: addresses or ranges such as 203.0.113.0/24, separated by spaces)">
              <input type="text" value={ranges} onChange={(event) => setRanges(event.target.value)} />
            </FormField>
            <p className="muted">
              {list.limits.active} of {list.limits.maxActive} active tokens in use.
            </p>
            <p>
              <button type="submit" className="button" aria-disabled={busy}>
                Make the token
              </button>
            </p>
          </form>
        </Panel>
      )}
      {list && (
        <DataTable
          caption="Access tokens"
          columns={columns}
          rows={apiTokens}
          rowKey={(row) => row.id}
          empty="No tokens yet."
        />
      )}
    </section>
  );
}
