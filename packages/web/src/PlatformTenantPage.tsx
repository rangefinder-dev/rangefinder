import type {
  PlatformDataKeyRotation,
  PlatformMe,
  PlatformTenant,
  PlatformTenantUsage,
} from '@rangefinder-dev/core/model';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { usePageTitle } from './load';
import { PlatformError, platformApi, whyFailed } from './platform-api';
import { identityWords, STATUS_WORDS } from './platform-words';
import { ConfirmByTyping } from './ui/ConfirmByTyping';
import { FormField } from './ui/FormField';
import { ModalDialog } from './ui/ModalDialog';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

const lines = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((one) => one.trim())
    .filter((one) => one !== '');

/** Reads a box of JSON. Empty is `undefined`; text that is not JSON, or not an object, is `null`. */
function readObject(text: string): Record<string, unknown> | null | undefined {
  if (text.trim() === '') return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const IDENTITY_EXAMPLE = `{
  "kind": "trusted-proxy",
  "header": "x-proxy-assertion",
  "jwksUrl": "https://proxy.example/keys",
  "issuer": "https://proxy.example",
  "audience": "rangefinder"
}`;
const SETTINGS_EXAMPLE = `{
  "modules": { "plan": true, "review": false, "boardSummary": true },
  "tracker": { "kind": "memory" }
}`;

/** The refusal of a form, as words: the server's own reason, and where each setting was wrong. */
function Refusal({ error }: { error: unknown }) {
  const problems = error instanceof PlatformError ? error.problems : [];
  return (
    <div role="alert" className="field-error">
      <p>{whyFailed(error)}</p>
      {problems.length > 0 && (
        <ul>
          {problems.map((one) => (
            <li key={`${one.path}:${one.message}`}>
              {one.path}: {one.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Reads "NAME=value" lines. Empty is `{}`; a line that is not one, or a name used twice, is `null`. */
function readSecrets(text: string): Record<string, string> | null {
  const found: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const at = line.indexOf('=');
    const name = at > 0 ? line.slice(0, at).trim() : '';
    const value = at > 0 ? line.slice(at + 1).replace(/\r$/, '') : '';
    if (name === '' || value === '' || Object.hasOwn(found, name)) return null;
    found[name] = value;
  }
  return found;
}

type Passable = PlatformMe['passableEnv'];

/** Which environment variables a tenant's settings may name: the platform file decides, and an empty list means none. */
function PassableNote({ passable }: { passable: Passable }) {
  if (!passable) return null;
  const { names, prefixes } = passable;
  if (names.length === 0 && prefixes.length === 0) {
    return (
      <p className="muted">
        No variable can be named in a tenant's settings from this page. An operator lists the ones that may be
        in the platform file (platform.passableEnv).
      </p>
    );
  }
  const listed = [...names, ...prefixes.map((prefix) => `${prefix} (any name that starts with it)`)];
  return <p className="muted">Variables a tenant may name: {listed.join(', ')}.</p>;
}

function TenantForm({
  tenant,
  passable,
  onSaved,
}: {
  tenant: PlatformTenant | null;
  passable: Passable;
  onSaved: (saved: PlatformTenant) => void;
}) {
  const editing = tenant !== null;
  const [id, setId] = useState('');
  const [name, setName] = useState(tenant?.name ?? '');
  const [hosts, setHosts] = useState(tenant?.hosts.join('\n') ?? '');
  const [admins, setAdmins] = useState('');
  const [identity, setIdentity] = useState('');
  const [settings, setSettings] = useState('');
  const [secrets, setSecrets] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [refused, setRefused] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    const identityObject = readObject(identity);
    const settingsObject = readObject(settings);
    if (identityObject === null) found.identity = 'This is not a JSON object. Check the braces and quotes.';
    if (settingsObject === null) found.settings = 'This is not a JSON object. Check the braces and quotes.';
    const secretsObject = readSecrets(secrets);
    if (secretsObject === null) found.secrets = 'Write each secret as NAME=value, one on each line.';
    if (!editing) {
      if (id.trim() === '') found.id = 'Give the tenant an id.';
      if (lines(hosts).length === 0) found.hosts = 'Give at least one host name.';
      if (lines(admins).length === 0) found.admins = 'Name at least one admin, by email address.';
      if (identityObject === undefined) found.identity = 'Say how this tenant signs people in.';
    }
    setErrors(found);
    setRefused(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      if (!editing) {
        onSaved(
          await platformApi.create({
            id: id.trim(),
            ...(name.trim() ? { name: name.trim() } : {}),
            hosts: lines(hosts),
            admins: lines(admins),
            identity: identityObject,
            config: settingsObject ?? {},
            ...(secretsObject && Object.keys(secretsObject).length > 0 ? { secrets: secretsObject } : {}),
          }),
        );
      } else {
        const change: Record<string, unknown> = {};
        if (name.trim() !== '' && name.trim() !== tenant.name) change.name = name.trim();
        if (lines(hosts).join(' ') !== tenant.hosts.join(' ')) change.hosts = lines(hosts);
        if (lines(admins).length > 0) change.admins = lines(admins);
        if (identityObject !== undefined) change.identity = identityObject;
        if (Object.keys(change).length === 0) {
          setRefused(new PlatformError(400, 'invalid', 'Nothing was changed: change a field first.'));
          return;
        }
        onSaved(await platformApi.edit(tenant.id, change));
        setAdmins('');
        setIdentity('');
      }
    } catch (error) {
      setRefused(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      {!editing && (
        <FormField label="Id" {...(errors.id ? { error: errors.id } : {})}>
          <input type="text" value={id} autoComplete="off" onChange={(event) => setId(event.target.value)} />
        </FormField>
      )}
      <FormField label="Name" {...(errors.name ? { error: errors.name } : {})}>
        <input
          type="text"
          value={name}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </FormField>
      <FormField label="Host names, one on each line" {...(errors.hosts ? { error: errors.hosts } : {})}>
        <textarea rows={3} value={hosts} onChange={(event) => setHosts(event.target.value)} />
      </FormField>
      <FormField
        label={
          editing
            ? 'New tenant admins, by email address (leave empty to keep them)'
            : 'First admins, by email address, one on each line'
        }
        {...(errors.admins ? { error: errors.admins } : {})}
      >
        <textarea rows={3} value={admins} onChange={(event) => setAdmins(event.target.value)} />
      </FormField>
      <FormField
        label={editing ? 'New sign-in, as JSON (leave empty to keep it)' : 'Sign-in, as JSON'}
        {...(errors.identity ? { error: errors.identity } : {})}
      >
        <textarea
          rows={8}
          value={identity}
          placeholder={IDENTITY_EXAMPLE}
          spellCheck={false}
          onChange={(event) => setIdentity(event.target.value)}
        />
      </FormField>
      {!editing && (
        <FormField label="Other settings, as JSON" {...(errors.settings ? { error: errors.settings } : {})}>
          <textarea
            rows={8}
            value={settings}
            placeholder={SETTINGS_EXAMPLE}
            spellCheck={false}
            onChange={(event) => setSettings(event.target.value)}
          />
        </FormField>
      )}
      {!editing && (
        <FormField
          label="Secrets for the tenant's vault, as NAME=value, one on each line"
          {...(errors.secrets ? { error: errors.secrets } : {})}
        >
          <textarea
            rows={3}
            value={secrets}
            autoComplete="off"
            spellCheck={false}
            placeholder="ACME_JIRA_TOKEN=..."
            onChange={(event) => setSecrets(event.target.value)}
          />
        </FormField>
      )}
      <p className="muted">
        {editing
          ? 'Secrets are never typed here once a tenant exists: its own admins set them under Secrets in the app, and no value is ever shown again.'
          : 'A setting names its secret, such as "tokenEnv": "ACME_JIRA_TOKEN". A secret written above goes into the tenant\'s own vault when it is made, sealed with its own key, and is never shown again. A name not written there is read from the server\'s environment, if the platform lists it.'}
      </p>
      <PassableNote passable={passable} />
      {refused !== null && <Refusal error={refused} />}
      <p>
        <button type="submit" className="button" aria-disabled={busy}>
          {editing ? 'Save changes' : 'Make the tenant'}
        </button>
      </p>
    </form>
  );
}

const NUMBER = new Intl.NumberFormat('en', { useGrouping: true });

/**
 * A tenant's own limits, set by a platform admin, with what it has used. A box left empty means the
 * platform's number; a box for a limit the platform has off cannot be filled.
 */
function LimitsPanel({ tenant }: { tenant: PlatformTenant }) {
  const [usage, setUsage] = useState<PlatformTenantUsage | null>(null);
  const [fields, setFields] = useState({ requests: '', outbound: '', models: '', tokens: '', scim: '' });
  const [said, setSaid] = useState('');
  const [refused, setRefused] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((one: PlatformTenantUsage) => {
    setUsage(one);
    setFields({
      requests: one.limits.requestsPerMinute?.toString() ?? '',
      outbound: one.limits.outboundPerHour?.toString() ?? '',
      models: one.limits.modelCallsPerDay?.toString() ?? '',
      tokens: one.limits.apiTokens?.toString() ?? '',
      scim: one.limits.scimPeople?.toString() ?? '',
    });
  }, []);
  useEffect(() => {
    let current = true;
    platformApi.usage().then(
      (all) => {
        const mine = all.tenants.find((one) => one.id === tenant.id);
        if (current && mine) show(mine);
      },
      () => {
        if (current) setUsage(null);
      },
    );
    return () => {
      current = false;
    };
  }, [tenant.id, show]);

  if (!usage) return null;
  const parse = (text: string): number | null | undefined => {
    if (text.trim() === '') return null;
    return /^[0-9]{1,9}$/.test(text.trim()) ? Number(text.trim()) : undefined;
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const asked = {
      requestsPerMinute: parse(fields.requests),
      outboundPerHour: parse(fields.outbound),
      modelCallsPerDay: parse(fields.models),
      apiTokens: parse(fields.tokens),
      scimPeople: parse(fields.scim),
    };
    setSaid('');
    if (Object.values(asked).includes(undefined) || Object.values(asked).includes(0)) {
      setRefused(new PlatformError(400, 'invalid', 'A limit is a whole number of 1 or more, or left empty.'));
      return;
    }
    setRefused(null);
    setBusy(true);
    try {
      show(
        await platformApi.setLimits(tenant.id, {
          ...(usage.platform.requestsPerMinute !== null
            ? { requestsPerMinute: asked.requestsPerMinute ?? null }
            : {}),
          ...(usage.platform.outboundPerHour !== null
            ? { outboundPerHour: asked.outboundPerHour ?? null }
            : {}),
          ...(usage.platform.modelCallsPerDay !== null
            ? { modelCallsPerDay: asked.modelCallsPerDay ?? null }
            : {}),
          // Off until a number is given: empty takes the switch back off.
          apiTokens: asked.apiTokens ?? null,
          // Off until a number is given, as for tokens.
          scimPeople: asked.scimPeople ?? null,
        }),
      );
      setSaid('Saved. The limits apply at once.');
    } catch (error) {
      setRefused(error);
    } finally {
      setBusy(false);
    }
  };
  const row = (
    label: string,
    key: 'requests' | 'outbound' | 'models',
    platform: number | null,
    use: string,
  ) => (
    <>
      <FormField label={label}>
        <input
          type="text"
          inputMode="numeric"
          value={fields[key]}
          disabled={platform === null}
          placeholder={
            platform === null ? 'The platform has no limit on' : `The platform's: ${NUMBER.format(platform)}`
          }
          onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
        />
      </FormField>
      {use && <p className="muted">{use}</p>}
    </>
  );

  return (
    <Panel title="Limits and use">
      <form onSubmit={(event) => void save(event)} noValidate>
        {row(
          'Requests a minute',
          'requests',
          usage.platform.requestsPerMinute,
          `${NUMBER.format(usage.requests.admitted)} let in and ${NUMBER.format(usage.requests.refused)} turned away since the server started.`,
        )}
        {row(
          'Outbound calls an hour',
          'outbound',
          usage.platform.outboundPerHour,
          usage.outbound ? `${NUMBER.format(usage.outbound.used)} used in this window.` : '',
        )}
        {row(
          'Model calls a day',
          'models',
          usage.platform.modelCallsPerDay,
          usage.models ? `${NUMBER.format(usage.models.used)} used in this window.` : '',
        )}
        <p className="muted">
          Leave a box empty to use the platform's number. The platform-wide limits stay above these.
        </p>
        <FormField label="Access tokens: the most active at once">
          <input
            type="text"
            inputMode="numeric"
            value={fields.tokens}
            placeholder="Empty: access tokens are off for this tenant"
            onChange={(event) => setFields({ ...fields, tokens: event.target.value })}
          />
        </FormField>
        <p className="muted">
          Access tokens are off for a tenant until a number is given. The tenant's own admins then make tokens
          on their Tokens page; this page shows only the switch and the cap.
        </p>
        <FormField label="SCIM: the most people active at once">
          <input
            type="text"
            inputMode="numeric"
            value={fields.scim}
            placeholder="Empty: SCIM is off for this tenant"
            onChange={(event) => setFields({ ...fields, scim: event.target.value })}
          />
        </FormField>
        <p className="muted">
          SCIM is off for a tenant until a number is given. The tenant's own admins then make SCIM tokens and
          map groups to roles on their SCIM page, and can only lower this number.
        </p>
        <div role="status">{said && <p>{said}</p>}</div>
        {refused !== null && <Refusal error={refused} />}
        <p>
          <button type="submit" className="button" aria-disabled={busy}>
            Save the limits
          </button>
        </p>
      </form>
    </Panel>
  );
}

/**
 * The keys of a tenant, in words, and the one act this page can do about them: change the tenant's own
 * data key. The platform key cannot be rotated from a page: the new key has to be given to the server
 * from outside it, and the server restarted with it, so the page says how that is done and when it last was.
 */
function KeysPanel({ tenant }: { tenant: PlatformTenant }) {
  const [last, setLast] = useState<{ at: string; by: string } | 'none' | 'unknown' | null>(null);
  const [lastTenant, setLastTenant] = useState<{ at: string; by: string } | 'none' | 'unknown' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState<PlatformDataKeyRotation | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const shown = (one: { at: string; by: { name: string } } | undefined) =>
      one ? { at: one.at.replace('T', ' ').slice(0, 16), by: one.by.name } : ('none' as const);
    platformApi.audit(undefined, 'platform.key-rotated', 1).then(
      (entries) => {
        if (current) setLast(shown(entries[0]));
      },
      () => {
        if (current) setLast('unknown');
      },
    );
    platformApi.audit(tenant.id, 'tenant.key-rotated', 1).then(
      (entries) => {
        if (current) setLastTenant(shown(entries[0]));
      },
      () => {
        if (current) setLastTenant('unknown');
      },
    );
    return () => {
      current = false;
    };
  }, [tenant.id]);

  const rotate = async () => {
    setWorking(true);
    setFailed(null);
    setDone(null);
    try {
      setDone(await platformApi.rotateDataKey(tenant.id, tenant.id));
      setConfirming(false);
      platformApi.audit(tenant.id, 'tenant.key-rotated', 1).then(
        (entries) => {
          const one = entries[0];
          setLastTenant(one ? { at: one.at.replace('T', ' ').slice(0, 16), by: one.by.name } : 'none');
        },
        () => setLastTenant('unknown'),
      );
    } catch (error) {
      setFailed(whyFailed(error));
    } finally {
      setWorking(false);
    }
  };

  const when = (value: typeof last, what: string, unknownWords: string): string =>
    value === null
      ? `Looking for the last ${what}.`
      : value === 'none'
        ? `The audit log holds no ${what}.`
        : value === 'unknown'
          ? unknownWords
          : `Last ${what}: ${value.at} UTC, by ${value.by}.`;

  return (
    <Panel title="Keys">
      <h3>This tenant's data key</h3>
      <p>
        The tenant's secrets (its Jira and GitHub tokens, and each person's own tokens) are sealed with its
        own data key. The key is kept sealed under the platform key and is never shown to anyone. Changing it
        makes a new key and seals everything of the tenant's again under it.
      </p>
      <p>
        <button
          type="button"
          className="button"
          aria-disabled={working}
          onClick={() => {
            if (working) return;
            setConfirming(true);
            setDone(null);
            setFailed(null);
          }}
        >
          Rotate this tenant's data key
        </button>
      </p>
      {confirming && (
        <ModalDialog
          title={`Rotate the data key of ${tenant.name}?`}
          busy={working}
          describedBy="rotate-effects"
          onClose={() => setConfirming(false)}
        >
          <ul id="rotate-effects">
            <li>
              The tenant stops answering for a moment (usually a second or two) and answers "busy" to anyone
              who asks. Its settings stay as they are, and it carries on as{' '}
              {tenant.status === 'active' ? 'active' : tenant.status} afterwards.
            </li>
            <li>
              Every secret is sealed again under the new key in one step: it is all done or none of it is. If
              something goes wrong part way, the tenant still opens, and you can press the button again to
              finish.
            </li>
            <li>
              People who saved a personal token in an older way that cannot be moved to a new key will need to
              connect again.
            </li>
            <li>
              The change is written to the platform audit log. No key and no secret is ever shown or logged.
            </li>
          </ul>
          {failed !== null && (
            <p role="alert" className="field-error">
              {failed} Nothing was left half done: the tenant still opens. You can press the button again.
            </p>
          )}
          {working && (
            <p role="status">Rotating the data key. The tenant is busy for a moment. Please wait.</p>
          )}
          <div className="modal-actions">
            <button type="button" className="button" aria-disabled={working} onClick={() => void rotate()}>
              {working ? 'Rotating the data key' : 'Rotate the data key now'}
            </button>
            <button type="button" className="button" disabled={working} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </ModalDialog>
      )}
      <div role="status">
        {done && (
          <p>
            The data key was changed.{' '}
            {done.noStoreFile
              ? 'The tenant has no settings file yet, so there was nothing to seal again.'
              : `${done.secrets} secret${done.secrets === 1 ? '' : 's'} and ${done.people} personal token${done.people === 1 ? '' : 's'} were sealed again.`}
            {done.resumed ? ' An earlier change that stopped part way was finished.' : ''}
            {done.peopleDropped > 0
              ? ` ${done.peopleDropped} personal token${done.peopleDropped === 1 ? ' was' : 's were'} saved in an older way that cannot be moved, so ${done.peopleDropped === 1 ? 'that person' : 'those people'} will need to connect again.`
              : ''}
            {done.vacuumed
              ? ''
              : ' The settings file could not be rewritten afterwards; ask the operator to run VACUUM on it.'}
          </p>
        )}
      </div>
      <p role="status" className="muted">
        {when(
          lastTenant,
          "change of this tenant's data key",
          "The last change of this tenant's data key could not be read.",
        )}
      </p>

      <h3>The platform key</h3>
      <p>
        Rotating the platform key seals every tenant's data key again, this one included, and changes none of
        the tenant's data. It is done from the command line, not from this page: the new key must reach the
        server from outside it, and the server must be restarted with it.
      </p>
      <p>
        Run <code>rangefinder tenants rotate-key --platform platform.yaml --new-key-env NAME</code> (add{' '}
        <code>--dry-run</code> first to see it work without changing anything), then restart the server with
        the new key. The steps are in <code>docs/operations-multi-tenant.md</code>.
      </p>
      <p role="status" className="muted">
        {last === null
          ? 'Looking for the last rotation of the platform key.'
          : last === 'none'
            ? 'The audit log holds no rotation of the platform key.'
            : last === 'unknown'
              ? 'The last rotation of the platform key could not be read.'
              : `The platform key was last rotated at ${last.at} UTC, by ${last.by}.`}
      </p>
    </Panel>
  );
}

/**
 * A destructive act asked in a modal dialog: a button opens it, the dialog says what happens and asks
 * for the id to be typed, and only then can the act be confirmed. Escape or Cancel sends nothing.
 * The dialog closes before the act runs, so that its result is read on the page and not behind it.
 */
function DestructiveAction({
  buttonLabel,
  title,
  expected,
  confirmLabel,
  children,
  onConfirm,
}: {
  buttonLabel: string;
  title: string;
  expected: string;
  confirmLabel: string;
  children: ReactNode;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const why = useId();
  return (
    <>
      <button type="button" className="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {buttonLabel}
      </button>
      {open && (
        <ModalDialog title={title} describedBy={why} onClose={() => setOpen(false)}>
          <div id={why}>{children}</div>
          <ConfirmByTyping
            expected={expected}
            action={confirmLabel}
            onConfirm={() => {
              setOpen(false);
              onConfirm();
            }}
          />
          <div className="modal-actions">
            <button type="button" className="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </ModalDialog>
      )}
    </>
  );
}

/** One tenant: its facts, the form to change it, and the acts that stop, delete or bring it back. */
export function PlatformTenantPage({ passable }: { passable?: Passable } = {}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [tenant, setTenant] = useState<PlatformTenant | null>(null);
  const [problem, setProblem] = useState('');
  const [said, setSaid] = useState('');
  const [refused, setRefused] = useState<unknown>(null);
  usePageTitle(id ? `Tenant ${id}` : 'New tenant');

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setTenant(await platformApi.tenant(id));
      setProblem('');
    } catch (error) {
      setProblem(
        error instanceof PlatformError && error.status === 404
          ? 'There is no such tenant.'
          : `The tenant could not be read. ${whyFailed(error)}`,
      );
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!id) {
    return (
      <section className="page">
        <PageHeader title="New tenant" />
        <p className="muted">
          The platform gives the tenant its own settings file and its own key. The key is never shown to
          anyone.
        </p>
        <Panel>
          <TenantForm
            tenant={null}
            passable={passable}
            onSaved={(saved) => navigate(`/tenants/${encodeURIComponent(saved.id)}`)}
          />
        </Panel>
      </section>
    );
  }
  if (problem) {
    return (
      <section className="page">
        <PageHeader title="Tenant" />
        <p className="field-error" role="alert">
          {problem}
        </p>
        <p>
          <Link to="/">Back to the tenants</Link>
        </p>
      </section>
    );
  }
  if (!tenant) {
    return (
      <p className="muted" role="status">
        Loading the tenant
      </p>
    );
  }

  const act = async (words: string, run: () => Promise<unknown>, then?: () => void) => {
    setSaid('');
    setRefused(null);
    try {
      await run();
      setSaid(words);
      if (then) then();
      else await load();
    } catch (error) {
      setRefused(error);
    }
  };
  const fromFile = tenant.source === 'config file';

  return (
    <section className="page">
      <PageHeader
        title={tenant.name}
        actions={
          <Link to="/" className="button">
            All tenants
          </Link>
        }
      />
      <Panel title="Facts">
        <dl className="platform-facts">
          <dt>Id</dt>
          <dd>{tenant.id}</dd>
          <dt>Status</dt>
          <dd>{STATUS_WORDS[tenant.status]}</dd>
          <dt>Host names</dt>
          <dd>{tenant.hosts.join(', ')}</dd>
          <dt>Sign-in</dt>
          <dd>{identityWords(tenant.identityKind)}</dd>
          <dt>Tenant admins</dt>
          <dd>
            {tenant.adminCount === null ? 'Not known' : tenant.adminCount} (their addresses are not shown)
          </dd>
          <dt>Variables it is passed</dt>
          <dd>
            {tenant.env.length === 0
              ? 'None'
              : tenant.env.map((one) => `${one.name} (${one.set ? 'set' : 'not set'})`).join(', ')}
          </dd>
        </dl>
      </Panel>
      <div role="status">{said && <p>{said}</p>}</div>
      {refused !== null && <Refusal error={refused} />}
      {fromFile ? (
        <p className="muted">
          This tenant is listed in the platform file. Change it there, then restart the server.
        </p>
      ) : (
        <>
          {tenant.status === 'pending' && (
            <Panel title="Waiting for approval">
              <p>
                {tenant.requestedBy
                  ? `${tenant.requestedBy} asked for this tenant.`
                  : 'Someone asked for this tenant.'}{' '}
                Until you approve it, it answers "waiting for approval" to everyone and nobody can sign in.
                Rejecting removes it, and its address can be used again.
              </p>
              <p>
                <button
                  type="button"
                  className="button"
                  onClick={() =>
                    void act(`${tenant.name} is approved and active.`, () => platformApi.approve(tenant.id))
                  }
                >
                  Approve
                </button>
              </p>
              <ConfirmByTyping
                expected={tenant.id}
                action="Reject the tenant"
                onConfirm={() =>
                  void act(
                    `${tenant.id} is rejected and removed.`,
                    () => platformApi.reject(tenant.id),
                    () => navigate('/'),
                  )
                }
              />
            </Panel>
          )}
          {tenant.status !== 'deleted' && tenant.status !== 'pending' && (
            <Panel title="Change the tenant">
              <TenantForm
                key={`${tenant.name}|${tenant.hosts.join(' ')}`}
                tenant={tenant}
                passable={passable}
                onSaved={(saved) => {
                  setTenant(saved);
                  setSaid('Saved. The tenant starts again from what it is now on its next request.');
                }}
              />
            </Panel>
          )}
          {tenant.status !== 'pending' && tenant.status !== 'deleted' && <LimitsPanel tenant={tenant} />}
          {tenant.status !== 'pending' && tenant.status !== 'deleted' && <KeysPanel tenant={tenant} />}
          {tenant.status !== 'pending' && (
            <Panel title="Stop, delete or bring back">
              {tenant.status === 'active' && (
                <p>
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      void act(
                        `${tenant.name} is suspended: it answers "unavailable" until it is resumed.`,
                        () => platformApi.act(tenant.id, 'suspend'),
                      )
                    }
                  >
                    Suspend
                  </button>{' '}
                  <span className="muted">Everyone gets "unavailable". All its data is kept.</span>
                </p>
              )}
              {tenant.status === 'suspended' && (
                <p>
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      void act(`${tenant.name} is active again.`, () => platformApi.act(tenant.id, 'resume'))
                    }
                  >
                    Resume
                  </button>
                </p>
              )}
              {tenant.status === 'deleted' && (
                <>
                  <p>
                    <button
                      type="button"
                      className="button"
                      onClick={() =>
                        void act(
                          `${tenant.name} is restored, and still suspended. Resume it when you are ready.`,
                          () => platformApi.act(tenant.id, 'restore'),
                        )
                      }
                    >
                      Restore
                    </button>{' '}
                    <span className="muted">Brings it back, suspended.</span>
                  </p>
                  <p>
                    Purging is permanent. It removes the tenant and its key, so its settings file can never be
                    opened again. The file itself is left on the server for an operator to remove.
                  </p>
                  <DestructiveAction
                    buttonLabel="Purge this tenant"
                    title={`Purge ${tenant.name} for good?`}
                    expected={tenant.id}
                    confirmLabel="Purge the tenant for good"
                    onConfirm={() =>
                      void act(
                        `${tenant.id} is purged.`,
                        () => platformApi.purge(tenant.id, tenant.id),
                        () => navigate('/'),
                      )
                    }
                  >
                    <p>
                      This cannot be undone. The tenant, its host names and its sealed key are removed, so its
                      settings file can never be opened again. The file itself is left on the server.
                    </p>
                  </DestructiveAction>
                </>
              )}
              {tenant.status !== 'deleted' && (
                <>
                  <h3>Delete</h3>
                  <p>
                    Deleting stops the tenant at once. Nothing is lost: it is kept, suspended, until you
                    restore it or purge it.
                  </p>
                  <DestructiveAction
                    buttonLabel="Delete this tenant"
                    title={`Delete ${tenant.name}?`}
                    expected={tenant.id}
                    confirmLabel="Delete the tenant"
                    onConfirm={() =>
                      void act(`${tenant.name} is deleted, and kept until it is purged.`, () =>
                        platformApi.remove(tenant.id, tenant.id),
                      )
                    }
                  >
                    <p>
                      The tenant stops answering at once: everyone gets "unavailable". Nothing is lost. It is
                      kept, suspended, until you restore it or purge it.
                    </p>
                  </DestructiveAction>
                </>
              )}
            </Panel>
          )}
        </>
      )}
    </section>
  );
}
