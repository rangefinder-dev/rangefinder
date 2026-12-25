import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from './api';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { ChangeError, call, SecretsSection, whyRefused } from './SettingsPage';
import {
  type Problem,
  type SecretUse,
  type TenantCheck,
  TenantCheckSchema,
  type TenantSettings,
  TenantSettingsSchema,
} from './tenant-settings-contract';
import { PageHeader } from './ui/PageHeader';

/**
 * Settings, Connections: for an admin of an organisation on a shared server, where there is no
 * config file to edit. One panel for each part of what the file holds (Jira, GitHub, Confluence,
 * admins, sign-in, parts that are switched on), each checked before it is saved, and one list of
 * the secrets those settings name. A secret is never shown: a setting names it, and the value is
 * kept apart, write-only, under Secrets.
 */

type Section = Record<string, unknown>;

const asObject = (value: unknown): Section =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Section) : {};
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');
const asLines = (value: unknown): string =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string').join('\n') : '';
const lines = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map((one) => one.trim())
    .filter((one) => one !== '');

const SECTION_WORDS: Record<string, string> = {
  tracker: 'Jira',
  sourceControl: 'GitHub',
  documents: 'Confluence',
  notifier: 'Chat posts',
  admins: 'Admins',
  identity: 'Sign-in',
  modules: 'Parts that are on',
};
const sectionWords = (names: readonly string[]): string =>
  names.map((name) => SECTION_WORDS[name] ?? name).join(', ') || 'nothing';

/** Times are shown to the minute in UTC, as the changes list is, so they read alike for everyone. */
const when = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

const SOURCE_WORDS: Record<SecretUse['source'], string> = {
  secret: 'Set under Secrets',
  platform: 'Passed by the platform',
  missing: 'Not set yet',
};

/** Why a request was refused, in words. */
function why(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong in the page.';
  switch (error.code) {
    case 'not_available':
      return 'Changing these settings from the app is not turned on for this deployment.';
    case 'managed_in_file':
      return 'These settings are kept in the platform file, so they are changed there.';
    case 'stale':
      return 'Someone else changed these settings after you opened them. Reload the page, then make your change again.';
    case 'deleted':
      return 'This organisation has been deleted, so nothing can be changed.';
    case 'no_such_version':
      return 'That earlier version is no longer kept.';
    case 'audit_failed':
      return 'It was saved, but the audit log could not be written. Tell whoever runs the platform.';
    case 'invalid_settings':
      return 'These settings cannot be saved yet. What to fix is shown with each setting.';
    default:
      return whyRefused(error);
  }
}

const issuesOf = (error: unknown): Problem[] => (error instanceof ChangeError ? error.issues : []);

interface PanelResult {
  problems: Problem[];
  warnings: string[];
  say: string;
  failure: string | null;
}
const NO_RESULT: PanelResult = { problems: [], warnings: [], say: '', failure: null };

