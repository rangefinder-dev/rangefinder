import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from './api';
import { foldedByDefault } from './fold';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { ChangeError, call, SecretNamesReader, SecretsSection, whyRefused } from './SettingsPage';
import { type SecretHelp, secretHelp } from './secret-help';
import {
  type BackendField,
  GithubReposSchema,
  type JiraList,
  JiraListSchema,
  JiraStatusesSchema,
  type Problem,
  type SecretUse,
  type TenantCheck,
  TenantCheckSchema,
  type TenantSettings,
  TenantSettingsSchema,
} from './tenant-settings-contract';
import { ModalDialog } from './ui/ModalDialog';
import { PageHeader } from './ui/PageHeader';

/**
 * Settings, Connections: for an admin of an organisation on a shared server, where there is no
 * config file to edit. One panel for each part of what the file holds (Jira, GitHub, Confluence,
 * admins, sign-in, parts that are switched on), each checked before it is saved, and one list of
 * the secrets those settings name. A secret is never shown: a setting names it, and the value is
 * kept apart, write-only, under Secrets.
 */

type Section = Record<string, unknown>;

/**
 * A section is set up when something is saved for it that is not "off" (no backend, sample data).
 * What is saved was checked when it was saved, so a saved section is one the server accepted.
 */
const isConfigured = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const saved = value as Record<string, unknown>;
  return Object.keys(saved).length > 0 && saved.kind !== 'none' && saved.kind !== 'memory';
};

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
  tracker: 'Tracker',
  sourceControl: 'Source control',
  documents: 'Documents',
  deployments: 'Deployments',
  notifier: 'Chat posts',
  observability: 'Alerts and measures',
  flagService: 'Flag service',
  agent: 'Agent',
  admins: 'Admins',
  identity: 'Sign-in',
  modules: 'Parts that are on',
};
/** A part is named as its panel is: the tracker by the display name of the backend now saved for it. */
const sectionWords = (names: readonly string[], settings: TenantSettings): string =>
  names
    .map((name) =>
      name === 'tracker'
        ? trackerName(settings, asText(asObject(settings.sections.tracker).kind) || 'none')
        : (SECTION_WORDS[name] ?? name),
    )
    .join(', ') || 'nothing';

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
    case 'identity_clash':
      return 'Another organisation on this server already signs in with this provider and client id, so this was not saved. Use a client of your own.';
    case 'invalid_settings':
      return 'These settings cannot be saved yet. What to fix is shown with each setting.';
    case 'jira_unreachable':
      return "Jira's statuses could not be read.";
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
  type?: 'text' | 'url' | 'number';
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

/**
 * Names a secret, chosen from the secrets that are set, so that a secret is set first and then picked,
 * and never remembered or mistyped. A name the settings hold that is not among them (one the platform
 * passes, or one that was deleted) stays chosen and is marked, so that nothing is changed without being
 * seen. Beside it, "How do I get this?" says where the secret comes from and what to do with it.
 */
function SecretSelect({
  label,
  hint,
  path,
  problems,
  value,
  names,
  help,
  purpose = 'A connection',
  onChange,
}: {
  label: string;
  hint?: string;
  path: string;
  problems: readonly Problem[];
  value: string;
  names: readonly string[];
  help?: SecretHelp | null;
  /** What the secret is for, as the Secrets form words it. */
  purpose?: string;
  onChange: (value: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const strange = value !== '' && !names.includes(value);
  return (
    <Field
      label={label}
      hint={
        names.length === 0
          ? `No secrets are set for this yet. Add one under Secrets above, with "${purpose}" for what it is for, then choose it here.`
          : (hint ?? '')
      }
      path={path}
      problems={problems}
    >
      {(props) => (
        <>
          <select {...props} value={value} onChange={(event) => onChange(event.target.value)}>
            <option value="">Choose a secret</option>
            {strange && <option value={value}>{value} (not set under Secrets)</option>}
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {help && (
            <>
              {' '}
              <button type="button" className="button" onClick={() => setAsking(true)}>
                How do I get this?
              </button>
              {asking && (
                <ModalDialog title={help.title} onClose={() => setAsking(false)}>
                  <p>{help.what}</p>
                  <ol>
                    {help.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  <p className="muted">
                    Its value is saved once and can never be shown again. Use Edit on its row under Secrets to
                    replace it later.
                  </p>
                  <div className="modal-actions">
                    <button type="button" className="button" onClick={() => setAsking(false)}>
                      Close
                    </button>
                  </div>
                </ModalDialog>
              )}
            </>
          )}
        </>
      )}
    </Field>
  );
}

/**
 * The repositories the GitHub token can see, to tick from. Loaded on request with the token the panel
 * names (not saved yet); nothing is asked of GitHub until then. What is ticked is the same list as the
 * box below it, which stays for a repository the token cannot list. A chosen repository the list does
 * not hold stays shown, so it can be unticked.
 */
function RepoPicker({
  chosen,
  onChange,
  apiUrl,
  tokenEnv,
  secretNames,
}: {
  chosen: readonly string[];
  onChange: (repos: string[]) => void;
  apiUrl: string;
  tokenEnv: string;
  secretNames: readonly string[];
}) {
  const [found, setFound] = useState<{ repos: string[]; cut: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const filterId = useId();
  const load = async () => {
    if (busy) return;
    if (tokenEnv.trim() === '') {
      setFailure('Choose the secret that holds the GitHub token first.');
      return;
    }
    if (!secretNames.includes(tokenEnv.trim())) {
      setFailure(`The secret ${tokenEnv.trim()} is not saved yet. Add it under Secrets first.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setFound(
        await call('POST', '/api/tenant-settings/github-repos', GithubReposSchema, {
          apiUrl: apiUrl.trim(),
          tokenEnv: tokenEnv.trim(),
        }),
      );
    } catch (error) {
      setFailure(issuesOf(error)[0]?.message ?? why(error));
    } finally {
      setBusy(false);
    }
  };
  const lower = new Set(chosen.map((one) => one.toLowerCase()));
  const shown = (found?.repos ?? []).filter((one) => one.toLowerCase().includes(filter.trim().toLowerCase()));
  const elsewhere = chosen.filter(
    (one) => !(found?.repos ?? []).some((name) => name.toLowerCase() === one.toLowerCase()),
  );
  const toggle = (name: string, on: boolean) =>
    onChange(on ? [...chosen, name] : chosen.filter((one) => one.toLowerCase() !== name.toLowerCase()));
  return (
    <div className="setting-field">
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void load()}>
          {found ? 'Load the list again' : 'Load repositories from GitHub'}
        </button>{' '}
        <span className="muted">
          Reads the repositories the token can see. It changes nothing on GitHub or here until you save.
        </span>
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {busy && <p role="status">Reading repositories from GitHub</p>}
      {found && (
        <fieldset className="repo-picker">
          <legend>Choose the repositories Rangefinder may look at</legend>
          <p className="muted" role="status">
            {found.repos.length === 0
              ? 'The token can see no repositories.'
              : `${chosen.length} chosen of ${found.repos.length} found${found.cut ? ' (the list was cut short: type the rest below)' : ''}.`}
          </p>
          {found.repos.length > 0 && (
            <>
              <label htmlFor={filterId}>Filter the list</label>{' '}
              <input
                id={filterId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />{' '}
              <button
                type="button"
                className="button"
                onClick={() => onChange([...chosen, ...shown.filter((one) => !lower.has(one.toLowerCase()))])}
              >
                Choose all shown
              </button>{' '}
              <button
                type="button"
                className="button"
                onClick={() => {
                  const drop = new Set(shown.map((one) => one.toLowerCase()));
                  onChange(chosen.filter((one) => !drop.has(one.toLowerCase())));
                }}
              >
                Clear all shown
              </button>
            </>
          )}
          <ul className="repo-list">
            {shown.map((name) => (
              <li key={name}>
                <label>
                  <input
                    type="checkbox"
                    checked={lower.has(name.toLowerCase())}
                    onChange={(event) => toggle(name, event.target.checked)}
                  />{' '}
                  {name}
                </label>
              </li>
            ))}
          </ul>
          {elsewhere.length > 0 && (
            <>
              <p className="muted">Chosen, but not in the list this token can see:</p>
              <ul className="repo-list">
                {elsewhere.map((name) => (
                  <li key={name}>
                    <label>
                      <input type="checkbox" checked onChange={() => toggle(name, false)} /> {name}
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </fieldset>
      )}
    </div>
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
  inUse,
  children,
}: {
  id: string;
  title: string;
  /** What the "is now in use" line calls this part, where that is not the title (a tracker is named by its kind). */
  inUse?: string;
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
  // Parts that are on always has its defaults saved, so it is never "set up" in this sense.
  // A tick is earned by being in use: saved connections that cannot be built yet are not.
  const configured =
    section !== 'modules' && settings.notRunning === null && isConfigured(settings.sections[section]);
  // A section that is set up starts folded; one that is not is open to be filled in.
  const [open, setOpen] = useState(() => !configured && !foldedByDefault());
  const body = useId();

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
        setResult({ ...NO_RESULT, say: `Saved. ${inUse ?? title} is now in use.` });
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
      <h2 className="setting-heading">
        <span id={heading}>{title}</span>
        {configured && (
          <>
            {' '}
            <span className="setting-tick" role="img" aria-label="Set up">
              ✓
            </span>
          </>
        )}
        <button
          type="button"
          className="button icon-button setting-fold"
          aria-label={open ? 'Fold away' : 'Change'}
          title={open ? 'Fold away' : 'Change'}
          aria-expanded={open}
          aria-controls={body}
          onClick={() => setOpen(!open)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 6l5 5 5-5" />
          </svg>
        </button>
      </h2>
      {!open && !configured && <p className="muted setting-glance">Not set up</p>}
      <div id={body} className={open ? undefined : 'setting-folded'}>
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
      </div>
    </section>
  );
}

// --- The backend choice --------------------------------------------------------------------------

/**
 * Each category (tracker, source control, documents, chat posts) says which backends it can use and
 * what each one needs: the server's list (backends.ts) is what is drawn here. A kind that is only
 * planned is shown and cannot be chosen; the server refuses it as well, whatever a request says.
 */

type Describe = (path: string) => { label: string; hint?: string };

const kindsOf = (settings: TenantSettings, category: string) => settings.backends[category]?.kinds ?? [];
const fieldsOf = (settings: TenantSettings, category: string, kind: string): BackendField[] =>
  kindsOf(settings, category).find((one) => one.id === kind)?.fields ?? [];

/** The label and help of one setting of a kind, as the server describes it. */
function describer(settings: TenantSettings, category: string, kind: string): Describe {
  const fields = fieldsOf(settings, category, kind);
  return (path) => {
    const one = fields.find((field) => field.path === path);
    return { label: one?.label ?? path, ...(one?.help ? { hint: one.help } : {}) };
  };
}

function BackendPicker({
  settings,
  category,
  kind,
  onKind,
  currentKind,
  problems,
}: {
  settings: TenantSettings;
  category: string;
  kind: string;
  onKind: (kind: string) => void;
  /** The kind that is saved now: sample data is offered only where it already is. */
  currentKind: string;
  problems: readonly Problem[];
}) {
  const kinds = kindsOf(settings, category);
  const offered = kinds.filter(
    (one) => one.status === 'planned' || !one.sample || one.id === 'none' || one.id === currentKind,
  );
  const anyPlanned = offered.some((one) => one.status === 'planned');
  return (
    <Field
      label="Backend"
      {...(anyPlanned
        ? { hint: 'A choice marked "Not available yet" has not been built, and cannot be chosen.' }
        : {})}
      path={`${category}.kind`}
      problems={problems}
    >
      {(props) => (
        <select {...props} value={kind} onChange={(event) => onKind(event.target.value)}>
          {offered.map((one) =>
            one.status === 'planned' ? (
              <option key={one.id} value={one.id} disabled>
                {one.name} (Not available yet)
              </option>
            ) : (
              <option key={one.id} value={one.id}>
                {one.id === 'none' ? 'Nothing yet' : one.name}
              </option>
            ),
          )}
        </select>
      )}
    </Field>
  );
}

const valueAt = (from: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((one, key) => asObject(one)[key], from);
const textOf = (value: unknown): string =>
  Array.isArray(value) ? asLines(value) : typeof value === 'number' ? String(value) : asText(value);

/** A copy of `target` with `value` put at a dotted path, or taken out where `value` is undefined. */
function withAt(target: Section, path: string, value: unknown): Section {
  const [head, ...rest] = path.split('.');
  if (head === undefined) return target;
  const out: Section = { ...target };
  if (rest.length === 0) {
    if (value === undefined) delete out[head];
    else out[head] = value;
  } else {
    out[head] = withAt(asObject(target[head]), rest.join('.'), value);
  }
  return out;
}

/**
 * What is typed into the fields of a kind that has no form of its own, as the settings of that kind.
 * What the tenant has set that these fields do not show is kept, when the kind is not changing.
 */
function useGenericFields(current: Section, kind: string, fields: readonly BackendField[]) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const shown = (path: string) =>
    typed[path] ?? (current.kind === kind ? textOf(valueAt(current, path)) : '');
  return {
    shown,
    set: (path: string, value: string) => setTyped((now) => ({ ...now, [path]: value })),
    reset: () => setTyped({}),
    build: (): Section => {
      let out: Section = current.kind === kind ? { ...current } : {};
      out.kind = kind;
      for (const field of fields) {
        if (field.type === 'statusMap') continue;
        const raw = shown(field.path);
        if (field.type === 'lines') {
          const list = lines(raw);
          out = withAt(out, field.path, list.length === 0 && !field.required ? undefined : list);
        } else {
          const text = raw.trim();
          out = withAt(out, field.path, text === '' && !field.required ? undefined : text);
        }
      }
      return out;
    },
  };
}

function GenericFields({
  category,
  kind,
  fields,
  state,
  problems,
  names = [],
}: {
  category: string;
  kind: string;
  fields: readonly BackendField[];
  state: ReturnType<typeof useGenericFields>;
  problems: readonly Problem[];
  /** The secrets that are set, to choose from where a field names a secret. */
  names?: readonly string[];
}) {
  return (
    <>
      {fields.map((field) => {
        const path = `${category}.${field.path}`;
        const common = {
          label: field.label + (field.required ? '' : ' (optional)'),
          hint: field.help,
          path,
          problems,
        };
        if (field.type === 'lines') {
          return (
            <Lines
              key={field.path}
              {...common}
              value={state.shown(field.path)}
              onChange={(value) => state.set(field.path, value)}
            />
          );
        }
        if (field.type === 'choice') {
          return (
            <Field key={field.path} label={common.label} hint={field.help} path={path} problems={problems}>
              {(props) => (
                <select
                  {...props}
                  value={state.shown(field.path)}
                  onChange={(event) => state.set(field.path, event.target.value)}
                >
                  <option value="">Use the default</option>
                  {(field.choices ?? []).map((choice) => (
                    <option key={choice} value={choice}>
                      {choice}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          );
        }
        // A field that names a secret is chosen from the secrets that are set.
        if (field.path.endsWith('Env')) {
          return (
            <SecretSelect
              key={field.path}
              {...common}
              value={state.shown(field.path)}
              names={names}
              purpose={category === 'agent' ? "A model's key" : 'A connection'}
              help={secretHelp(category, kind, field.path.split('.').pop() ?? field.path)}
              onChange={(value) => state.set(field.path, value)}
            />
          );
        }
        return (
          <Text
            key={field.path}
            {...common}
            value={state.shown(field.path)}
            onChange={(value) => state.set(field.path, value)}
            type={field.type === 'address' ? 'url' : 'text'}
          />
        );
      })}
    </>
  );
}

// --- Jira ---------------------------------------------------------------------------------------

interface StatusRow {
  status: string;
  stage: string;
}

const rowsOf = (map: unknown): StatusRow[] =>
  Object.entries(asObject(map)).map(([status, stage]) => ({ status, stage: asText(stage) }));

const stageWords = (stage: string): string => {
  const spaced = stage.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/**
 * The statuses of the Jira project and the stage each one is, which is how Rangefinder reads Jira's
 * workflow. A new organisation has none yet, so they can be read from the project (with the address
 * and secrets typed above, which need not be saved first) and then changed by hand.
 */
/** Why a list cannot be read yet, in words that name what to do, or null where it can. */
function whyNotYet(
  site: { baseUrl: string; emailEnv: string; tokenEnv: string },
  names: readonly string[],
): string | null {
  if (site.baseUrl.trim() === '') return 'Enter the Jira address first.';
  if (site.emailEnv.trim() === '' || site.tokenEnv.trim() === '') {
    return 'Choose the secrets that hold the Jira email and token first.';
  }
  const unsaved = [site.emailEnv, site.tokenEnv].find((name) => !names.includes(name.trim()));
  return unsaved ? `The secret ${unsaved.trim()} is not saved yet. Add it under Secrets first.` : null;
}

/**
 * Choices read from Jira with the secrets that are saved: the project, the field that holds the owning
 * team and, where that is Jira's own Team field, the ids of the teams. Nothing is kept until the panel is saved.
 */
function JiraChoices({
  site,
  secretNames,
  onProject,
  teamField,
  onTeamField,
  onTeamIds,
}: {
  site: { baseUrl: string; projectKey: string; emailEnv: string; tokenEnv: string };
  secretNames: readonly string[];
  onProject: (key: string) => void;
  teamField: string;
  onTeamField: (id: string) => void;
  onTeamIds: (ids: Record<string, string>) => void;
}) {
  const [projects, setProjects] = useState<Array<{ key: string; name: string }> | null>(null);
  const [fields, setFields] = useState<Array<{ id: string; name: string; kind: string }> | null>(null);
  const [said, setSaid] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const projectId = useId();
  const fieldId = useId();
  const read = async (what: 'projects' | 'fields' | 'teams'): Promise<JiraList | null> => {
    if (busy) return null;
    const blocked = whyNotYet(site, secretNames);
    const needsProject = what !== 'projects' && site.projectKey.trim() === '';
    setSaid('');
    setFailure(blocked ?? (needsProject ? 'Choose the Jira project first.' : ''));
    if (blocked || needsProject) return null;
    setBusy(true);
    try {
      return await call('POST', '/api/tenant-settings/jira-list', JiraListSchema, {
        what,
        baseUrl: site.baseUrl.trim(),
        ...(what === 'projects' ? {} : { projectKey: site.projectKey.trim() }),
        ...(what === 'teams' ? { owningTeamField: teamField } : {}),
        auth: { emailEnv: site.emailEnv.trim(), tokenEnv: site.tokenEnv.trim() },
      });
    } catch (error) {
      setFailure(issuesOf(error)[0]?.message ?? why(error));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const loadProjects = async () => {
    const got = await read('projects');
    if (got?.what !== 'projects') return;
    setProjects(got.projects);
    setSaid(got.projects.length === 0 ? 'This account can see no Jira projects.' : '');
  };
  const loadFields = async () => {
    const got = await read('fields');
    if (got?.what !== 'fields') return;
    setFields(got.fields);
    setSaid(got.fields.length === 0 ? 'No field that could hold a team was found on this site.' : '');
  };
  const loadTeams = async () => {
    const got = await read('teams');
    if (got?.what !== 'teams') return;
    const map: Record<string, string> = {};
    for (const team of got.teams) if (team.id !== null) map[team.name] = team.id;
    onTeamIds(map);
    setSaid(
      got.teams.length === 0
        ? 'No team was found on this project\u2019s recent tickets.'
        : `Read ${got.teams.length} team${got.teams.length === 1 ? '' : 's'}, ${Object.keys(map).length} with an id. Check and save.`,
    );
  };
  const chosen = fields?.find((one) => one.id === teamField);
  return (
    <div className="setting-field">
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void loadProjects()}>
          {projects ? 'Load projects again' : 'Choose the project from Jira'}
        </button>{' '}
        <button type="button" className="button" aria-disabled={busy} onClick={() => void loadFields()}>
          {fields ? 'Load fields again' : 'Choose the owning team field from Jira'}
        </button>
      </p>
      {projects && projects.length > 0 && (
        <p>
          <label htmlFor={projectId}>Project</label>{' '}
          <select
            id={projectId}
            value={projects.some((one) => one.key === site.projectKey) ? site.projectKey : ''}
            onChange={(event) => onProject(event.target.value)}
          >
            <option value="">Choose a project</option>
            {projects.map((one) => (
              <option key={one.key} value={one.key}>
                {one.name} ({one.key})
              </option>
            ))}
          </select>
        </p>
      )}
      {fields && fields.length > 0 && (
        <p>
          <label htmlFor={fieldId}>Owning team field</label>{' '}
          <select id={fieldId} value={teamField} onChange={(event) => onTeamField(event.target.value)}>
            <option value="">None</option>
            {fields.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name} ({one.kind === 'team' ? 'Jira Team' : one.kind === 'select' ? 'choice' : 'text'})
              </option>
            ))}
          </select>
        </p>
      )}
      {teamField !== '' && (!fields || chosen?.kind === 'team') && (
        <p>
          <button type="button" className="button" aria-disabled={busy} onClick={() => void loadTeams()}>
            Read the teams and their ids
          </button>{' '}
          <span className="muted">Reads recent tickets. Only Jira&apos;s own Team field has ids.</span>
        </p>
      )}
      {said && <p role="status">{said}</p>}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </div>
  );
}

function StatusMapFields({
  rows,
  onRows,
  stages,
  problems,
  lookup,
}: {
  rows: StatusRow[];
  onRows: (rows: StatusRow[]) => void;
  stages: readonly string[];
  problems: readonly Problem[];
  lookup: () => Promise<string>;
}) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [failed, setFailed] = useState('');
  const mine = problems.filter(
    (one) => one.path === 'tracker.statusMap' || one.path.startsWith('tracker.statusMap.'),
  );
  const errorId = useId();
  const read = async () => {
    if (busy) return;
    setBusy(true);
    setSaid('');
    setFailed('');
    try {
      setSaid(await lookup());
    } catch (error) {
      const detail = issuesOf(error)
        .map((one) => one.message)
        .join(' ');
      setFailed(`${why(error)}${detail ? ` ${detail}` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  const change = (index: number, part: Partial<StatusRow>) =>
    onRows(rows.map((row, at) => (at === index ? { ...row, ...part } : row)));
  return (
    <fieldset
      className="setting-field"
      aria-describedby={mine.length > 0 ? errorId : undefined}
      aria-invalid={mine.length > 0}
    >
      <legend>Jira statuses and their stages</legend>
      <p className="muted">
        Rangefinder reads a ticket's stage from its Jira status, so each status that tickets sit in needs a
        stage. Fill the list in from the project, then change what is wrong. A status with no stage is left
        out. Add the address, project key and secret names above first; the secrets must be set.
      </p>
      {rows.map((row, index) => (
        // The list is edited in place, so a row's place in it is its identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no other identity
        <div className="status-row" key={index}>
          <label>
            <span className="visually-hidden">Jira status, row {index + 1}</span>
            <input
              type="text"
              aria-label={`Jira status, row ${index + 1}`}
              autoComplete="off"
              spellCheck={false}
              maxLength={255}
              value={row.status}
              onChange={(event) => change(index, { status: event.target.value })}
            />
          </label>
          <select
            aria-label={`Stage for ${row.status || `row ${index + 1}`}`}
            value={row.stage}
            onChange={(event) => change(index, { stage: event.target.value })}
          >
            <option value="">Choose a stage</option>
            {stages.map((stage) => (
              <option key={stage} value={stage}>
                {stageWords(stage)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button status-row-remove"
            aria-label={`Remove ${row.status || `row ${index + 1}`}`}
            title="Remove"
            onClick={() => onRows(rows.filter((_, at) => at !== index))}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ))}
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void read()}>
          Read statuses from Jira
        </button>{' '}
        <button type="button" className="button" onClick={() => onRows([...rows, { status: '', stage: '' }])}>
          Add a status
        </button>
      </p>
      {said && (
        <p role="status" className="muted">
          {said}
        </p>
      )}
      {failed && (
        <p role="alert" className="field-error">
          {failed}
        </p>
      )}
      {mine.length > 0 && (
        <p className="field-error" id={errorId}>
          {mine.map((one) => one.message).join(' ')}
        </p>
      )}
    </fieldset>
  );
}

/** The tracker panel's name for a kind: Jira where it is Jira (or nothing yet), else the backend's own display name. */
const trackerName = (settings: TenantSettings, kind: string): string =>
  kind === 'jira' || kind === 'none' || kind === 'memory'
    ? 'Jira'
    : (kindsOf(settings, 'tracker').find((one) => one.id === kind)?.name ?? 'Jira');

function JiraPanel({ settings, onSaved, secretNames = [] }: PanelProps) {
  const current = asObject(settings.sections.tracker);
  const auth = asObject(current.auth);
  const [kind, setKind] = useState<string>(asText(current.kind) || 'none');
  const [baseUrl, setBaseUrl] = useState(asText(current.baseUrl));
  const [projectKey, setProjectKey] = useState(asText(current.projectKey));
  const [emailEnv, setEmailEnv] = useState(asText(auth.emailEnv));
  const [tokenEnv, setTokenEnv] = useState(asText(auth.tokenEnv));
  const [rows, setRows] = useState<StatusRow[]>(() => rowsOf(current.statusMap));
  const [teamField, setTeamField] = useState(asText(current.owningTeamField));
  const [mapping, setMapping] = useState(asText(current.mapping));
  const [taskLink, setTaskLink] = useState(asText(current.taskLink));
  const [teamIds, setTeamIds] = useState<Record<string, string> | null>(null);
  const wording = describer(settings, 'tracker', 'jira');
  const other = fieldsOf(settings, 'tracker', kind);
  const generic = useGenericFields(current, kind, other);
  const statusMap = () =>
    Object.fromEntries(
      rows
        .map((row) => [row.status.trim(), row.stage] as const)
        .filter(([status, stage]) => status !== '' && stage !== ''),
    );
  const build = () =>
    kind === 'jira'
      ? {
          // Everything else the tenant has set for Jira (fields, scope) stays as it is.
          ...(current.kind === 'jira' ? current : {}),
          kind: 'jira',
          baseUrl: baseUrl.trim(),
          projectKey: projectKey.trim(),
          auth: { ...auth, emailEnv: emailEnv.trim(), tokenEnv: tokenEnv.trim() },
          statusMap: statusMap(),
          ...(mapping !== '' ? { mapping } : {}),
          ...(mapping === 'feature-link' && taskLink.trim() !== '' ? { taskLink: taskLink.trim() } : {}),
          ...(teamField.trim() !== '' ? { owningTeamField: teamField.trim() } : {}),
          ...(teamIds && Object.keys(teamIds).length > 0 ? { teamIds } : {}),
        }
      : kind === 'memory'
        ? current
        : kind === 'none'
          ? { kind: 'none' }
          : generic.build();
  // Reads the project's workflow with what is typed (not saved), and puts what it says in the list:
  // the statuses it found are set to the stage their names suggest, and a row the person added by hand stays.
  const lookup = async (): Promise<string> => {
    const got = await call('POST', '/api/tenant-settings/jira-statuses', JiraStatusesSchema, {
      baseUrl: baseUrl.trim(),
      projectKey: projectKey.trim(),
      auth: { emailEnv: emailEnv.trim(), tokenEnv: tokenEnv.trim() },
    });
    const found = new Set(got.statuses.map((one) => one.status.toLowerCase()));
    const kept = rows.filter(
      (row) => row.status.trim() !== '' && !found.has(row.status.trim().toLowerCase()),
    );
    setRows([
      ...got.statuses.map((one) => ({
        status: one.status,
        stage:
          rows.find((row) => row.status.trim().toLowerCase() === one.status.toLowerCase())?.stage ||
          one.stage ||
          '',
      })),
      ...kept,
    ]);
    if (got.statuses.length === 0) return 'Jira shows no statuses for this project.';
    return got.unplaced.length === 0
      ? 'Filled in from Jira. Check each stage, then check and save.'
      : `Filled in from Jira. These have no stage yet, because their names say none: ${got.unplaced.join(', ')}. Choose one for each that matters, then check and save.`;
  };
  return (
    <Panel
      id="section-tracker"
      title="Tracker"
      inUse={trackerName(settings, kind)}
      section="tracker"
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={[
        'tracker.kind',
        'tracker.baseUrl',
        'tracker.projectKey',
        'tracker.auth',
        'tracker.statusMap',
        'tracker.mapping',
        'tracker.taskLink',
        'tracker.owningTeamField',
        'tracker.teamIds',
        ...other.map((field) => `tracker.${field.path}`),
      ]}
      intro={
        <p>
          {kind === 'jira' || kind === 'none' || kind === 'memory' ? (
            <>
              Where your work is. Rangefinder reads Jira and never keeps the work. Each Jira status is matched
              to a stage below. Other Jira settings, such as fields and scope, are on the{' '}
              <Link to="/settings#setting-tracker-statusMap">Settings</Link> page, once Jira is connected.
            </>
          ) : (
            <>
              Where your work is. Rangefinder reads {trackerName(settings, kind)} and never keeps the work.
              The settings it needs are below.
            </>
          )}
        </p>
      }
    >
      {(problems) => (
        <>
          <BackendPicker
            settings={settings}
            category="tracker"
            kind={kind}
            currentKind={asText(current.kind) || 'none'}
            problems={problems}
            onKind={(next) => {
              setKind(next);
              generic.reset();
            }}
          />
          {kind !== 'jira' && kind !== 'none' && kind !== 'memory' && (
            <GenericFields
              category="tracker"
              kind={kind}
              fields={other}
              state={generic}
              problems={problems}
              names={secretNames}
            />
          )}
          {kind === 'jira' && (
            <>
              <Text
                {...wording('baseUrl')}
                path="tracker.baseUrl"
                problems={problems}
                value={baseUrl}
                onChange={setBaseUrl}
                type="url"
              />
              <Text
                {...wording('projectKey')}
                path="tracker.projectKey"
                problems={problems}
                value={projectKey}
                onChange={setProjectKey}
              />
              <SecretSelect
                {...wording('auth.emailEnv')}
                path="tracker.auth.emailEnv"
                problems={problems}
                value={emailEnv}
                names={secretNames}
                help={secretHelp('tracker', 'jira', 'emailEnv')}
                onChange={setEmailEnv}
              />
              <SecretSelect
                {...wording('auth.tokenEnv')}
                path="tracker.auth.tokenEnv"
                problems={problems}
                value={tokenEnv}
                names={secretNames}
                help={secretHelp('tracker', 'jira', 'tokenEnv')}
                onChange={setTokenEnv}
              />
              <JiraChoices
                site={{ baseUrl, projectKey, emailEnv, tokenEnv }}
                secretNames={secretNames}
                onProject={setProjectKey}
                teamField={teamField}
                onTeamField={(id) => {
                  setTeamField(id);
                  setTeamIds(null);
                }}
                onTeamIds={setTeamIds}
              />
              <div className="setting-field">
                <label htmlFor="tracker-mapping">How features, slices and tasks lie in Jira</label>
                <select
                  id="tracker-mapping"
                  value={mapping}
                  onChange={(event) => setMapping(event.target.value)}
                >
                  <option value="">
                    Not set (features are epics, slices are stories, tasks are sub-tasks)
                  </option>
                  <option value="slice-epic">
                    The book's: features are initiatives, slices are epics, tasks are tasks
                  </option>
                  <option value="feature-epic">
                    Features are epics, slices are stories, tasks are sub-tasks
                  </option>
                  <option value="feature-link">
                    Features are epics, slices are stories, tasks are tasks tied to their slice by a link
                  </option>
                </select>
              </div>
              {mapping === 'feature-link' && (
                <div className="setting-field">
                  <label htmlFor="tracker-task-link">Link type that ties a task to its slice</label>
                  <input
                    id="tracker-task-link"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Relates"
                    value={taskLink}
                    onChange={(event) => setTaskLink(event.target.value)}
                  />
                </div>
              )}
              <StatusMapFields
                rows={rows}
                onRows={setRows}
                stages={settings.statusStages}
                problems={problems}
                lookup={lookup}
              />
            </>
          )}
        </>
      )}
    </Panel>
  );
}

// --- Source control (GitHub has a form of its own; GitLab and the rest are drawn from the registry) -----

function GithubPanel({ settings, onSaved, secretNames = [] }: PanelProps) {
  const current = asObject(settings.sections.sourceControl);
  const usesApp = current.app !== undefined;
  const [kind, setKind] = useState<string>(asText(current.kind) || 'none');
  const [apiUrl, setApiUrl] = useState(asText(current.apiUrl) || 'https://api.github.com');
  const [tokenEnv, setTokenEnv] = useState(asText(current.tokenEnv));
  const [repos, setRepos] = useState(asLines(current.repos));
  const wording = describer(settings, 'sourceControl', 'github');
  const other = fieldsOf(settings, 'sourceControl', kind);
  const generic = useGenericFields(current, kind, other);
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
        : kind === 'none'
          ? { kind: 'none' }
          : generic.build();
  return (
    <Panel
      id="section-sourceControl"
      title="Source control"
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
          <BackendPicker
            settings={settings}
            category="sourceControl"
            kind={kind}
            currentKind={asText(current.kind) || 'none'}
            problems={problems}
            onKind={(next) => {
              setKind(next);
              generic.reset();
            }}
          />
          {kind !== 'github' && kind !== 'none' && kind !== 'memory' && (
            <GenericFields
              category="sourceControl"
              kind={kind}
              fields={other}
              state={generic}
              problems={problems}
              names={secretNames}
            />
          )}
          {kind === 'github' && (
            <>
              <Text
                {...wording('apiUrl')}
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
                <SecretSelect
                  {...wording('tokenEnv')}
                  path="sourceControl.tokenEnv"
                  problems={problems}
                  value={tokenEnv}
                  names={secretNames}
                  help={secretHelp('sourceControl', 'github', 'tokenEnv')}
                  onChange={setTokenEnv}
                />
              )}
              {!usesApp && (
                <RepoPicker
                  chosen={lines(repos)}
                  onChange={(next) => setRepos(next.join('\n'))}
                  apiUrl={apiUrl}
                  tokenEnv={tokenEnv}
                  secretNames={secretNames}
                />
              )}
              <Lines
                {...wording('repos')}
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

/**
 * A part whose settings are drawn entirely from the server's description of them: the one for
 * pages (Confluence) and the one for chat posts. A backend added later gets a working form here
 * with no change to this file.
 */
function DescribedPanel({
  settings,
  onSaved,
  secretNames = [],
  category,
  id,
  title,
  intro,
}: PanelProps & {
  category: 'documents' | 'deployments' | 'notifier' | 'observability' | 'flagService' | 'agent';
  id: string;
  title: string;
  intro: ReactNode;
}) {
  const current = asObject(settings.sections[category]);
  const absentWhenNone = settings.backends[category]?.absentWhenNone === true;
  const [kind, setKind] = useState<string>(asText(current.kind) || 'none');
  const fields = fieldsOf(settings, category, kind);
  const generic = useGenericFields(current, kind, fields);
  const build = () => (kind === 'none' ? (absentWhenNone ? null : { kind: 'none' }) : generic.build());
  return (
    <Panel
      id={id}
      title={title}
      section={category}
      settings={settings}
      build={build}
      onSaved={onSaved}
      known={[`${category}.kind`, ...fields.map((field) => `${category}.${field.path}`)]}
      intro={intro}
    >
      {(problems) => (
        <>
          <BackendPicker
            settings={settings}
            category={category}
            kind={kind}
            currentKind={asText(current.kind) || 'none'}
            problems={problems}
            onKind={(next) => {
              setKind(next);
              generic.reset();
            }}
          />
          {kind !== 'none' && (
            <GenericFields
              category={category}
              kind={kind}
              fields={fields}
              state={generic}
              problems={problems}
              names={secretNames}
            />
          )}
        </>
      )}
    </Panel>
  );
}

function ConfluencePanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="documents"
      id="section-documents"
      title="Documents"
      intro={
        <p>
          Where linked pages are read from, for specifying work. You can leave it out. The account used reads
          for everyone, so list only spaces that everyone here may read.
        </p>
      }
    />
  );
}

function AgentPanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="agent"
      id="section-agent"
      title="Agent"
      intro={
        <p>
          The model that answers the model half of the checks: the plan check and the review. You can leave it
          out, and the checks then run their rules only. Rangefinder asks the model over its API, once for
          each prompt; the model has no tools and reads nothing but the prompt, and its answer is only advice.
          The key is a secret kept under Secrets with "A model's key" for what it is for, and named here.
        </p>
      }
    />
  );
}

function FlagServicePanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="flagService"
      id="section-flagService"
      title="Flag service"
      intro={
        <p>
          Where your flags are switched, so that what the service says can be shown beside what people record
          on a slice. You can leave it out. Rangefinder only reads: it never switches a flag, and what it
          reads never replaces a record. The access token is a secret: it is kept under Secrets, and named
          here.
        </p>
      }
    />
  );
}

function DeploymentsPanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="deployments"
      id="section-deployments"
      title="Deployments"
      intro={
        <p>
          Where deployments to production are read from (GitHub or GitLab), for the delivery measures, "what
          changed" beside an incident and the deployment board. You can leave it out. It only reads: nothing
          is deployed, approved or moved, and what a person has recorded is never replaced without saying so.
          The token is a secret: it is kept under Secrets, and named here.
        </p>
      }
    />
  );
}

function NotifierPanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="notifier"
      id="section-notifier"
      title="Chat posts"
      intro={
        <p>
          Where the morning summary is posted, if you want it posted. Left as nothing, it is only shown in the
          app. The address of the chat channel is a secret: it is kept under Secrets, and named here.
        </p>
      }
    />
  );
}

function ObservabilityPanel(props: PanelProps) {
  return (
    <DescribedPanel
      {...props}
      category="observability"
      id="section-observability"
      title="Alerts and measures"
      intro={
        <p>
          Where a first diagnosis reads the alerts that are firing and a few measures, to put beside what
          changed. You can leave it out. It only reads. The measures themselves (their names and queries) are
          set on the <Link to="/settings">Settings</Link> page, by an admin: no ticket or model ever writes
          one. The token is a secret: it is kept under Secrets, and named here.
        </p>
      }
    />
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

function SignInPanel({ settings, onSaved, secretNames = [] }: PanelProps) {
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
  const [hours, setHours] = useState(
    typeof current.sessionHours === 'number' ? String(current.sessionHours) : '',
  );
  const [idle, setIdle] = useState(
    typeof current.idleMinutes === 'number' ? String(current.idleMinutes) : '',
  );
  const [needMfa, setNeedMfa] = useState(current.requireMfa === true);
  const [amr, setAmr] = useState(asLines(current.mfaAmrValues));
  const [acr, setAcr] = useState(asLines(current.mfaAcrValues));
  const needMfaId = useId();
  /** What the person typed for the two session limits, left out when blank so the default stands. */
  const sessionFields = () => ({
    ...(hours.trim() !== '' ? { sessionHours: Number(hours) } : {}),
    ...(idle.trim() !== '' ? { idleMinutes: Number(idle) } : {}),
  });
  const callback = settings.hosts[0] ? `https://${settings.hosts[0]}/auth/callback` : '';
  const build = () => {
    if (choice === 'platform')
      return { ...(isPlatform ? current : {}), kind: 'platform', ...sessionFields() };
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
      ...sessionFields(),
      requireMfa: needMfa,
      ...(lines(amr).length > 0 ? { mfaAmrValues: lines(amr) } : {}),
      ...(lines(acr).length > 0 ? { mfaAcrValues: lines(acr) } : {}),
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
          {choice === 'platform' && (
            <p>
              People sign in through the platform, with an address it has verified. Only the admins and the
              people listed under Members may come in.
            </p>
          )}
          <Text
            label="Longest a sign-in lasts (hours)"
            hint="Whatever else happens, a session ends this long after signing in. An admin of the platform may set a lower limit than you can choose."
            path="identity.sessionHours"
            problems={problems}
            value={hours}
            onChange={setHours}
            type="number"
          />
          <Text
            label="Sign out after this many idle minutes (0 for never)"
            hint="A session that is not used for this long ends. People can see and end their own sessions, and an admin can end anyone's."
            path="identity.idleMinutes"
            problems={problems}
            value={idle}
            onChange={setIdle}
            type="number"
          />
          {choice === 'platform' ? null : (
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
              <SecretSelect
                label="Name of the secret that holds the client secret"
                hint="A name, not the secret. Set its value under Secrets, above, first."
                path="identity.clientSecretEnv"
                problems={problems}
                value={clientSecretEnv}
                names={secretNames}
                help={secretHelp('identity', 'oidc', 'clientSecretEnv')}
                onChange={setClientSecretEnv}
              />
              <SecretSelect
                label="Name of the secret that signs sessions"
                hint="A name. Its value should be a long random text of 32 characters or more."
                path="identity.sessionSecretEnv"
                problems={problems}
                value={sessionSecretEnv}
                names={secretNames}
                help={secretHelp('identity', 'oidc', 'sessionSecretEnv')}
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
              <div className="setting-field">
                <p>
                  <label htmlFor={needMfaId}>
                    <input
                      id={needMfaId}
                      type="checkbox"
                      checked={needMfa}
                      onChange={(event) => setNeedMfa(event.target.checked)}
                    />{' '}
                    Refuse a sign-in unless the provider says a second factor was used
                  </label>
                </p>
                <p className="muted">
                  This relies on what the provider says in its <code>amr</code> or <code>acr</code> claim. It
                  is not checked against any provider by Rangefinder, so try it with one person first.
                </p>
              </div>
              {needMfa && (
                <>
                  <Lines
                    label="Values of amr that count as a second factor, one on each line (optional)"
                    hint="Left empty, only mfa counts. Others people use: otp, hwk, swk."
                    path="identity.mfaAmrValues"
                    problems={problems}
                    value={amr}
                    onChange={setAmr}
                    rows={2}
                  />
                  <Lines
                    label="Values of acr that count as a second factor, one on each line (optional)"
                    hint="The provider's own words for a sign-in that used one. Left empty, only amr is looked at."
                    path="identity.mfaAcrValues"
                    problems={problems}
                    value={acr}
                    onChange={setAcr}
                    rows={2}
                  />
                </>
              )}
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

const allModules = (value: boolean): Record<string, boolean> =>
  Object.fromEntries(Object.keys(MODULE_WORDS).map((name) => [name, value]));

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
          <p>
            <button type="button" className="button" onClick={() => setOn(allModules(true))}>
              Select all
            </button>{' '}
            <button type="button" className="button" onClick={() => setOn(allModules(false))}>
              Clear all
            </button>
          </p>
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
      <details className="fold-body">
        <summary>Show</summary>
        <p className="muted">
          Each setting above names a secret; the secret itself is kept apart, under Secrets at the top, and
          cannot be shown again. A name that is not set yet stops the setting that names it from being saved.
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
      </details>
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
      <details className="fold-body">
        <summary>Show</summary>
        <p className="muted">
          The last five settings that were replaced are kept, so a change can be taken back in one step.
          Taking one back is itself a change that can be taken back.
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
                    <td>{sectionWords(entry.sections, settings)}</td>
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
      </details>
    </section>
  );
}

interface PanelProps {
  settings: TenantSettings;
  onSaved: (settings: TenantSettings) => void;
  /** The names of the secrets that are set, to choose from. */
  secretNames?: readonly string[];
}

const read = () => call('GET', '/api/tenant-settings', TenantSettingsSchema);

/** The parts of the tenant's settings that each tab of the Settings area shows; 'all' is the whole page. */
export type TenantPart = 'all' | 'connections' | 'people' | 'checks';

export function TenantSettingsPage({
  part = 'all',
  bare = false,
}: {
  part?: TenantPart;
  bare?: boolean;
} = {}) {
  usePageTitle('Connections');
  const shows = (one: Exclude<TenantPart, 'all'>) => part === 'all' || part === one;
  const { state, retry } = useLoad(read);
  const [fresh, setFresh] = useState<{ over: unknown; now: TenantSettings } | null>(null);
  const loaded = state.status === 'loaded' ? state.data : null;
  const settings = fresh && fresh.over === loaded ? fresh.now : loaded;
  // What was last read stays, whatever a later read does: a failed one must not take the forms away.
  const last = useRef<TenantSettings | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [secretNames, setSecretNames] = useState<string[]>([]);
  const [modelKeyNames, setModelKeyNames] = useState<string[]>([]);
  if (settings) last.current = settings;
  const shown = last.current;

  if (!shown) {
    return (
      <section className={bare ? undefined : 'page'}>
        {!bare && <PageHeader title="Connections" />}
        {state.status === 'failed' ? (
          state.error instanceof ApiError &&
          (state.error.code === 'not_available' || state.error.status === 404) ? (
            <p className="notice">
              These settings are not changed from the app on this server. See{' '}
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
    <section className={bare ? undefined : 'page'}>
      {!bare && <PageHeader title="Connections" />}
      {shows('connections') && (
        <>
          <p className="muted">
            What your organisation connects to, who its admins are, how people sign in and which parts are on.
            Each part is checked before it is saved and takes effect at once. The secrets these settings name
            are kept under Secrets at the top, and are never shown again once saved. The rest of the settings
            are on the <Link to="/settings">Settings</Link> page.
          </p>
          <p className="muted">
            Start with the secrets: add the tokens and the account email first, then choose them in the
            settings below. When you add a secret for a setting, choose "A connection" for what it is for.
          </p>
          <SecretsSection
            onChanged={() => retry()}
            onNames={setSecretNames}
            onModelKeyNames={setModelKeyNames}
          />
          <SecretNames uses={shown.secrets} />
          {shown.notRunning !== null && (
            <p className="notice notice-error" role="alert">
              The saved connections are not in use, so the app is showing sample data. {shown.notRunning}
            </p>
          )}
          <JiraPanel key={`jira-${key}`} settings={shown} onSaved={saved} secretNames={secretNames} />
          <GithubPanel key={`github-${key}`} settings={shown} onSaved={saved} secretNames={secretNames} />
          <ConfluencePanel
            key={`confluence-${key}`}
            settings={shown}
            onSaved={saved}
            secretNames={secretNames}
          />
          <FlagServicePanel
            key={`flagService-${key}`}
            settings={shown}
            onSaved={saved}
            secretNames={secretNames}
          />
          <AgentPanel key={`agent-${key}`} settings={shown} onSaved={saved} secretNames={modelKeyNames} />
          <DeploymentsPanel
            key={`deployments-${key}`}
            settings={shown}
            onSaved={saved}
            secretNames={secretNames}
          />
          <NotifierPanel key={`notifier-${key}`} settings={shown} onSaved={saved} secretNames={secretNames} />
          <ObservabilityPanel
            key={`observability-${key}`}
            settings={shown}
            onSaved={saved}
            secretNames={secretNames}
          />
          <ModulesPanel key={`modules-${key}`} settings={shown} onSaved={saved} />
        </>
      )}
      {part === 'people' && <SecretNamesReader onNames={setSecretNames} />}
      {shows('people') && (
        <>
          <AdminsPanel key={`admins-${key}`} settings={shown} onSaved={saved} />
          <SignInPanel key={`identity-${key}`} settings={shown} onSaved={saved} secretNames={secretNames} />
          {shown.sections.identity !== undefined && asObject(shown.sections.identity).kind === 'platform' && (
            <MembersPanel key={`members-${key}`} settings={shown} onSaved={saved} />
          )}
        </>
      )}
      {shows('checks') && (
        <>
          <Versions
            settings={shown}
            onChanged={(now) => {
              saved(now);
              setEpoch((n) => n + 1);
            }}
          />
        </>
      )}
    </section>
  );
}

/** The connections in a few lines, for the Settings overview: which are set up and which are not. */
export function ConnectionsSummary() {
  const { state } = useLoad(read);
  if (state.status !== 'loaded') return null;
  const settings = state.data;
  const parts = [
    'tracker',
    'sourceControl',
    'documents',
    'flagService',
    'agent',
    'deployments',
    'notifier',
    'observability',
  ];
  return (
    <ul className="overview-list" aria-label="Connections">
      {parts.map((part) => {
        const set = settings.notRunning === null && isConfigured(settings.sections[part]);
        return (
          <li key={part}>
            <span>{SECTION_WORDS[part]}</span>
            <span className={set ? 'overview-set' : 'muted'}>{set ? 'Set up' : 'Not set up'}</span>
          </li>
        );
      })}
    </ul>
  );
}