function Field({
  label,
  hint,
  path,
  problems,
  children,
}: {
  label: string;
  hint?: string;
  path: string;
  problems: readonly Problem[];
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const mine = problems.filter((one) => one.path === path || one.path.startsWith(`${path}.`));
  const describedBy = [hint ? `${id}-hint` : '', mine.length > 0 ? `${id}-error` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className="setting-field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': mine.length > 0, 'aria-describedby': describedBy || undefined })}
      {hint && (
        <p className="muted" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {mine.length > 0 && (
        <p className="field-error" id={`${id}-error`}>
          {mine.map((one) => one.message).join(' ')}
        </p>
      )}
    </div>
  );
}

function Text({
  label,
  hint,
  path,
  problems,
  value,
  onChange,
  type = 'text',
}: {
  label: string;
  hint?: string;
  path: string;
  problems: readonly Problem[];
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'url';
}) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} path={path} problems={problems}>
      {(props) => (
        <input
          {...props}
          type={type}
          autoComplete="off"
          spellCheck={false}
          maxLength={500}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

function Lines({
  label,
  hint,
  path,
  problems,
  value,
  onChange,
  rows = 4,
}: {
  label: string;
  hint?: string;
  path: string;
  problems: readonly Problem[];
  value: string;
  onChange: (value: string) => void;
  rows?: number;
}) {
  return (
    <Field label={label} {...(hint ? { hint } : {})} path={path} problems={problems}>
      {(props) => (
        <textarea
          {...props}
          rows={rows}
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

/** The problems that name no field on this panel, so that none goes unsaid. */
function Unplaced({ problems, known }: { problems: readonly Problem[]; known: readonly string[] }) {
  const rest = problems.filter(
    (one) => !known.some((path) => one.path === path || one.path.startsWith(`${path}.`)),
  );
  if (rest.length === 0) return null;
  return (
    <ul className="field-error">
      {rest.map((one) => (
        <li key={`${one.path}:${one.message}`}>
          {one.path === '(root)' || one.path === '(address)' ? '' : `${one.path}: `}
          {one.message}
        </li>
      ))}
    </ul>
  );
}

/**
 * One part of the settings. It holds what is typed until it is saved; it asks the server to check
 * it first (nothing is kept by a check), and a sign-in change cannot be saved before it has been
 * checked and passed.
 */
function Panel({
  id,
  title,
  intro,
  section,
  settings,
  build,
  onSaved,
  mustCheck = false,
  known,
  children,
}: {
  id: string;
  title: string;
  intro: ReactNode;
  section: string;
  settings: TenantSettings;
  /** What to send for this part, from what is typed. Null: nothing can be sent yet. */
  build: () => unknown;
  onSaved: (settings: TenantSettings) => void;
  mustCheck?: boolean;
  known: readonly string[];
  children: (problems: readonly Problem[]) => ReactNode;
}) {
  const heading = useId();
  const [result, setResult] = useState<PanelResult>(NO_RESULT);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  const alert = useRef<HTMLDivElement>(null);

  const run = async (saving: boolean) => {
    if (busy) return;
    if (saving && mustCheck && checked !== JSON.stringify(build())) {
      setResult({
        ...NO_RESULT,
        failure: 'Check these settings first. A change to sign-in is saved only after it has been checked.',
      });
      alert.current?.focus();
      return;
    }
    setBusy(true);
    setResult({ ...NO_RESULT });
    try {
      const body = { [section]: build() };
      if (saving) {
        const saved = await call('PUT', '/api/tenant-settings', TenantSettingsSchema, {
          sections: body,
          version: settings.version,
        });
        setChecked(null);
        setResult({ ...NO_RESULT, say: `Saved. ${title} is now in use.` });
        onSaved(saved);
      } else {
        const got: TenantCheck = await call('POST', '/api/tenant-settings/check', TenantCheckSchema, {
          sections: body,
        });
        if (got.ok) setChecked(JSON.stringify(build()));
        setResult({
          ...NO_RESULT,
          problems: got.problems,
          warnings: got.warnings,
          say: got.ok
            ? got.changed.length === 0
              ? 'Checked. This is what is saved already.'
              : got.signIn === 'checked'
                ? 'Checked. The sign-in provider answered. You can save.'
                : 'Checked. You can save.'
            : '',
          failure: got.ok ? null : 'These settings cannot be saved yet. What to fix is shown below.',
        });
      }
    } catch (error) {
      setResult({
        ...NO_RESULT,
        problems: issuesOf(error),
        failure: why(error),
      });
    } finally {
      setBusy(false);
      alert.current?.focus();
    }
  };

  const problems = result.problems;
  return (
    <section id={id} className="panel setting" aria-labelledby={heading}>
      <h2 id={heading} className="setting-heading">
        {title}
      </h2>
      <div className="muted">{intro}</div>
      <form
        className="setting-form"
        onSubmit={(event: FormEvent) => {
          // Enter in a box checks, which changes nothing.
          event.preventDefault();
          void run(false);
        }}
        noValidate
      >
        <div className="setting-fields">{children(problems)}</div>
        <Unplaced problems={problems} known={known} />
        {result.warnings.length > 0 && (
          <ul className="notice notice-warning">
            {result.warnings.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        )}
        <div ref={alert} tabIndex={-1}>
          {result.failure && (
            <p role="alert" className="field-error">
              {result.failure}
            </p>
          )}
          <p role="status" className="muted">
            {result.say}
          </p>
        </div>
        <p className="setting-actions">
          <button type="button" className="button" aria-disabled={busy} onClick={() => void run(false)}>
            Check these settings
          </button>{' '}
          <button type="button" className="button" aria-disabled={busy} onClick={() => void run(true)}>
            Save
          </button>
        </p>
      </form>
    </section>
  );
}

// --- Jira ---------------------------------------------------------------------------------------

function JiraPanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.tracker);
  const auth = asObject(current.auth);
  const [kind, setKind] = useState<string>(asText(current.kind) || 'none');
  const [baseUrl, setBaseUrl] = useState(asText(current.baseUrl));
  const [projectKey, setProjectKey] = useState(asText(current.projectKey));
  const [emailEnv, setEmailEnv] = useState(asText(auth.emailEnv));
  const [tokenEnv, setTokenEnv] = useState(asText(auth.tokenEnv));
  const kindId = useId();
  const build = () =>
    kind === 'jira'
      ? {
          // Everything else the tenant has set for Jira (statuses, fields, scope) stays as it is.
          ...(current.kind === 'jira' ? current : { statusMap: {} }),
          kind: 'jira',
          baseUrl: baseUrl.trim(),
          projectKey: projectKey.trim(),
          auth: { ...auth, emailEnv: emailEnv.trim(), tokenEnv: tokenEnv.trim() },
        }
      : kind === 'memory'
        ? current
        : { kind: 'none' };
  return (
    <Panel
      id="section-tracker"
      title="Jira"
      section="tracker"
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={['tracker.kind', 'tracker.baseUrl', 'tracker.projectKey', 'tracker.auth']}
      intro={
        <p>
          Where your work is. Rangefinder reads Jira and never keeps the work. Statuses are matched to stages
          under <Link to="/settings#setting-tracker-statusMap">Settings</Link>, once Jira is connected.
        </p>
      }
    >
      {(problems) => (
        <>
          <div className="setting-field">
            <label htmlFor={kindId}>What holds your work</label>
            <select id={kindId} value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="none">Nothing yet</option>
              <option value="jira">Jira Cloud</option>
              {current.kind === 'memory' && <option value="memory">Sample data</option>}
            </select>
          </div>
          {kind === 'jira' && (
            <>
              <Text
                label="Jira address"
                hint="The site's address and nothing more, such as https://your-site.atlassian.net."
                path="tracker.baseUrl"
                problems={problems}
                value={baseUrl}
                onChange={setBaseUrl}
                type="url"
              />
              <Text
                label="Project key"
                hint="The short capital letters in front of a ticket number, such as CLAIM."
                path="tracker.projectKey"
                problems={problems}
                value={projectKey}
                onChange={setProjectKey}
              />
              <Text
                label="Name of the secret that holds the Jira email"
                hint="A name, not the email itself. Set its value under Secrets, below, first."
                path="tracker.auth.emailEnv"
                problems={problems}
                value={emailEnv}
                onChange={setEmailEnv}
              />
              <Text
                label="Name of the secret that holds the Jira token"
                hint="A name, not the token itself. Set its value under Secrets, below, first."
                path="tracker.auth.tokenEnv"
                problems={problems}
                value={tokenEnv}
                onChange={setTokenEnv}
              />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

// --- GitHub -------------------------------------------------------------------------------------

function GithubPanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.sourceControl);
  const usesApp = current.app !== undefined;
  const [kind, setKind] = useState<string>(asText(current.kind) || 'none');
  const [apiUrl, setApiUrl] = useState(asText(current.apiUrl) || 'https://api.github.com');
  const [tokenEnv, setTokenEnv] = useState(asText(current.tokenEnv));
  const [repos, setRepos] = useState(asLines(current.repos));
  const kindId = useId();
  const build = () =>
    kind === 'github'
      ? {
          ...(current.kind === 'github' ? current : {}),
          kind: 'github',
          apiUrl: apiUrl.trim(),
          ...(usesApp ? {} : { tokenEnv: tokenEnv.trim() }),
          repos: lines(repos),
        }
      : kind === 'memory'
        ? current
        : { kind: 'none' };
  return (
    <Panel
      id="section-sourceControl"
      title="GitHub"
      section="sourceControl"
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={['sourceControl']}
      intro={
        <p>
          Where your code and pull requests are. Only the repositories listed here can be looked at; any other
          is treated as not there.
        </p>
      }
    >
      {(problems) => (
        <>
          <div className="setting-field">
            <label htmlFor={kindId}>What holds your code</label>
            <select id={kindId} value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="none">Nothing yet</option>
              <option value="github">GitHub</option>
              {current.kind === 'memory' && <option value="memory">Sample data</option>}
            </select>
          </div>
          {kind === 'github' && (
            <>
              <Text
                label="GitHub API address"
                hint="https://api.github.com for github.com. For GitHub Enterprise, its API address."
                path="sourceControl.apiUrl"
                problems={problems}
                value={apiUrl}
                onChange={setApiUrl}
                type="url"
              />
              {usesApp ? (
                <p className="muted">
                  This organisation signs in to GitHub as a GitHub App. Its credentials are kept as they are;
                  to change them, ask whoever runs the platform.
                </p>
              ) : (
                <Text
                  label="Name of the secret that holds the GitHub token"
                  hint="A name, not the token itself. Set its value under Secrets, below, first."
                  path="sourceControl.tokenEnv"
                  problems={problems}
                  value={tokenEnv}
                  onChange={setTokenEnv}
                />
              )}
              <Lines
                label="Repositories, one on each line"
                hint="As owner/name, such as acme/claims-service."
                path="sourceControl.repos"
                problems={problems}
                value={repos}
                onChange={setRepos}
              />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

// --- Confluence ---------------------------------------------------------------------------------

function ConfluencePanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.documents);
  const [on, setOn] = useState(current.kind === 'confluence');
  const [baseUrl, setBaseUrl] = useState(asText(current.baseUrl));
  const [emailEnv, setEmailEnv] = useState(asText(current.emailEnv));
  const [tokenEnv, setTokenEnv] = useState(asText(current.tokenEnv));
  const [spaces, setSpaces] = useState(asLines(current.allowedSpaces));
  const onId = useId();
  const build = () =>
    on
      ? {
          ...(current.kind === 'confluence' ? current : {}),
          kind: 'confluence',
          baseUrl: baseUrl.trim(),
          emailEnv: emailEnv.trim(),
          tokenEnv: tokenEnv.trim(),
          allowedSpaces: lines(spaces),
        }
      : null;
  return (
    <Panel
      id="section-documents"
      title="Confluence"
      section="documents"
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={['documents']}
      intro={
        <p>
          Where linked pages are read from, for specifying work. You can leave it out. The account used reads
          for everyone, so list only spaces that everyone here may read.
        </p>
      }
    >
      {(problems) => (
        <>
          <div className="setting-field">
            <label htmlFor={onId}>
              <input
                id={onId}
                type="checkbox"
                checked={on}
                onChange={(event) => setOn(event.target.checked)}
              />{' '}
              Read pages from Confluence Cloud
            </label>
          </div>
          {on && (
            <>
              <Text
                label="Confluence address"
                hint="The site's address and nothing more, such as https://your-site.atlassian.net."
                path="documents.baseUrl"
                problems={problems}
                value={baseUrl}
                onChange={setBaseUrl}
                type="url"
              />
              <Text
                label="Name of the secret that holds the account email"
                path="documents.emailEnv"
                problems={problems}
                value={emailEnv}
                onChange={setEmailEnv}
              />
              <Text
                label="Name of the secret that holds the token"
                path="documents.tokenEnv"
                problems={problems}
                value={tokenEnv}
                onChange={setTokenEnv}
              />
              <Lines
                label="Spaces pages may be read from, one on each line"
                hint="The space keys as they stand in a page address, such as CLAIMS."
                path="documents.allowedSpaces"
                problems={problems}
                value={spaces}
                onChange={setSpaces}
              />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

// --- Admins -------------------------------------------------------------------------------------

function AdminsPanel({ settings, onSaved }: PanelProps) {
  const [admins, setAdmins] = useState(asLines(settings.sections.admins));
  return (
    <Panel
      id="section-admins"
      title="Admins"
      section="admins"
      settings={settings}
      build={() => lines(admins)}
      onSaved={onSaved}
      known={['admins']}
      intro={
        <p>
          The people who may change these settings, by the email address they sign in with. There must be at
          least one. Letter case is ignored.
        </p>
      }
    >
      {(problems) => (
        <Lines
          label="Admin email addresses, one on each line"
          path="admins"
          problems={problems}
          value={admins}
          onChange={setAdmins}
          rows={5}
        />
      )}
    </Panel>
  );
}

// --- Sign-in ------------------------------------------------------------------------------------

function SignInPanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.identity);
  const isOidc = current.kind === 'oidc';
  const isPlatform = current.kind === 'platform';
  const platformOffered = isPlatform || settings.platformSignIn;
  const [choice, setChoice] = useState<'oidc' | 'platform'>(isPlatform ? 'platform' : 'oidc');
  const choiceId = useId();
  const [issuer, setIssuer] = useState(isOidc ? asText(current.issuer) : '');
  const [clientId, setClientId] = useState(isOidc ? asText(current.clientId) : '');
  const [clientSecretEnv, setClientSecretEnv] = useState(isOidc ? asText(current.clientSecretEnv) : '');
  const [sessionSecretEnv, setSessionSecretEnv] = useState(isOidc ? asText(current.sessionSecretEnv) : '');
  const [redirectUri, setRedirectUri] = useState(isOidc ? asText(current.redirectUri) : '');
  const [domains, setDomains] = useState(isOidc ? asLines(current.allowedEmailDomains) : '');
  const callback = settings.hosts[0] ? `https://${settings.hosts[0]}/auth/callback` : '';
  const build = () => {
    if (choice === 'platform') return { ...(isPlatform ? current : {}), kind: 'platform' };
    const domainList = lines(domains);
    const base = isOidc ? { ...current } : {};
    if (domainList.length === 0) delete (base as Section).allowedEmailDomains;
    if (redirectUri.trim() === '') delete (base as Section).redirectUri;
    return {
      ...base,
      kind: 'oidc',
      issuer: issuer.trim(),
      clientId: clientId.trim(),
      clientSecretEnv: clientSecretEnv.trim(),
      sessionSecretEnv: sessionSecretEnv.trim(),
      ...(redirectUri.trim() !== '' ? { redirectUri: redirectUri.trim() } : {}),
      ...(domainList.length > 0 ? { allowedEmailDomains: domainList } : {}),
    };
  };
  return (
    <Panel
      id="section-identity"
      title="Sign-in"
      section="identity"
      settings={settings}
      build={build}
      onSaved={onSaved}
      mustCheck
      known={['identity']}
      intro={
        <>
          <p>
            How people sign in, with any OpenID Connect provider. This is the one setting that can lock
            everyone out, so it is tried before it can be saved: the provider is asked for its details, and
            the secrets named here must already be set. Keep another browser signed in until you have seen the
            new sign-in work.
          </p>
          {!isOidc && !isPlatform && (
            <p>
              This organisation signs in through a proxy that is set up by whoever runs the platform. Filling
              this in changes it to sign-in by OpenID Connect.
            </p>
          )}
        </>
      }
    >
      {(problems) => (
        <>
          {platformOffered && (
            <div className="setting-field">
              <label htmlFor={choiceId}>How people sign in</label>
              <select
                id={choiceId}
                value={choice}
                onChange={(event) => setChoice(event.target.value === 'platform' ? 'platform' : 'oidc')}
              >
                <option value="platform">The platform's sign-in (admins and the members below)</option>
                <option value="oidc">My own OpenID Connect provider</option>
              </select>
            </div>
          )}
          {choice === 'platform' ? (
            <p>
              People sign in through the platform, with an address it has verified. Only the admins and the
              people listed under Members may come in.
            </p>
          ) : (
            <>
              <Text
                label="Provider address (issuer)"
                hint="An https address on a public name, such as https://login.example.com. Its details are read from that address."
                path="identity.issuer"
                problems={problems}
                value={issuer}
                onChange={setIssuer}
                type="url"
              />
              <Text
                label="Client id"
                hint="Given by the provider when Rangefinder was registered with it."
                path="identity.clientId"
                problems={problems}
                value={clientId}
                onChange={setClientId}
              />
              <Text
                label="Name of the secret that holds the client secret"
                hint="A name, not the secret. Set its value under Secrets, below, first."
                path="identity.clientSecretEnv"
                problems={problems}
                value={clientSecretEnv}
                onChange={setClientSecretEnv}
              />
              <Text
                label="Name of the secret that signs sessions"
                hint="A name. Its value should be a long random text of 32 characters or more."
                path="identity.sessionSecretEnv"
                problems={problems}
                value={sessionSecretEnv}
                onChange={setSessionSecretEnv}
              />
              <Text
                label="Callback address (optional)"
                hint={`Exactly the callback registered with the provider. It must be on this organisation's own address${callback ? `, such as ${callback}` : ''}.`}
                path="identity.redirectUri"
                problems={problems}
                value={redirectUri}
                onChange={setRedirectUri}
                type="url"
              />
              <Lines
                label="Only these email domains may sign in (optional), one on each line"
                hint="Such as example.com. Subdomains are not included. Leave empty to let anyone the provider signs in."
                path="identity.allowedEmailDomains"
                problems={problems}
                value={domains}
                onChange={setDomains}
                rows={3}
              />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

// --- Members (the platform's sign-in only) ------------------------------------------------------

function MembersPanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.members);
  const [emails, setEmails] = useState(asLines(current.emails));
  const [domains, setDomains] = useState(asLines(current.domains));
  return (
    <Panel
      id="section-members"
      title="Members"
      section="members"
      settings={settings}
      build={() => ({ emails: lines(emails), domains: lines(domains) })}
      onSaved={onSaved}
      known={['members']}
      intro={
        <p>
          Besides the admins, who may sign in through the platform's sign-in. Each person must have an address
          the platform has verified.
        </p>
      }
    >
      {(problems) => (
        <>
          <Lines
            label="People let in by email address, one on each line"
            path="members.emails"
            problems={problems}
            value={emails}
            onChange={setEmails}
          />
          <Lines
            label="Everyone at these email domains, one on each line"
            hint="Such as example.com. Subdomains are not included."
            path="members.domains"
            problems={problems}
            value={domains}
            onChange={setDomains}
            rows={3}
          />
        </>
      )}
    </Panel>
  );
}

// --- Parts that are on ---------------------------------------------------------------------------

const MODULE_WORDS: Record<string, string> = {
  plan: 'Plan',
  review: 'Review',
  boardSummary: 'Board summary',
  release: 'Proof and release',
  specify: 'Specify',
  reporting: 'Reporting',
  operate: 'Operate',
  roadmap: 'Roadmap',
};

function ModulesPanel({ settings, onSaved }: PanelProps) {
  const current = asObject(settings.sections.modules);
  const [on, setOn] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(Object.keys(MODULE_WORDS).map((name) => [name, current[name] === true])),
  );
  const build = () => ({ ...current, ...on });
  return (
    <Panel
      id="section-modules"
      title="Parts that are on"
      section="modules"
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={['modules']}
      intro={<p>Switch off what your organisation does not use. A part that is off is simply not there.</p>}
    >
      {() => (
        <fieldset className="setting-field">
          <legend>Parts</legend>
          {Object.entries(MODULE_WORDS).map(([name, label]) => (
            <p key={name}>
              <label>
                <input
                  type="checkbox"
                  checked={on[name] === true}
                  onChange={(event) => setOn({ ...on, [name]: event.target.checked })}
                />{' '}
                {label}
              </label>
            </p>
          ))}
        </fieldset>
      )}
    </Panel>
  );
}

// --- What the settings name, and earlier versions -------------------------------------------------

function SecretNames({ uses }: { uses: readonly SecretUse[] }) {
  return (
    <section id="section-secret-names" className="panel setting" aria-labelledby="secret-names-heading">
      <h2 id="secret-names-heading" className="setting-heading">
        Secrets these settings use
      </h2>
      <p className="muted">
        Each setting above names a secret; the secret itself is kept apart, under Secrets below, and cannot be
        shown again. A name that is not set yet stops the setting that names it from being saved.
      </p>
      {uses.length === 0 ? (
        <p>No setting names a secret.</p>
      ) : (
        <table>
          <caption className="visually-hidden">Secrets that settings name</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Used by</th>
              <th scope="col">Where it is read from</th>
            </tr>
          </thead>
          <tbody>
            {uses.map((use) => (
              <tr key={`${use.path}:${use.name}`}>
                <th scope="row">{use.name}</th>
                <td>{use.path}</td>
                <td>{SOURCE_WORDS[use.source]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Versions({
  settings,
  onChanged,
}: {
  settings: TenantSettings;
  onChanged: (settings: TenantSettings) => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const back = async (seq?: number) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setProblems([]);
    setSaid('');
    try {
      const done = await call('POST', '/api/tenant-settings/revert', TenantSettingsSchema, {
        ...(seq !== undefined ? { seq } : {}),
        version: settings.version,
      });
      setSaid('Put back. The settings from before that change are in use again.');
      onChanged(done);
    } catch (error) {
      setFailure(why(error));
      setProblems(issuesOf(error));
    } finally {
      setBusy(false);
    }
  };
  const newest = settings.history[0];
  return (
    <section id="section-versions" className="panel setting" aria-labelledby="versions-heading">
      <h2 id="versions-heading" className="setting-heading">
        Earlier settings
      </h2>
      <p className="muted">
        The last five settings that were replaced are kept, so a change can be taken back in one step. Taking
        one back is itself a change that can be taken back.
      </p>
      {newest ? (
        <>
          <p>
            <button type="button" className="button" aria-disabled={busy} onClick={() => void back()}>
              Go back one change
            </button>{' '}
            <span className="muted">
              That puts back the settings from before the change made by {newest.by.name} at{' '}
              <time dateTime={newest.at}>{when(newest.at)}</time>.
            </span>
          </p>
          <table>
            <caption className="visually-hidden">Earlier settings, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Replaced</th>
                <th scope="col">By</th>
                <th scope="col">What changed</th>
                <th scope="col">
                  <span className="visually-hidden">Put back</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {settings.history.map((entry) => (
                <tr key={entry.seq}>
                  <td>
                    <time dateTime={entry.at}>{when(entry.at)}</time>
                  </td>
                  <td>{entry.by.name}</td>
                  <td>{sectionWords(entry.sections)}</td>
                  <td>
                    <button
                      type="button"
                      className="button"
                      aria-disabled={busy}
                      aria-label={`Put these back: the settings from before the change at ${when(entry.at)}`}
                      onClick={() => void back(entry.seq)}
                    >
                      Put these back
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>Nothing has been changed here yet.</p>
      )}
      {failure && (
        <div role="alert" className="field-error">
          <p>{failure}</p>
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
      )}
      <p role="status" className="muted">
        {said}
      </p>
    </section>
  );
}

interface PanelProps {
  settings: TenantSettings;
  onSaved: (settings: TenantSettings) => void;
}

const read = () => call('GET', '/api/tenant-settings', TenantSettingsSchema);

export function TenantSettingsPage() {
  usePageTitle('Connections');
  const { state, retry } = useLoad(read);
  const [fresh, setFresh] = useState<{ over: unknown; now: TenantSettings } | null>(null);
  const loaded = state.status === 'loaded' ? state.data : null;
  const settings = fresh && fresh.over === loaded ? fresh.now : loaded;
  // What was last read stays, whatever a later read does: a failed one must not take the forms away.
  const last = useRef<TenantSettings | null>(null);
  const [epoch, setEpoch] = useState(0);
  if (settings) last.current = settings;
  const shown = last.current;

  if (!shown) {
    return (
      <section className="page">
        <PageHeader title="Connections" />
        {state.status === 'failed' ? (
          state.error instanceof ApiError &&
          (state.error.code === 'not_available' || state.error.status === 404) ? (
            <p className="notice">
              These settings are kept in a config file here, so they are not changed from the app. See{' '}
              <Link to="/settings">Settings</Link> for what can be.
            </p>
          ) : state.error instanceof ApiError && state.error.status === 403 ? (
            <p className="notice">Only an admin can change these settings.</p>
          ) : (
            <LoadError error={state.error} onRetry={retry} />
          )
        ) : (
          <Loading>Loading settings</Loading>
        )}
      </section>
    );
  }

  const saved = (now: TenantSettings) => setFresh({ over: loaded, now });
  // After going back, every panel is drawn again from what the server now holds. After a save the
  // panel that saved keeps what was typed, which is what was saved.
  const key = epoch;
  return (
    <section className="page">
      <PageHeader title="Connections" />
      <p className="muted">
        What your organisation connects to, who its admins are, how people sign in and which parts are on.
        Each part is checked before it is saved and takes effect at once. The secrets these settings name are
        kept under Secrets, and are never shown again once saved. The rest of the settings are on the{' '}
        <Link to="/settings">Settings</Link> page.
      </p>
      <p className="muted">
        Order matters: add the secrets first (at the bottom of this page), then name them here.
      </p>
      <JiraPanel key={`jira-${key}`} settings={shown} onSaved={saved} />
      <GithubPanel key={`github-${key}`} settings={shown} onSaved={saved} />
      <ConfluencePanel key={`confluence-${key}`} settings={shown} onSaved={saved} />
      <AdminsPanel key={`admins-${key}`} settings={shown} onSaved={saved} />
      <SignInPanel key={`identity-${key}`} settings={shown} onSaved={saved} />
      {shown.sections.identity !== undefined && asObject(shown.sections.identity).kind === 'platform' && (
        <MembersPanel key={`members-${key}`} settings={shown} onSaved={saved} />
      )}
      <ModulesPanel key={`modules-${key}`} settings={shown} onSaved={saved} />
      <SecretNames uses={shown.secrets} />
      <p className="muted">
        When you add a secret for a setting above, choose "Something else" for what it is for.
      </p>
      <SecretsSection onChanged={() => retry()} />
      <Versions
        settings={shown}
        onChanged={(now) => {
          saved(now);
          setEpoch((n) => n + 1);
        }}
      />
    </section>
  );
}
