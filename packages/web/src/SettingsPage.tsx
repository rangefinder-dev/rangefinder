import {
  createContext,
  type FormEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation } from 'react-router';
import type { z } from 'zod';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { foldedByDefault } from './fold';
import { errorMessage, LoadError, Loading, TableRegion, useLoad, usePageTitle } from './load';
import { MovesEnabledContext } from './moves';
import {
  AdminSuggestionSchema,
  type AuditResponse,
  AuditResponseSchema,
  BoardLimitSuggestionSchema,
  DriftReportSchema,
  FieldSuggestionSchema,
  IdentityDiscoverySchema,
  MainLineSuggestionSchema,
  ModelTestResponseSchema,
  PlatformStoriesSuggestionSchema,
  RepoSuggestionSchema,
  ReposTestResponseSchema,
  type SecretPurpose,
  type SecretsResponse,
  SecretsResponseSchema,
  type Setting,
  type SettingHint,
  SettingsErrorSchema,
  type SettingsResponse,
  SettingsResponseSchema,
  StatusMapSuggestionSchema,
  TeamIdSuggestionSchema,
  UnlinkedSlicesSchema,
} from './settings-contract';
import { TelemetrySection } from './TelemetrySection';
import { TenantSettingsContext } from './tenant-settings-context';
import { PageHeader } from './ui/PageHeader';
import { hostedWords } from './wording';

/**
 * The settings an admin may change from the app, the vault of secrets, and the history of both.
 * Everyone can read the settings; only an admin is shown anything to edit, and the server checks
 * again on every change. Everything shown here is plain text, whoever wrote it.
 */

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** A refused change, with where and why when the server said. */
export class ChangeError extends ApiError {
  readonly issues: { path: string; message: string }[];
  constructor(status: number, code: string, issues: { path: string; message: string }[] = []) {
    super(status, code);
    this.issues = issues;
  }
}

export async function call<T>(
  method: 'GET' | 'PUT' | 'DELETE' | 'POST',
  path: string,
  schema: Parser<T>,
  body?: unknown,
): Promise<T> {
  const writing = method !== 'GET';
  let response: Response;
  try {
    response = await fetch(path, {
      ...(writing ? { method } : {}),
      headers: {
        accept: 'application/json',
        // Every change says it is JSON, a DELETE included: that is what the server asks of a write.
        ...(writing ? { 'content-type': 'application/json' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ChangeError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  // A setting may have changed: what the other pages hold was made with the old one.
  if (writing) forgetAfterWrite();
  if (!response.ok) {
    const refusal = SettingsErrorSchema.safeParse(answer);
    throw new ChangeError(
      response.status,
      refusal.success ? refusal.data.error : 'unknown',
      refusal.success ? refusal.data.issues : [],
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ChangeError(response.status, 'bad_response');
  return parsed.data;
}

const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,99}$/;
const SECRET_NAME_RULE =
  'A name is upper-case letters, digits and underscores, starting with a letter, such as MODEL_API_KEY.';

/** Why a change was refused, in words. */
/** What the code host in use can help with. Until the page has read it: GitHub, as it was. */
type SourceHelp = SettingsResponse['sourceControl'];
const GITHUB_HELP: SourceHelp = { label: 'GitHub', repos: true, mainLine: true, admins: true, drift: true };
const SourceHelpContext = createContext<SourceHelp>(GITHUB_HELP);
/** What is said, beside a button that is off, of a code host that cannot do what it asks. */
const NOT_AVAILABLE = 'Not available for this source control.';

/** A button that suggests from the code host, or says plainly that this one cannot. */
function SuggestButton({
  can,
  busy,
  onClick,
  name,
  children,
}: {
  can: boolean;
  busy: boolean;
  onClick: () => void;
  name?: string;
  children?: ReactNode;
}) {
  const reason = useId();
  const help = useContext(SourceHelpContext);
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={!can}
        aria-disabled={busy || !can}
        aria-describedby={can ? undefined : reason}
        onClick={onClick}
      >
        {children ?? `Suggest from ${name ?? help.label ?? 'source control'}`}
      </button>
      {!can && (
        <span id={reason} className="muted">
          {' '}
          {NOT_AVAILABLE}
        </span>
      )}
    </>
  );
}

export function whyRefused(error: unknown): string {
  return hostedWords(whyRefusedRaw(error));
}

function whyRefusedRaw(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong in the page';
  switch (error.code) {
    case 'not_admin':
      return 'Only an admin can change this. Admins are listed in the config file.';
    case 'no_store':
      return 'No store is configured, so nothing can be changed here.';
    case 'store_unavailable':
      return 'The store could not be used just now, so nothing was changed. Try again.';
    case 'setting_not_applicable':
      return 'This setting does not apply here.';
    case 'unknown_setting':
      return 'The server does not know this setting: the page and the server are different versions. Reload.';
    case 'invalid_setting':
      return 'That value does not fit the setting.';
    case 'bad_request':
      return 'The server could not read what was sent.';
    case 'bad_secret_name':
      return SECRET_NAME_RULE;
    case 'bad_secret_value':
      return 'A value must be text of 1 to 8192 bytes.';
    case 'too_many_secrets':
      return 'The vault is full: delete a secret first.';
    case 'secret_not_found':
      return 'That secret is no longer there.';
    case 'secret_in_use':
      return 'A setting under Connections uses this secret. Change that setting first, or save the secret again to replace its value.';
    default:
      return errorMessage(error);
  }
}

/** Times are shown to the minute in UTC, as the gate log shows them, so they read alike for everyone. */
const when = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

/** A key of a setting as words: "in-build" is "In build". */
/** Where a value that the app did not change came from: the file, or for some parts the book's suggestion. */
function sourceOfFile(suggested: readonly string[]): string {
  return hostedWords(sourceOfFileRaw(suggested));
}

function sourceOfFileRaw(suggested: readonly string[]): string {
  if (suggested.length === 0) return 'From the config file.';
  const names = suggested.map(words);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${list}: suggested by the book, in use because no limit is set for ${names.length === 1 ? 'it' : 'them'}. The rest: from the config file.`;
}

function words(key: string): string {
  // The stage's identifier keeps its first spelling; the book now calls it selected.
  if (key === 'being-sliced') return 'Selected';
  // The limit's key keeps its first spelling; the column it limits is Planning.
  if (key === 'ready') return 'Planning';
  const spaced = key.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A stage as the file writes it, spaced and capitalised: "in-build" is "In build". Not `words`, which names a column. */
const stageName = (stage: string): string => {
  const spaced = stage.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One value, as text. */
function plain(value: unknown, hint: SettingHint): string {
  if (value === null || value === undefined) {
    return hint.kind === 'number' || hint.kind === 'number-map' ? 'No limit' : 'Not set';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return JSON.stringify(value);
}

function ShownValue({ value, hint }: { value: unknown; hint: SettingHint }) {
  if ((hint.kind === 'number-map' || hint.kind === 'text-map') && isRecord(value)) {
    return (
      <dl className="facts">
        {hint.keys.map((key) => (
          <div key={key}>
            <dt>{words(key)}</dt>
            <dd>{plain(value[key], hint)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  if (
    (hint.kind === 'text-list' || hint.kind === 'repo-list' || hint.kind === 'branch-list') &&
    Array.isArray(value)
  ) {
    return <p className="setting-value">{value.length === 0 ? 'None' : value.map(String).join(', ')}</p>;
  }
  if (hint.kind === 'model' && isRecord(value)) {
    return (
      <p className="setting-value">
        {`${String(value.model)} (${String(value.provider)}) at ${String(value.baseUrl)}, with its key in the secret ${String(value.keySecret)}`}
      </p>
    );
  }
  if (hint.kind === 'repos' && isRecord(value)) {
    const rows = Object.entries(value);
    if (rows.length === 0) return <p className="setting-value">None</p>;
    return (
      <ul className="setting-value">
        {rows.map(([name, repo]) => (
          <li key={name}>
            {name}: {isRecord(repo) ? String(repo.url) : ''}
            {isRecord(repo) && repo.ref ? ` at ${String(repo.ref)}` : ''}
          </li>
        ))}
      </ul>
    );
  }
  if (hint.kind === 'team-ids' && isRecord(value)) {
    const rows = Object.entries(value);
    if (rows.length === 0) return <p className="setting-value">None</p>;
    return (
      <dl className="facts">
        {rows.map(([team, id]) => (
          <div key={team}>
            <dt>{team}</dt>
            <dd>{String(id)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  if (hint.kind === 'measures' && Array.isArray(value)) {
    if (value.length === 0) return <p className="setting-value">None</p>;
    return (
      <ul className="setting-value">
        {value.map((one, row) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place
          <li key={row}>
            {isRecord(one)
              ? `${String(one.label)} [${String(one.name)}]: ${String(one.query)}${one.unit ? ` (${String(one.unit)})` : ''}, ${one.mode === 'instant' ? 'one value at the moment' : 'a series around the moment'}`
              : ''}
          </li>
        ))}
      </ul>
    );
  }
  if (hint.kind === 'status-map' && isRecord(value)) {
    const rows = Object.entries(value);
    if (rows.length === 0) return <p className="setting-value">None</p>;
    return (
      <dl className="facts">
        {rows.map(([status, stage]) => (
          <div key={status}>
            <dt>{status}</dt>
            <dd>{stageName(String(stage) === 'being-sliced' ? 'selected' : String(stage))}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return <p className="setting-value">{plain(value, hint)}</p>;
}

const MODEL_PARTS = ['provider', 'baseUrl', 'model', 'keySecret'] as const;
const REPO_PARTS = ['name', 'url', 'ref'] as const;
const MEASURE_PARTS = ['name', 'label', 'query', 'unit', 'mode'] as const;
/** How many rows of repos the boxes hold: one past the highest row any box belongs to. */
const repoRows = (each: Record<string, string>): number =>
  Object.keys(each).reduce((most, part) => Math.max(most, Number.parseInt(part, 10) + 1 || 0), 0);

/** How many rows of statuses the boxes hold: one past the highest row any box belongs to. */
const statusRows = (each: Record<string, string>): number =>
  Object.keys(each).reduce((most, part) => Math.max(most, Number.parseInt(part, 10) + 1 || 0), 0);

/** What is in the form's boxes: text throughout, as boxes hold. */
type Draft = { one: string; each: Record<string, string> };

function draftOf(setting: Setting): Draft {
  const { hint, value } = setting;
  const text = (item: unknown): string => (item === null || item === undefined ? '' : String(item));
  if (hint.kind === 'number') return { one: text(value), each: {} };
  if (hint.kind === 'text-list' || hint.kind === 'repo-list' || hint.kind === 'branch-list') {
    return { one: Array.isArray(value) ? value.map(String).join('\n') : '', each: {} };
  }
  if (hint.kind === 'number-map' || hint.kind === 'text-map') {
    const held = isRecord(value) ? value : {};
    return { one: '', each: Object.fromEntries(hint.keys.map((key) => [key, text(held[key])])) };
  }
  if (hint.kind === 'model') {
    const held = isRecord(value) ? value : {};
    return {
      one: '',
      each: Object.fromEntries(
        MODEL_PARTS.map((part) => [part, text(held[part]) || (part === 'provider' ? 'anthropic' : '')]),
      ),
    };
  }
  if (hint.kind === 'repos') {
    const rows = isRecord(value) ? Object.entries(value) : [];
    const each: Record<string, string> = {};
    rows.forEach(([name, repo], row) => {
      each[`${row}.name`] = name;
      each[`${row}.url`] = isRecord(repo) ? text(repo.url) : '';
      each[`${row}.ref`] = isRecord(repo) ? text(repo.ref) : '';
    });
    return { one: '', each };
  }
  if (hint.kind === 'team-ids') {
    const each: Record<string, string> = {};
    (isRecord(value) ? Object.entries(value) : []).forEach(([team, id], row) => {
      each[`${row}.status`] = team;
      each[`${row}.stage`] = text(id);
    });
    return { one: '', each };
  }
  if (hint.kind === 'status-map') {
    const each: Record<string, string> = {};
    (isRecord(value) ? Object.entries(value) : []).forEach(([status, stage], row) => {
      each[`${row}.status`] = status;
      each[`${row}.stage`] = stage === 'being-sliced' ? 'selected' : text(stage);
    });
    return { one: '', each };
  }
  if (hint.kind === 'measures') {
    const each: Record<string, string> = {};
    (Array.isArray(value) ? value : []).forEach((one, row) => {
      const held = isRecord(one) ? one : {};
      for (const part of MEASURE_PARTS) each[`${row}.${part}`] = text(held[part]);
      if (each[`${row}.mode`] === '') each[`${row}.mode`] = 'range';
    });
    return { one: '', each };
  }
  if (hint.kind === 'secret-name' || hint.kind === 'field-id') return { one: text(value), each: {} };
  if (hint.kind === 'flag') return { one: value === true ? 'on' : 'off', each: {} };
  return { one: JSON.stringify(value, null, 2) ?? '', each: {} };
}

const rangeRule = (hint: { min: number; max: number; nullable: boolean }): string =>
  hint.nullable
    ? `Must be a whole number from ${hint.min} to ${hint.max}, or empty for no limit.`
    : `Must be a whole number from ${hint.min} to ${hint.max}.`;

/** The number in a box, null for an empty box that may be empty, or undefined when it is neither. */
function numberIn(
  text: string,
  hint: { min: number; max: number; nullable: boolean },
): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return hint.nullable ? null : undefined;
  if (!/^\d{1,9}$/.test(trimmed)) return undefined;
  const number = Number(trimmed);
  return number >= hint.min && number <= hint.max ? number : undefined;
}

/** The value the boxes say, or which boxes are wrong. The key of a wrong box is its part of the value; '' is the one box. */
function readDraft(draft: Draft, hint: SettingHint): { value: unknown } | { errors: Record<string, string> } {
  if (hint.kind === 'number') {
    const number = numberIn(draft.one, hint);
    return number === undefined ? { errors: { '': rangeRule(hint) } } : { value: number };
  }
  if (hint.kind === 'number-map') {
    const errors: Record<string, string> = {};
    const value: Record<string, number | null> = {};
    for (const key of hint.keys) {
      const number = numberIn(draft.each[key] ?? '', hint);
      if (number === undefined) errors[key] = rangeRule(hint);
      else value[key] = number;
    }
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'text-list' || hint.kind === 'repo-list' || hint.kind === 'branch-list') {
    return {
      value: draft.one
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    };
  }
  if (hint.kind === 'text-map') {
    const value: Record<string, string> = {};
    for (const key of hint.keys) {
      const text = (draft.each[key] ?? '').trim();
      if (text !== '') value[key] = text;
    }
    return { value };
  }
  if (hint.kind === 'model') {
    const errors: Record<string, string> = {};
    const value: Record<string, string> = {};
    for (const part of MODEL_PARTS) {
      const text = (draft.each[part] ?? '').trim();
      if (text === '')
        errors[part] = part === 'keySecret' ? 'Choose the secret that holds the key.' : 'Must not be empty.';
      value[part] = text;
    }
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'repos') {
    const errors: Record<string, string> = {};
    const value: Record<string, { url: string; ref?: string }> = {};
    for (let row = 0; row < repoRows(draft.each); row += 1) {
      const [name, url, ref] = REPO_PARTS.map((part) => (draft.each[`${row}.${part}`] ?? '').trim());
      // A row with no name is a row taken out.
      if (!name) continue;
      if (Object.hasOwn(value, name)) errors[`${row}.name`] = 'This name is used on another row.';
      if (!url) errors[`${row}.url`] = 'Must be the address of the repo, such as https://host/owner/repo.';
      value[name] = { url: url ?? '', ...(ref ? { ref } : {}) };
    }
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'team-ids') {
    const errors: Record<string, string> = {};
    const value: Record<string, string> = {};
    for (let row = 0; row < statusRows(draft.each); row += 1) {
      const team = (draft.each[`${row}.status`] ?? '').trim();
      const id = (draft.each[`${row}.stage`] ?? '').trim();
      // A row with no team is a row taken out.
      if (team === '') continue;
      if (id === '') errors[`${row}.stage`] = 'Enter the id Jira gives this team.';
      if (Object.keys(value).some((one) => one.toLowerCase() === team.toLowerCase())) {
        errors[`${row}.status`] = 'This team is on another row (letter case is ignored).';
      }
      value[team] = id;
    }
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'status-map') {
    const errors: Record<string, string> = {};
    const value: Record<string, string> = {};
    for (let row = 0; row < statusRows(draft.each); row += 1) {
      const status = (draft.each[`${row}.status`] ?? '').trim();
      const stage = (draft.each[`${row}.stage`] ?? '').trim();
      // A row with no status is a row taken out.
      if (status === '') continue;
      if (Object.keys(value).some((one) => one.toLowerCase() === status.toLowerCase())) {
        errors[`${row}.status`] = 'This status is on another row (letter case is ignored).';
      }
      if (!hint.stages.includes(stage)) errors[`${row}.stage`] = 'Choose a stage.';
      value[status] = stage;
    }
    if (Object.keys(value).length === 0 && Object.keys(errors).length === 0) {
      errors[''] = 'Map at least one Jira status to a stage.';
    }
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'measures') {
    const errors: Record<string, string> = {};
    const value: Array<Record<string, unknown>> = [];
    for (let row = 0; row < statusRows(draft.each); row += 1) {
      const part = (name: (typeof MEASURE_PARTS)[number]): string =>
        (draft.each[`${row}.${name}`] ?? '').trim();
      // A row with no name, words and query at all is a row taken out.
      if (MEASURE_PARTS.every((name) => name === 'mode' || part(name) === '')) continue;
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(part('name'))) {
        errors[`${row}.name`] = 'Lowercase letters, digits and hyphens, such as checkout-errors.';
      } else if (value.some((one) => one.name === part('name'))) {
        errors[`${row}.name`] = 'This name is on another row.';
      }
      if (part('label') === '') errors[`${row}.label`] = 'Say what it is, such as "Checkout error rate".';
      if (part('query') === '') errors[`${row}.query`] = 'Write the query.';
      else if (part('query').length > hint.maxQueryLength) {
        errors[`${row}.query`] = `At most ${hint.maxQueryLength} characters.`;
      }
      value.push({
        name: part('name'),
        label: part('label'),
        query: part('query'),
        unit: part('unit') === '' ? null : part('unit'),
        mode: part('mode') === 'instant' ? 'instant' : 'range',
      });
    }
    if (value.length > hint.maxItems) errors[''] = `At most ${hint.maxItems} measures.`;
    return Object.keys(errors).length > 0 ? { errors } : { value };
  }
  if (hint.kind === 'field-id') {
    const text = draft.one.trim();
    if (text === '') return { value: null };
    return /^[A-Za-z][A-Za-z0-9_]*$/.test(text)
      ? { value: text }
      : { errors: { '': 'Must be a Jira field id such as customfield_10001, or empty for none.' } };
  }
  if (hint.kind === 'secret-name') return { value: draft.one.trim() === '' ? null : draft.one.trim() };
  if (hint.kind === 'flag') return { value: draft.one === 'on' };
  try {
    return { value: JSON.parse(draft.one) };
  } catch {
    return { errors: { '': 'Must be a value written as JSON.' } };
  }
}

/** What the server refused, put beside the box each part is about. */
function errorsFrom(error: ChangeError, hint: SettingHint): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    if (hint.kind === 'number') errors[''] = rangeRule(hint);
    else if (hint.kind === 'number-map') {
      const key = hint.keys.includes(issue.path) ? issue.path : '';
      errors[key] = key === '' ? issue.message : rangeRule(hint);
    } else if (hint.kind === 'text-map') {
      errors[hint.keys.includes(issue.path) ? issue.path : ''] = issue.message;
    } else if (hint.kind === 'text-list' || hint.kind === 'repo-list' || hint.kind === 'branch-list') {
      const line = /^\d+$/.test(issue.path) ? `Line ${Number(issue.path) + 1}: ` : '';
      errors[''] = [errors[''], `${line}${issue.message}`].filter(Boolean).join(' ');
    } else if (hint.kind === 'model') {
      const part = (MODEL_PARTS as readonly string[]).includes(issue.path) ? issue.path : '';
      errors[part] = `This ${issue.message}.`.replace(/\.\.$/, '.');
    } else if (hint.kind === 'measures') {
      const row = /^(\d+)\./.exec(issue.path);
      errors[''] = [errors[''], `${row ? `Row ${Number(row[1]) + 1}: ` : ''}${issue.message}.`]
        .filter(Boolean)
        .join(' ');
    } else if (hint.kind === 'repos') {
      // The server says which repo by its name; the rows here are numbered, so it is said in one line.
      errors[''] = [errors[''], `${issue.path}: ${issue.message}.`].filter(Boolean).join(' ');
    } else errors[''] = issue.message;
  }
  return errors;
}

function Field({
  label,
  hint,
  note,
  error,
  children,
}: {
  label: string;
  hint?: string | undefined;
  /** Something the person should know about this box that is not a mistake of theirs. */
  note?: string | undefined;
  error?: string | undefined;
  /** Given the ids to wire the box to its label, its hint and its error. */
  children: (wiring: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const noteId = `${id}-note`;
  const describedBy = [hint ? hintId : null, note ? noteId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="setting-field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': describedBy || undefined, 'aria-invalid': error !== undefined })}
      {hint && (
        <p className="muted" id={hintId}>
          {hint}
        </p>
      )}
      {note && (
        <p className="notice" id={noteId}>
          {note}
        </p>
      )}
      {error && (
        <p className="field-error" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
}

const partOf = (draft: Draft, part: string): string => (part === '' ? draft.one : (draft.each[part] ?? ''));

/**
 * The boxes after a new value has arrived from the server. A box nobody has typed in shows the new
 * value. A box that holds something typed and not yet saved keeps it, with a note of what the saved
 * value now is: another admin's change must never silently replace what a person is writing.
 */
function merged(typed: Draft, was: Draft, now: Draft): { draft: Draft; notes: Record<string, string> } {
  const notes: Record<string, string> = {};
  const settle = (part: string): string => {
    const mine = partOf(typed, part);
    const theirs = partOf(now, part);
    if (mine === partOf(was, part) || mine === theirs) return theirs;
    const shown = theirs === '' ? 'empty' : theirs.split('\n').join(', ');
    notes[part] =
      `The saved value has changed since you began typing: it is now ${shown}. Saving replaces it with what is in this box.`;
    return mine;
  };
  const one = settle('');
  // Every box there is: those the new value fills and those only the person has filled (a row of
  // repos added and not yet saved).
  const parts = [...new Set([...Object.keys(now.each), ...Object.keys(typed.each)])];
  const each = Object.fromEntries(parts.map((part) => [part, settle(part)]));
  return { draft: { one, each }, notes };
}

/** The names of the secrets in the vault, for choosing one. Read again whenever `version` goes up. */
function useSecretNames(purpose: SecretPurpose | null, version: number): string[] {
  const wanted = purpose !== null;
  const [names, setNames] = useState<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is why it is read again
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    readSecrets().then(
      (answer) => {
        // Only the secrets set for this purpose: any other is not one this setting can use.
        if (current) {
          setNames(
            answer.secrets.filter((secret) => secret.purpose === purpose).map((secret) => secret.name),
          );
        }
      },
      // The list is a convenience: without it, the name in use is still shown and can be kept.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [wanted, purpose, version]);
  return names;
}

/** A secret chosen by name from those in the vault. Only ever a name: a value has no box here. */
function SecretChoice({
  wiring,
  value,
  names,
  none,
  onChange,
}: {
  wiring: { id: string; 'aria-describedby': string | undefined; 'aria-invalid': boolean };
  value: string;
  names: readonly string[];
  /** What the empty choice is called. */
  none: string;
  onChange: (name: string) => void;
}) {
  return (
    <select {...wiring} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{none}</option>
      {value !== '' && !names.includes(value) && (
        <option value={value}>{`${value} (not in the vault)`}</option>
      )}
      {names.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  );
}

const MODEL_LABELS: Record<(typeof MODEL_PARTS)[number], string> = {
  provider: 'Provider',
  baseUrl: 'Base address',
  model: 'Model',
  keySecret: 'Secret that holds the key',
};
const REPO_LABELS: Record<(typeof REPO_PARTS)[number], string> = {
  name: 'Name, as tasks name the repo',
  url: 'Address',
  ref: 'Branch or tag',
};

function SettingForm({
  setting,
  onChanged,
  focusHeading,
  secretsVersion,
}: {
  setting: Setting;
  onChanged: (now: SettingsResponse) => void;
  focusHeading: () => void;
  /** Goes up when the vault changes, so the secrets to choose among are read again. */
  secretsVersion: number;
}) {
  const { hint, key, label } = setting;
  const sourceHelp = useContext(SourceHelpContext);
  // The boxes follow the server: after a save or a return they show what is now in use.
  const held = useMemo(
    () => JSON.stringify([setting.source, setting.value]),
    [setting.source, setting.value],
  );
  const [draft, setDraft] = useState<Draft>(() => draftOf(setting));
  /** The boxes as the value last seen from the server would fill them: what "not typed in" means. */
  const [base, setBase] = useState<Draft>(() => draftOf(setting));
  const [notes, setNotes] = useState<Record<string, string>>({});
  const shown = useRef(held);
  /** Set when this form's own save is what changed the value: the boxes then simply show it. */
  const ownChange = useRef(false);
  if (shown.current !== held) {
    shown.current = held;
    const now = draftOf(setting);
    const next = ownChange.current ? { draft: now, notes: {} } : merged(draft, base, now);
    ownChange.current = false;
    setDraft(next.draft);
    setNotes(next.notes);
    setBase(now);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const secretNames = useSecretNames(
    hint.kind === 'model' ? 'model-key' : hint.kind === 'secret-name' ? hint.purpose : null,
    secretsVersion,
  );

  const edit = (part: string, text: string) => {
    setDraft((now) =>
      part === '' ? { ...now, one: text } : { ...now, each: { ...now.each, [part]: text } },
    );
    setErrors((now) => {
      if (!(part in now)) return now;
      const { [part]: _cleared, ...rest } = now;
      return rest;
    });
    setSaid('');
  };

  const send = async (change: () => Promise<SettingsResponse>, done: string, after?: () => void) => {
    setBusy(true);
    setFailure(null);
    setSaid('');
    try {
      const answer = await change();
      const mine = answer.settings.find((one) => one.key === key);
      ownChange.current = mine !== undefined && JSON.stringify([mine.source, mine.value]) !== shown.current;
      onChanged(answer);
      setNotes({});
      setErrors({});
      setSaid(done);
      after?.();
    } catch (error) {
      const beside = error instanceof ChangeError ? errorsFrom(error, hint) : {};
      setErrors(beside);
      // Said once: beside the boxes when the server said which, and otherwise as one line.
      setFailure(Object.keys(beside).length > 0 ? null : whyRefused(error));
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const read = readDraft(draft, hint);
    if ('errors' in read) {
      setErrors(read.errors);
      setSaid('');
      // The keyboard goes to the first box that needs putting right.
      queueMicrotask(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    void send(
      () =>
        call('PUT', `/api/settings/${encodeURIComponent(key)}`, SettingsResponseSchema, {
          value: read.value,
        }),
      'Saved.',
    );
  };

  const giveBack = () => {
    if (busy) return;
    void send(
      () => call('DELETE', `/api/settings/${encodeURIComponent(key)}`, SettingsResponseSchema),
      "Returned to the config file's value.",
      // The button that was pressed is about to go: the keyboard moves to the setting's heading.
      focusHeading,
    );
  };

  const emptyMeans = 'nullable' in hint && hint.nullable;
  return (
    <form className="setting-form" onSubmit={save} noValidate ref={form}>
      {hint.kind === 'number' && (
        <Field
          label={label}
          hint={emptyMeans ? 'Leave empty for no limit.' : undefined}
          note={notes['']}
          error={errors['']}
        >
          {(wiring) => (
            <input
              {...wiring}
              type="number"
              inputMode="numeric"
              min={hint.min}
              max={hint.max}
              step={1}
              value={draft.one}
              onChange={(event) => edit('', event.target.value)}
            />
          )}
        </Field>
      )}
      {hint.kind === 'number-map' && (
        <fieldset>
          <legend>{label}</legend>
          {emptyMeans && <p className="muted">Leave a box empty for no limit.</p>}
          <div className="setting-fields">
            {hint.keys.map((part) => (
              <Field key={part} label={words(part)} note={notes[part]} error={errors[part]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="number"
                    inputMode="numeric"
                    min={hint.min}
                    max={hint.max}
                    step={1}
                    value={draft.each[part] ?? ''}
                    onChange={(event) => edit(part, event.target.value)}
                  />
                )}
              </Field>
            ))}
          </div>
          {hint.kind === 'number-map' && key === 'board.limits' && (
            <SuggestBoardLimits
              onSuggest={(got) => {
                setDraft((before) => ({
                  ...before,
                  each: {
                    ...before.each,
                    ...Object.fromEntries(
                      Object.entries(got.limits)
                        .filter(([column]) => hint.keys.includes(column))
                        .map(([column, limit]) => [column, String(limit)]),
                    ),
                  },
                }));
                setErrors({});
                const found = Object.keys(got.limits).length;
                setSaid(
                  `${found === 0 ? 'No limit was found' : `${found} ${found === 1 ? 'limit' : 'limits'} filled in`} from ${got.board ? `the board "${got.board.name || got.board.id}"` : 'Jira'}. Other boxes are as they were. ${got.notes.join(' ')} Check it, then save.`,
                );
              }}
            />
          )}
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {(hint.kind === 'text-list' || hint.kind === 'repo-list' || hint.kind === 'branch-list') && (
        <Field
          label={label}
          hint={
            hint.kind === 'repo-list'
              ? sourceHelp.label === 'GitLab'
                ? `One on each line as group/project or group/subgroup/project, ${hint.maxItems} at most, and at least one. Only top-level groups the config file lists can be used.`
                : sourceHelp.label === 'Bitbucket'
                  ? `One on each line as workspace/repository, ${hint.maxItems} at most, and at least one. Only workspaces the config file lists can be used.`
                  : sourceHelp.label === 'Azure Repos'
                    ? `One on each line as project/repository, ${hint.maxItems} at most, and at least one. Only projects the config file lists can be used.`
                    : `One on each line as owner/name, ${hint.maxItems} at most, and at least one. Only owners the config file lists can be used.`
              : hint.kind === 'branch-list'
                ? `One branch name on each line, ${hint.maxItems} at most, and at least one.`
                : `One on each line, ${hint.maxItems} at most. Leave it empty for none.`
          }
          note={notes['']}
          error={errors['']}
        >
          {(wiring) => (
            <textarea
              {...wiring}
              rows={Math.min(hint.maxItems, Math.max(3, draft.one.split('\n').length + 1))}
              value={draft.one}
              onChange={(event) => edit('', event.target.value)}
            />
          )}
        </Field>
      )}
      {hint.kind === 'branch-list' && (
        <SuggestMainLine
          onSuggest={(branches, repos) => {
            setDraft((before) => ({ ...before, one: branches.join('\n') }));
            setErrors({});
            setSaid(
              `Filled in from the default branches of ${repos} ${repos === 1 ? 'repo' : 'repos'}. Check it, then save.`,
            );
          }}
        />
      )}
      {hint.kind === 'repo-list' && (
        <SuggestRepos
          onSuggest={(repos, cut) => {
            const now = draft.one
              .split('\n')
              .map((line) => line.trim())
              .filter((line) => line !== '');
            const have = new Set(now.map((repo) => repo.toLowerCase()));
            const added = repos.filter((repo) => !have.has(repo.toLowerCase()));
            setDraft((before) => ({ ...before, one: [...now, ...added].join('\n') }));
            setErrors({});
            setSaid(
              `${added.length} ${added.length === 1 ? 'repo' : 'repos'} added from what the ${sourceHelp.label ?? 'source control'} ${sourceHelp.label === 'GitLab' ? 'token' : 'credential'} can see${cut ? ' (more exist than were read)' : ''}. Nothing is removed. Check it, then save.`,
            );
          }}
        />
      )}
      {hint.kind === 'text-map' && (
        <fieldset>
          <legend>{label}</legend>
          <p className="muted">Leave a box empty for one that is not set.</p>
          <div className="setting-fields">
            {hint.keys.map((part) => (
              <Field key={part} label={words(part)} note={notes[part]} error={errors[part]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.each[part] ?? ''}
                    onChange={(event) => edit(part, event.target.value)}
                  />
                )}
              </Field>
            ))}
          </div>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'model' && (
        <fieldset>
          <legend>{label}</legend>
          <div className="setting-fields">
            <Field label={MODEL_LABELS.provider} note={notes.provider} error={errors.provider}>
              {(wiring) => (
                <select
                  {...wiring}
                  value={draft.each.provider ?? 'anthropic'}
                  onChange={(event) => edit('provider', event.target.value)}
                >
                  <option value="anthropic">anthropic</option>
                  <option value="openai-compatible">openai-compatible</option>
                </select>
              )}
            </Field>
            <Field
              label={MODEL_LABELS.baseUrl}
              hint="An https address at a host the config file allows, before the request's own path: such as https://api.example.com, or https://gateway.example.com/v1."
              note={notes.baseUrl}
              error={errors.baseUrl}
            >
              {(wiring) => (
                <input
                  {...wiring}
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.each.baseUrl ?? ''}
                  onChange={(event) => edit('baseUrl', event.target.value)}
                />
              )}
            </Field>
            <Field
              label={MODEL_LABELS.model}
              hint="The model's id, as the API names it."
              note={notes.model}
              error={errors.model}
            >
              {(wiring) => (
                <input
                  {...wiring}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.each.model ?? ''}
                  onChange={(event) => edit('model', event.target.value)}
                />
              )}
            </Field>
            <Field
              label={MODEL_LABELS.keySecret}
              hint={`The key itself is kept under Secrets, below, saved as "A model's key". Here only its name is chosen, among the secrets saved as that.`}
              note={notes.keySecret}
              error={errors.keySecret}
            >
              {(wiring) => (
                <SecretChoice
                  wiring={wiring}
                  value={draft.each.keySecret ?? ''}
                  names={secretNames}
                  none="Choose a secret"
                  onChange={(name) => edit('keySecret', name)}
                />
              )}
            </Field>
          </div>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'repos' && (
        <fieldset>
          <legend>{label}</legend>
          <p className="muted">
            One row for each repo. The address is https://host/owner/repo and nothing more: no sign-in and no
            token in it. Leave the branch empty for the default branch. Empty a row's name to take the row
            out.
          </p>
          {Array.from({ length: repoRows(draft.each) }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place; rows are only ever added at the end
            <fieldset key={row} className="setting-fields">
              <legend>{`Repo ${row + 1}`}</legend>
              {REPO_PARTS.map((part) => (
                <Field
                  key={part}
                  label={REPO_LABELS[part]}
                  note={notes[`${row}.${part}`]}
                  error={errors[`${row}.${part}`]}
                >
                  {(wiring) => (
                    <input
                      {...wiring}
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={draft.each[`${row}.${part}`] ?? ''}
                      onChange={(event) => edit(`${row}.${part}`, event.target.value)}
                    />
                  )}
                </Field>
              ))}
            </fieldset>
          ))}
          <p>
            <button
              type="button"
              className="button"
              onClick={() => {
                const row = repoRows(draft.each);
                setDraft((now) => ({
                  ...now,
                  each: { ...now.each, [`${row}.name`]: '', [`${row}.url`]: '', [`${row}.ref`]: '' },
                }));
                // To the new row's first box, once it is there.
                queueMicrotask(() =>
                  setTimeout(() => {
                    const boxes = form.current?.querySelectorAll<HTMLElement>('fieldset fieldset input');
                    boxes?.[row * REPO_PARTS.length]?.focus();
                  }, 0),
                );
              }}
            >
              Add a repo
            </button>
          </p>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'status-map' && (
        <fieldset>
          <legend>{label}</legend>
          <p className="muted">
            One row for each Jira status. A status that is not here is reported, never guessed. Empty a row's
            status to take the row out. This also decides which status a move writes to Jira.
          </p>
          {Array.from({ length: statusRows(draft.each) }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place; rows are only ever added at the end
            <fieldset key={row} className="setting-fields">
              <legend>{`Status ${row + 1}`}</legend>
              <Field label="Jira status" note={notes[`${row}.status`]} error={errors[`${row}.status`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.each[`${row}.status`] ?? ''}
                    onChange={(event) => edit(`${row}.status`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Stage" note={notes[`${row}.stage`]} error={errors[`${row}.stage`]}>
                {(wiring) => (
                  <select
                    {...wiring}
                    value={draft.each[`${row}.stage`] ?? ''}
                    onChange={(event) => edit(`${row}.stage`, event.target.value)}
                  >
                    <option value="">Choose a stage</option>
                    {hint.stages.map((stage) => (
                      <option key={stage} value={stage}>
                        {stageName(stage)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </fieldset>
          ))}
          <p>
            <button
              type="button"
              className="button"
              onClick={() => {
                const row = statusRows(draft.each);
                setDraft((now) => ({
                  ...now,
                  each: { ...now.each, [`${row}.status`]: '', [`${row}.stage`]: '' },
                }));
              }}
            >
              Add a status
            </button>{' '}
            <SuggestStatusMap
              onSuggest={(map, unplaced) => {
                const entries = Object.entries(map);
                setDraft((now) => ({
                  ...now,
                  each: Object.fromEntries(
                    entries.flatMap(([status, stage], row) => [
                      [`${row}.status`, status],
                      [`${row}.stage`, stage],
                    ]),
                  ),
                }));
                setErrors({});
                setSaid(
                  unplaced.length === 0
                    ? 'Filled in from Jira. Check it, then save.'
                    : `Filled in from Jira. Not placed, because their names say no stage: ${unplaced.join(', ')}. Add them by hand if they matter. Check it, then save.`,
                );
              }}
            />
          </p>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'measures' && (
        <fieldset>
          <legend>{label}</legend>
          <p className="muted">
            One row for each measure. The query is sent to Prometheus exactly as you write it, and nothing
            from a ticket or a model is ever put in one. Empty a row to take it out.
          </p>
          {Array.from({ length: statusRows(draft.each) }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place; rows are only ever added at the end
            <fieldset key={row} className="setting-fields">
              <legend>{`Measure ${row + 1}`}</legend>
              <Field label="Name" error={errors[`${row}.name`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.each[`${row}.name`] ?? ''}
                    onChange={(event) => edit(`${row}.name`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Words for it" error={errors[`${row}.label`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    value={draft.each[`${row}.label`] ?? ''}
                    onChange={(event) => edit(`${row}.label`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Query" error={errors[`${row}.query`]}>
                {(wiring) => (
                  <textarea
                    {...wiring}
                    rows={3}
                    spellCheck={false}
                    value={draft.each[`${row}.query`] ?? ''}
                    onChange={(event) => edit(`${row}.query`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Unit (optional)" error={errors[`${row}.unit`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    value={draft.each[`${row}.unit`] ?? ''}
                    onChange={(event) => edit(`${row}.unit`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Read as" error={errors[`${row}.mode`]}>
                {(wiring) => (
                  <select
                    {...wiring}
                    value={draft.each[`${row}.mode`] || 'range'}
                    onChange={(event) => edit(`${row}.mode`, event.target.value)}
                  >
                    <option value="range">A series around the moment</option>
                    <option value="instant">One value at the moment</option>
                  </select>
                )}
              </Field>
            </fieldset>
          ))}
          <p>
            <button
              type="button"
              className="button"
              disabled={statusRows(draft.each) >= hint.maxItems}
              onClick={() => {
                const row = statusRows(draft.each);
                setDraft((now) => ({
                  ...now,
                  each: {
                    ...now.each,
                    ...Object.fromEntries(MEASURE_PARTS.map((name) => [`${row}.${name}`, ''])),
                    [`${row}.mode`]: 'range',
                  },
                }));
              }}
            >
              Add a measure
            </button>
          </p>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'team-ids' && (
        <fieldset>
          <legend>{label}</legend>
          <p className="muted">
            One row for each team, with the id Jira gives it. A team with no row is written by name. Empty a
            row's team to take the row out.
          </p>
          {Array.from({ length: statusRows(draft.each) }, (_, row) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place; rows are only ever added at the end
            <fieldset key={row} className="setting-fields">
              <legend>{`Team ${row + 1}`}</legend>
              <Field label="Team name" note={notes[`${row}.status`]} error={errors[`${row}.status`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    value={draft.each[`${row}.status`] ?? ''}
                    onChange={(event) => edit(`${row}.status`, event.target.value)}
                  />
                )}
              </Field>
              <Field label="Jira team id" note={notes[`${row}.stage`]} error={errors[`${row}.stage`]}>
                {(wiring) => (
                  <input
                    {...wiring}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.each[`${row}.stage`] ?? ''}
                    onChange={(event) => edit(`${row}.stage`, event.target.value)}
                  />
                )}
              </Field>
            </fieldset>
          ))}
          <p>
            <button
              type="button"
              className="button"
              onClick={() => {
                const row = statusRows(draft.each);
                setDraft((now) => ({
                  ...now,
                  each: { ...now.each, [`${row}.status`]: '', [`${row}.stage`]: '' },
                }));
              }}
            >
              Add a team
            </button>{' '}
            <SuggestTeamIds
              onSuggest={(map, noId) => {
                setDraft((now) => ({
                  ...now,
                  each: Object.fromEntries(
                    Object.entries(map).flatMap(([team, id], row) => [
                      [`${row}.status`, team],
                      [`${row}.stage`, id],
                    ]),
                  ),
                }));
                setErrors({});
                setSaid(
                  noId.length === 0
                    ? 'Filled in from the teams on recent tickets. Check it, then save.'
                    : `Filled in from recent tickets. These teams carried no id, so they are left out and written by name: ${noId.join(', ')}. Check it, then save.`,
                );
              }}
            />
          </p>
          {errors[''] && <p className="field-error">{errors['']}</p>}
        </fieldset>
      )}
      {hint.kind === 'flag' && (
        <Field label={label} note={notes['']} error={errors['']}>
          {(wiring) => (
            <select {...wiring} value={draft.one} onChange={(event) => edit('', event.target.value)}>
              <option value="off">Off</option>
              <option value="on">On</option>
            </select>
          )}
        </Field>
      )}
      {hint.kind === 'field-id' && (
        <Field
          label={label}
          hint="A field id such as customfield_10001. Empty means none."
          note={notes['']}
          error={errors['']}
        >
          {(wiring) => (
            <>
              <input
                {...wiring}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={draft.one}
                onChange={(event) => edit('', event.target.value)}
              />{' '}
              <SuggestField
                role={hint.role}
                onSuggest={(id, said) => {
                  if (id !== null) edit('', id);
                  setSaid(said);
                }}
              />
            </>
          )}
        </Field>
      )}
      {hint.kind === 'secret-name' && (
        <Field
          label={label}
          hint='The token itself is kept under Secrets, below, saved as "A token for cloning repos". Here only its name is chosen, among the secrets saved as that.'
          note={notes['']}
          error={errors['']}
        >
          {(wiring) => (
            <SecretChoice
              wiring={wiring}
              value={draft.one}
              names={secretNames}
              none="None: no token is sent"
              onChange={(name) => edit('', name)}
            />
          )}
        </Field>
      )}
      {hint.kind === 'json' && (
        <Field label={label} hint="The value, written as JSON." note={notes['']} error={errors['']}>
          {(wiring) => (
            <textarea
              {...wiring}
              rows={6}
              spellCheck={false}
              value={draft.one}
              onChange={(event) => edit('', event.target.value)}
            />
          )}
        </Field>
      )}
      <p className="setting-actions">
        <button type="submit" className="button" aria-disabled={busy}>
          Save
        </button>{' '}
        {setting.source === 'app' && (
          <button type="button" className="button" aria-disabled={busy} onClick={giveBack}>
            Return to the config file's value
          </button>
        )}
      </p>
      {/* Words only: a status is read out whole, so nothing to press is ever put inside one. */}
      <p role="status" className="muted">
        {said}
      </p>
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
    </form>
  );
}

/**
 * "Test": asks the server whether what is saved works, and shows what it says. The server tests
 * only what is saved and answers in words of its own, so nothing typed here is sent anywhere.
 */
function SavedTest({ kind }: { kind: 'model' | 'repos' }) {
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setLines([
      kind === 'model' ? 'Asking the model' : 'Cloning or fetching each repo. This can take a while.',
    ]);
    try {
      if (kind === 'model') {
        const answer = await call('POST', '/api/plan/server-draft/test-model', ModelTestResponseSchema, {});
        setLines([answer.message]);
      } else {
        const answer = await call('POST', '/api/plan/server-draft/test-repos', ReposTestResponseSchema, {});
        setLines(
          answer.repos.length === 0
            ? ['No repo is listed by hand, so there is nothing to test.']
            : answer.repos.map((repo) => `${repo.name}: ${repo.message}`),
        );
      }
    } catch (error) {
      setLines([
        error instanceof ApiError && error.code === 'test_running'
          ? 'A test is already running.'
          : whyRefused(error),
      ]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          {kind === 'model' ? 'Test the saved model' : 'Test the saved repos'}
        </button>{' '}
        <span className="muted">Tests what is saved, not what is typed above: save first.</span>
      </p>
      {/* Words only: nothing to press is ever put inside a status. */}
      <div role="status" className="muted">
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  );
}

/** "Suggest from Jira": reads the workflow's statuses and fills the rows from their names. Nothing is saved. */
function SuggestStatusMap({
  onSuggest,
}: {
  onSuggest: (map: Record<string, string>, unplaced: string[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const got = await call('GET', '/api/settings/suggest/status-map', StatusMapSuggestionSchema);
      onSuggest(got.map, got.unplaced);
    } catch (error) {
      setProblem(`Jira's statuses could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
        Suggest from Jira
      </button>
      {problem && (
        <span role="alert" className="field-error">
          {' '}
          {problem}
        </span>
      )}
    </>
  );
}

/** Stories that repeat under several platform prefixes. Only shown: the grouping is turned on in the config file. */
function PlatformStoriesSection() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState<z.infer<typeof PlatformStoriesSuggestionSchema> | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      setFound(await call('GET', '/api/settings/suggest/platform-stories', PlatformStoriesSuggestionSchema));
    } catch (error) {
      setProblem(`The stories could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      id="section-platform-stories"
      className="panel setting"
      aria-labelledby="platform-stories-heading"
    >
      <h2 id="platform-stories-heading" className="setting-heading">
        Stories that are really tasks
      </h2>
      <p className="muted">
        Where a team writes one story per platform for the same work, such as "[iOS] Sign in" and "[And] Sign
        in", Rangefinder can show them as one slice. This looks at recent story titles for that pattern and
        shows the groups it would make. Nothing is changed; the grouping is set under{' '}
        <code>tracker.platformStories</code> in the config file.
      </p>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          Look for platform stories
        </button>
        {problem && (
          <span role="alert" className="field-error">
            {' '}
            {problem}
          </span>
        )}
      </p>
      {found && (
        <Result label="Stories that are really tasks: result" value={found}>
          {found.groups.map((one) => (
            <p key={one.title}>
              {one.title}: {one.prefixes.join(' ')}
            </p>
          ))}
          {found.prefixes.length > 0 && (
            <p>Prefixes in use: {found.prefixes.map((one) => `${one.prefix} (${one.groups})`).join(', ')}.</p>
          )}
          {found.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </Result>
      )}
    </section>
  );
}

/** The configured values set against what Jira and GitHub hold now. Only shown: nothing is changed. */
function DriftSection() {
  const help = useContext(SourceHelpContext);
  const host = help.label ?? 'the code host';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState<z.infer<typeof DriftReportSchema> | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      setFound(await call('GET', '/api/settings/drift', DriftReportSchema));
    } catch (error) {
      setProblem(`The check could not be made. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="section-drift" className="panel setting" aria-labelledby="drift-heading">
      <h2 id="drift-heading" className="setting-heading">
        {help.label ? `Check against Jira and ${help.label}` : 'Check against Jira'}
      </h2>
      <p className="muted">
        Sets the status map, field ids,{' '}
        {help.label === 'GitLab'
          ? 'GitLab projects'
          : help.label === 'Bitbucket'
            ? 'Bitbucket repositories'
            : help.label === 'Azure Repos'
              ? 'Azure Repos repositories'
              : 'GitHub repos'}{' '}
        and main-line branches you have configured against what Jira and {host} show now, so a renamed status
        or a lost repo is found before it breaks a page. Nothing is changed.
      </p>
      {!help.drift && <p className="muted">{NOT_AVAILABLE} Only the Jira half of the check can be made.</p>}
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          Check now
        </button>
        {problem && <span className="field-error"> {problem}</span>}
      </p>
      {found && (
        <>
          {found.compared.length > 0 && found.items.length === 0 && (
            <p>Nothing differs in what could be compared: {found.compared.join('; ').toLowerCase()}.</p>
          )}
          {found.items.length > 0 && (
            <ul>
              {found.items.map((item) => (
                <li key={`${item.area}:${item.message}`}>
                  <code>{item.area}</code>: {item.message}
                </li>
              ))}
            </ul>
          )}
          {found.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </>
      )}
    </section>
  );
}

/** What an identity provider says to put in the file for sign-in by a proxy. Only shown, to copy. */
function IdentitySection() {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState<z.infer<typeof IdentityDiscoverySchema> | null>(null);
  const run = async () => {
    const asked = value.trim();
    if (busy || asked === '') return;
    setBusy(true);
    setProblem('');
    // An address (it has a dot or a slash) is an issuer; a bare word is a Cloudflare team name.
    const query = /[./:]/.test(asked) && !/\.cloudflareaccess\.com\/?$/i.test(asked) ? 'issuer' : 'team';
    try {
      setFound(
        await call(
          'GET',
          `/api/settings/suggest/identity?${query}=${encodeURIComponent(asked)}`,
          IdentityDiscoverySchema,
        ),
      );
    } catch (error) {
      setProblem(`The provider could not be asked. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="section-identity" className="panel setting" aria-labelledby="identity-heading">
      <h2 id="identity-heading" className="setting-heading">
        Find sign-in details
      </h2>
      <p className="muted">
        For sign-in by a proxy: enter a Cloudflare Access team name (such as acme) or the provider's issuer
        address, and the issuer, keys address and algorithms are found for the config file. Nothing is
        changed.
      </p>
      <p>
        <label>
          Team name or issuer address{' '}
          <input value={value} maxLength={300} onChange={(event) => setValue(event.target.value)} />
        </label>{' '}
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          Look up
        </button>
        {problem && (
          <span role="alert" className="field-error">
            {' '}
            {problem}
          </span>
        )}
      </p>
      {found && 'refused' in found && (
        <p role="alert" className="field-error">
          {found.refused}
        </p>
      )}
      {found && 'found' in found && (
        <Result label="Sign-in details found" value={found}>
          <pre>
            {[
              `issuer: ${found.found.issuer}`,
              `jwksUrl: ${found.found.jwksUrl}`,
              ...(found.found.header ? [`header: ${found.found.header}`] : []),
              ...(found.found.algorithms.length > 0
                ? [`algorithms: [${found.found.algorithms.join(', ')}]`]
                : []),
            ].join('\n')}
          </pre>
          {found.found.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </Result>
      )}
    </section>
  );
}

/** The key of a setting's section, which the index at the top of the page links to. */
const PUT_AWAY_KEY = 'onboarding.dismissed';
const settingSectionId = (key: string): string => `setting-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

/**
 * What a lookup found. It takes the keyboard when it appears (the button that asked is still there, one
 * Shift+Tab away), and says what it is, so a person using a screen reader hears that something came.
 */
function Result({ label, value, children }: { label: string; value: unknown; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer takes the keyboard again.
  useEffect(() => {
    box.current?.focus();
  }, [value]);
  return (
    <section aria-label={label} tabIndex={-1} ref={box} className="setting-result">
      {children}
    </section>
  );
}

/** The groups the settings are gathered into, in the order they are shown. A key goes to the first it matches. */
const SETTING_GROUPS: Array<{ id: string; title: string; match: (key: string) => boolean }> = [
  { id: 'board', title: 'The board and its limits', match: (key) => key.startsWith('board.') },
  { id: 'jira', title: 'Jira', match: (key) => key.startsWith('tracker.') },
  {
    id: 'code',
    title: 'Source control and repos',
    match: (key) => key.startsWith('sourceControl.') || key.startsWith('operate.'),
  },
  {
    id: 'review',
    title: 'Plans, review and merging',
    match: (key) => key.startsWith('plan.') || key.startsWith('prActions.'),
  },
  { id: 'incidents', title: 'Incidents', match: (key) => key.startsWith('observability.') },
  { id: 'jobs', title: 'Jobs', match: (key) => key.startsWith('agentJobs.') },
  {
    id: 'access',
    title: 'People and access',
    match: (key) => key.startsWith('members.') || key.startsWith('api.') || key.startsWith('scim.'),
  },
];
const OTHER_GROUP = { id: 'other', title: 'Other settings' };

const groupIdOf = (key: string): string =>
  SETTING_GROUPS.find((group) => group.match(key))?.id ?? OTHER_GROUP.id;

/** A setting's value in a few words, for the row it is folded into. */
function glance(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not set';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value.length > 40 ? `${value.slice(0, 40)}...` : value;
  if (Array.isArray(value)) return value.length === 0 ? 'None' : `${value.length} set`;
  if (isRecord(value)) {
    const set = Object.values(value).filter((one) => one !== null && one !== undefined && one !== '').length;
    return set === 0 ? 'None' : `${set} set`;
  }
  return '';
}

/** What the index sends to a setting that is folded away, so it opens. */
const OPEN_SETTING = 'rangefinder:open-setting';

/** Links to each section, for a page that is long. Moves the keyboard to the heading it scrolls to. */
function SettingsIndex({ items }: { items: Array<{ id: string; label: string }> }) {
  return (
    <nav aria-label="Settings sections" className="settings-index">
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a
              href={`#${item.id}`}
              onClick={(event) => {
                const target = document.getElementById(item.id);
                if (!target) return;
                event.preventDefault();
                window.dispatchEvent(new CustomEvent(OPEN_SETTING, { detail: item.id }));
                target.scrollIntoView?.({ block: 'start' });
                target.querySelector<HTMLElement>('h2')?.focus();
              }}
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Who Jira and GitHub say run the place. Only shown, to copy into the config file: the app never adds an admin. */
function AdminsSection() {
  const help = useContext(SourceHelpContext);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState<z.infer<typeof AdminSuggestionSchema> | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      setFound(await call('GET', '/api/settings/suggest/admins', AdminSuggestionSchema));
    } catch (error) {
      setProblem(`The admins could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  const tenantSettings = useContext(TenantSettingsContext);
  return (
    <section id="section-admins" className="panel setting" aria-labelledby="admins-heading">
      <h2 id="admins-heading" className="setting-heading">
        Who could be an admin
      </h2>
      <p className="muted">
        {tenantSettings ? (
          'Who may change settings is set under People and access.'
        ) : (
          <>
            Who may change settings is set only in the config file, as <code>admins</code>: the app cannot add
            to its own admins.
          </>
        )}{' '}
        This reads Jira's site admins{' '}
        {help.admins
          ? help.label === 'GitLab'
            ? "and GitLab's group owners and maintainers"
            : help.label === 'Bitbucket'
              ? "and Bitbucket's workspace administrators"
              : "and GitHub's organisation owners"
          : ''}{' '}
        to help you fill that list in. Nothing is changed.
      </p>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          {help.admins && help.label ? `Look up who runs Jira and ${help.label}` : 'Look up who runs Jira'}
        </button>
        {problem && (
          <span role="alert" className="field-error">
            {' '}
            {problem}
          </span>
        )}
      </p>
      {found && (
        <Result label="Who could be an admin: result" value={found}>
          {found.emails.length > 0 && (
            <>
              <p>Jira site admins, to paste under admins in the config file:</p>
              <pre>{found.emails.map((email) => `  - ${email}`).join('\n')}</pre>
            </>
          )}
          {found.hidden.length > 0 && (
            <p>Jira site admins whose address Jira hides: {found.hidden.join(', ')}.</p>
          )}
          {found.owners.map((one) => (
            <p key={one.org}>
              {found.sourceLabel ?? 'Code host'} {one.what ?? 'owners'} of {one.org}:{' '}
              {one.logins.length === 0
                ? 'none shown'
                : one.people && one.people.length > 0
                  ? one.people
                      .map(
                        (who) => `${who.login}${who.name ? ` (${who.name}, ${who.role})` : ` (${who.role})`}`,
                      )
                      .join(', ')
                  : one.logins.join(', ')}
              .
            </p>
          ))}
          {found.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </Result>
      )}
    </section>
  );
}

/** Which slices in delivery have no repo link: read on a click, since it asks the tracker for each. */
function UnlinkedSlicesSection() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [found, setFound] = useState<z.infer<typeof UnlinkedSlicesSchema> | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      setFound(await call('GET', '/api/settings/unlinked-slices', UnlinkedSlicesSchema));
    } catch (error) {
      setProblem(`The slices could not be checked. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="section-unlinked" className="panel setting" aria-labelledby="unlinked-heading">
      <h2 id="unlinked-heading" className="setting-heading">
        Slices with no repo link
      </h2>
      <p className="muted">
        A slice is linked when one of its tasks names a repo, or Jira's development information shows a repo
        for it or its tasks. This asks for each slice in delivery, 30 at most, so it takes a moment.
      </p>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
          Check the slices
        </button>
        {problem && (
          <span role="alert" className="field-error">
            {' '}
            {problem}
          </span>
        )}
      </p>
      {found && (
        <Result label="Slices with no repo link: result" value={found}>
          <p role="status">
            {found.unlinked.length === 0
              ? `All ${found.checked} slices checked have a repo link.`
              : `${found.unlinked.length} of ${found.checked} slices checked have no repo link.`}
          </p>
          {found.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
          {found.unlinked.length > 0 && (
            <ul>
              {found.unlinked.map((slice) => (
                <li key={slice.key}>
                  <Link to={`/slices/${slice.key}`}>{slice.key}</Link> {slice.title}
                </li>
              ))}
            </ul>
          )}
        </Result>
      )}
    </section>
  );
}

/** "Suggest from the Jira board" for the limits: the columns' maximums, as they come to the stages. Nothing is saved. */
function SuggestBoardLimits({
  onSuggest,
}: {
  onSuggest: (got: z.infer<typeof BoardLimitSuggestionSchema>) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      onSuggest(await call('GET', '/api/settings/suggest/board-limits', BoardLimitSuggestionSchema));
    } catch (error) {
      setProblem(`The Jira board could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <p>
      <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
        Suggest from the Jira board
      </button>
      {problem && (
        <span role="alert" className="field-error">
          {' '}
          {problem}
        </span>
      )}
    </p>
  );
}

/** "Suggest from GitHub" (or GitLab) for the main line: the default branch of each repo. Nothing is saved. */
function SuggestMainLine({ onSuggest }: { onSuggest: (branches: string[], repos: number) => void }) {
  const help = useContext(SourceHelpContext);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async () => {
    if (busy || !help.mainLine) return;
    setBusy(true);
    setProblem('');
    try {
      const got = await call('GET', '/api/settings/suggest/main-line', MainLineSuggestionSchema);
      if (got.branches.length === 0)
        setProblem(`${help.label ?? 'The source control'} gave no default branch for any repo.`);
      else onSuggest(got.branches, got.repos.length);
    } catch (error) {
      setProblem(`The default branches could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <p>
      <SuggestButton can={help.mainLine} busy={busy} onClick={() => void run()} />
      {problem && (
        <span role="alert" className="field-error">
          {' '}
          {problem}
        </span>
      )}
    </p>
  );
}

/** "Suggest from GitHub" (or GitLab) for the repo list: adds what the credential can see. Nothing is saved. */
function SuggestRepos({ onSuggest }: { onSuggest: (repos: string[], cut: boolean) => void }) {
  const help = useContext(SourceHelpContext);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async () => {
    if (busy || !help.repos) return;
    setBusy(true);
    setProblem('');
    try {
      const got = await call('GET', '/api/settings/suggest/repos', RepoSuggestionSchema);
      onSuggest(got.repos, got.cut);
    } catch (error) {
      setProblem(`${help.label ?? 'The source control'}'s repos could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <p>
      <SuggestButton can={help.repos} busy={busy} onClick={() => void run()} />
      {problem && (
        <span role="alert" className="field-error">
          {' '}
          {problem}
        </span>
      )}
    </p>
  );
}

/** "Suggest from Jira" for team ids: reads the teams on recent tickets. Nothing is saved. */
function SuggestTeamIds({ onSuggest }: { onSuggest: (map: Record<string, string>, noId: string[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const got = await call('GET', '/api/settings/suggest/team-ids', TeamIdSuggestionSchema);
      onSuggest(
        got.map,
        got.teams.filter((team) => team.id === null).map((team) => team.name),
      );
    } catch (error) {
      setProblem(`Jira's teams could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
        Suggest from Jira
      </button>
      {problem && (
        <span role="alert" className="field-error">
          {' '}
          {problem}
        </span>
      )}
    </>
  );
}

/** "Suggest from Jira" for a field: fills the box only where exactly one field of the site fits by its name. */
function SuggestField({
  role,
  onSuggest,
}: {
  role: 'owningTeam' | 'flagged' | 'sliceOwner';
  onSuggest: (id: string | null, said: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const got = (await call('GET', '/api/settings/suggest/fields', FieldSuggestionSchema))[role];
      const [only] = got;
      if (got.length === 1 && only)
        onSuggest(only.id, `Filled in from Jira: ${only.name}. Check it, then save.`);
      else if (got.length === 0)
        onSuggest(null, 'Jira has no field with a name that fits. Enter the id by hand.');
      else {
        onSuggest(
          null,
          `More than one field fits, so none is chosen: ${got.map((one) => `${one.name} (${one.id})`).join(', ')}.`,
        );
      }
    } catch (error) {
      onSuggest(null, `Jira's fields could not be read. ${whyRefused(error)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="button" aria-disabled={busy} onClick={() => void run()}>
      Suggest from Jira
    </button>
  );
}

/** What the config file lets a setting of drafting on the server point at. Said beside the setting it bounds. */
function boundsOf(key: string, bounds: SettingsResponse['serverDraft']): string | null {
  if (!bounds) return null;
  if (key === 'plan.serverDraft.model') {
    return hostedWords(
      `The config file allows a model API at: ${bounds.allowedModelHosts.join(', ')}. Only the file can change that.`,
    );
  }
  if (key === 'plan.serverDraft.repos') {
    return bounds.allowedRepos.length === 0
      ? 'No repo can be cloned here: the config file allows none (plan.serverDraft.allowedRepos is empty or left out). Until it names some, no plan can be drafted and no row below can be saved.'
      : `The config file allows these repos to be cloned, from ${bounds.allowedGitHosts.join(', ')}: ${bounds.allowedRepos.join(', ')}. A repo a task names as owner/repo that is among them needs no row here; "owner/*" means any repo of that owner the token can read. Only the file can change that.`;
  }
  return null;
}

function SettingSection({
  setting,
  canEdit,
  onChanged,
  bounds,
  secretsVersion,
}: {
  setting: Setting;
  canEdit: boolean;
  onChanged: (now: SettingsResponse) => void;
  bounds: SettingsResponse['serverDraft'];
  secretsVersion: number;
}) {
  const headingId = useId();
  const bodyId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const allowed = setting.applies ? boundsOf(setting.key, bounds) : null;
  const sectionId = settingSectionId(setting.key);
  const { hash } = useLocation();
  const [open, setOpen] = useState(() => !foldedByDefault() || hash === `#${sectionId}`);
  // A link that names this setting, from another page or from the index, opens it.
  useEffect(() => {
    if (decodeURIComponent(hash) === `#${sectionId}`) setOpen(true);
    const opener = (event: Event) => {
      if ((event as CustomEvent<string>).detail === sectionId) setOpen(true);
    };
    window.addEventListener(OPEN_SETTING, opener);
    return () => window.removeEventListener(OPEN_SETTING, opener);
  }, [hash, sectionId]);
  return (
    <section id={sectionId} className="panel setting" aria-labelledby={headingId}>
      <h2 id={headingId} className="setting-heading setting-row" tabIndex={-1} ref={heading}>
        <button
          type="button"
          className="setting-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
        >
          <span>{setting.label}</span>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3 6l5 5 5-5" />
          </svg>
        </button>
      </h2>
      {!open && setting.applies && <p className="muted setting-glance">{glance(setting.value)}</p>}
      <div id={bodyId} hidden={!open}>
        <p className="muted">
          {setting.description} <span className="key">{setting.key}</span>
        </p>
        {setting.applies ? (
          <>
            {/* Once: a person who can edit sees the value in the form's boxes, everyone else as text. */}
            {!canEdit && <ShownValue value={setting.value} hint={setting.hint} />}
            <p className="muted">
              {setting.source === 'app'
                ? `Changed in the app by ${setting.by?.name ?? 'someone'} on ${(setting.at ?? '').slice(0, 10)}.`
                : sourceOfFile(setting.suggested ?? [])}
            </p>
            {allowed && <p className="muted">{allowed}</p>}
            {canEdit && (
              <SettingForm
                setting={setting}
                onChanged={onChanged}
                focusHeading={() => heading.current?.focus()}
                secretsVersion={secretsVersion}
              />
            )}
            {canEdit && (setting.hint.kind === 'model' || setting.hint.kind === 'repos') && (
              <SavedTest kind={setting.hint.kind} />
            )}
          </>
        ) : (
          // A setting the config file keeps to itself still applies: it says so in its own words.
          <p className="muted">
            {setting.whyNot?.startsWith('It is set in the config file') ? '' : 'Does not apply here. '}
            {setting.whyNot}
          </p>
        )}
      </div>
    </section>
  );
}

const readSecrets = () => call('GET', '/api/secrets', SecretsResponseSchema);

/** What a secret is for, in words. The order is the order they are offered in. */
const PURPOSES: Record<SecretPurpose, string> = {
  other: 'A connection (Jira, GitHub, Confluence, Slack)',
  'git-token': 'A token for cloning repos',
  'model-key': "A model's key",
  'telemetry-headers': 'Headers for sending telemetry',
  'audit-stream': 'The key that signs what the audit log sends',
};
const readAudit = () => call('GET', '/api/audit', AuditResponseSchema);

/** Reads which secrets are set and tells the page their names; draws nothing. */
export function SecretNamesReader({ onNames }: { onNames: (names: string[]) => void }) {
  const { state } = useLoad(readSecrets);
  const names =
    state.status === 'loaded'
      ? state.data.secrets
          .filter((one) => one.purpose === 'other' || one.purpose === 'git-token')
          .map((one) => one.name)
          .join('\n')
      : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: told again only when the names change.
  useEffect(() => onNames(names === '' ? [] : names.split('\n')), [names]);
  return null;
}

export function SecretsSection({
  onChanged,
  onNames,
  onModelKeyNames,
}: {
  onChanged: () => void;
  /** Told the names of the secrets that are set, each time they change, so a form can offer them. */
  onNames?: (names: string[]) => void;
  /** Told the names of the secrets kept as a model's key, likewise, so the agent's form can offer them. */
  onModelKeyNames?: (names: string[]) => void;
}) {
  const { state, retry } = useLoad(readSecrets);
  /** What the last change answered with, until the list is next read from the server. */
  const [fresh, setFresh] = useState<{ over: unknown; now: SecretsResponse } | null>(null);
  const loaded = state.status === 'loaded' ? state.data : null;
  const secrets = fresh && fresh.over === loaded ? fresh.now.secrets : (loaded?.secrets ?? []);
  // A connection can only use a secret kept for a connection or as a git token: only those are offered to choose.
  const namesKey = secrets
    .filter((one) => one.purpose === 'other' || one.purpose === 'git-token')
    .map((one) => one.name)
    .join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: told again only when the names change.
  useEffect(() => onNames?.(namesKey === '' ? [] : namesKey.split('\n')), [namesKey]);
  const modelKeysKey = secrets
    .filter((one) => one.purpose === 'model-key')
    .map((one) => one.name)
    .join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: told again only when the names change.
  useEffect(() => onModelKeyNames?.(modelKeysKey === '' ? [] : modelKeysKey.split('\n')), [modelKeysKey]);

  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  // Not held in the page's state: what is typed here lives in the box alone, and is emptied once sent.
  const valueBox = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const valueId = useId();
  const purposeId = useId();
  const purposeBox = useRef<HTMLSelectElement>(null);
  const [purpose, setPurpose] = useState<SecretPurpose | ''>('');
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [valueError, setValueError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  /** The secret whose value is being replaced, with a box for the new one (kept in the box alone, never in state). */
  const [editing, setEditing] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const editBox = useRef<HTMLInputElement>(null);
  /** Where the keyboard goes once the page has been drawn again. */
  const [focusNext, setFocusNext] = useState<{
    on: 'keep' | 'delete' | 'edit' | 'heading';
    name: string;
  } | null>(null);
  const table = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusNext) return;
    if (focusNext.on === 'heading') heading.current?.focus();
    else {
      const buttons =
        table.current?.querySelectorAll<HTMLElement>(`button[data-act="${focusNext.on}"]`) ?? [];
      for (const button of buttons) if (button.dataset.secret === focusNext.name) button.focus();
    }
    setFocusNext(null);
  }, [focusNext]);

  const changed = (now: SecretsResponse) => {
    setFresh({ over: loaded, now });
    onChanged();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const value = valueBox.current?.value ?? '';
    const badName = SECRET_NAME.test(name) ? null : SECRET_NAME_RULE;
    const badValue = value === '' ? 'Give the value to keep.' : null;
    const badPurpose = purpose === '' ? 'Say what the secret is for.' : null;
    setNameError(badName);
    setValueError(badValue);
    setPurposeError(badPurpose);
    setFailure(null);
    setSaid('');
    if (badName || badPurpose || badValue) {
      (badName ? nameBox : badPurpose ? purposeBox : valueBox).current?.focus();
      return;
    }
    setBusy(true);
    try {
      changed(
        await call('PUT', `/api/secrets/${encodeURIComponent(name)}`, SecretsResponseSchema, {
          value,
          purpose,
        }),
      );
      setSaid(`Saved ${name}. Its value cannot be shown again.`);
      setName('');
      setPurpose('');
    } catch (error) {
      setFailure(whyRefused(error));
    } finally {
      // Sent or refused, the value does not stay on the page.
      if (valueBox.current) valueBox.current.value = '';
      setBusy(false);
    }
  };

  // Replaces the value of a secret that is kept, under the same name and for the same purpose.
  const replace = async (secret: string, purposeOf: SecretPurpose) => {
    if (busy) return;
    const value = editBox.current?.value ?? '';
    if (value === '') {
      setEditError('Give the new value to keep.');
      editBox.current?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    setSaid('');
    setEditError(null);
    try {
      changed(
        await call('PUT', `/api/secrets/${encodeURIComponent(secret)}`, SecretsResponseSchema, {
          value,
          purpose: purposeOf,
        }),
      );
      setSaid(`Saved ${secret}. Its value cannot be shown again.`);
      setEditing(null);
      setFocusNext({ on: 'edit', name: secret });
    } catch (error) {
      setEditError(whyRefused(error));
    } finally {
      // Sent or refused, the value does not stay on the page.
      if (editBox.current) editBox.current.value = '';
      setBusy(false);
    }
  };

  const remove = async (secret: string) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    setSaid('');
    try {
      changed(await call('DELETE', `/api/secrets/${encodeURIComponent(secret)}`, SecretsResponseSchema));
      setSaid(`Deleted ${secret}.`);
    } catch (error) {
      setFailure(whyRefused(error));
    } finally {
      setConfirming(null);
      // The row and its buttons are gone, or about to be: the keyboard goes to the section's heading.
      setFocusNext({ on: 'heading', name: secret });
      setBusy(false);
    }
  };

  return (
    <section id="section-secrets" className="panel setting" aria-labelledby={headingId}>
      <h2 id={headingId} className="setting-heading" tabIndex={-1} ref={heading}>
        Secrets
      </h2>
      <details className="fold-body">
        <summary>Show</summary>
        <p className="notice">
          A secret's value can never be shown again once it is saved: not here, and not anywhere else in
          Rangefinder. Only its name, what it is for, who saved it and when are listed. To change one, or what
          it is for, use Edit on its row, or save a new value under the same name.
        </p>
        <p className="muted">
          A secret is only ever used for what it was saved for: the model that drafts plans takes only a
          secret saved as a model's key, and cloning only one saved as a token for cloning repos.
        </p>
        {state.status === 'loading' && <Loading>Loading secrets</Loading>}
        {state.status === 'failed' && (
          <LoadError error={state.error} onRetry={retry} focusAfterRetry={() => heading.current} />
        )}
        {state.status === 'loaded' &&
          (secrets.length === 0 ? (
            <p className="muted">No secrets are kept yet.</p>
          ) : (
            <div ref={table}>
              <TableRegion label="List of secrets">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">What it is for</th>
                      <th scope="col">Saved by</th>
                      <th scope="col">When</th>
                      <th scope="col">
                        <span className="visually-hidden">Edit or delete</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {secrets.map((secret) => (
                      <tr key={secret.name}>
                        <td className="key">{secret.name}</td>
                        <td>{PURPOSES[secret.purpose]}</td>
                        <td>{secret.by.name}</td>
                        <td>
                          <time dateTime={secret.at}>{when(secret.at)}</time>
                        </td>
                        <td>
                          {editing === secret.name ? (
                            <div className="secret-edit">
                              <label htmlFor={`${valueId}-edit`}>New value for {secret.name}</label>{' '}
                              {/* Never filled in: the value is not sent to the page, and the browser is told not to. */}
                              <input
                                id={`${valueId}-edit`}
                                ref={editBox}
                                type="password"
                                autoComplete="new-password"
                                spellCheck={false}
                                aria-invalid={editError !== null}
                                aria-describedby={editError ? `${valueId}-edit-error` : undefined}
                                onChange={() => setEditError(null)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault();
                                    void replace(secret.name, secret.purpose);
                                  }
                                }}
                              />{' '}
                              <button
                                type="button"
                                className="button"
                                aria-label={`Save the new value of ${secret.name}`}
                                aria-disabled={busy}
                                onClick={() => void replace(secret.name, secret.purpose)}
                              >
                                Save
                              </button>{' '}
                              <button
                                type="button"
                                className="button"
                                aria-label={`Cancel editing ${secret.name}`}
                                onClick={() => {
                                  setEditing(null);
                                  setEditError(null);
                                  setFocusNext({ on: 'edit', name: secret.name });
                                }}
                              >
                                Cancel
                              </button>
                              {editError && (
                                <p role="alert" className="field-error" id={`${valueId}-edit-error`}>
                                  {editError}
                                </p>
                              )}
                            </div>
                          ) : confirming === secret.name ? (
                            <>
                              <span>Delete {secret.name}? Anything that uses it will stop working.</span>{' '}
                              <button
                                type="button"
                                className="button"
                                data-act="keep"
                                data-secret={secret.name}
                                aria-label={`Keep ${secret.name}`}
                                onClick={() => {
                                  setConfirming(null);
                                  setFocusNext({ on: 'delete', name: secret.name });
                                }}
                              >
                                Keep it
                              </button>{' '}
                              <button
                                type="button"
                                className="button"
                                aria-label={`Yes, delete ${secret.name}`}
                                aria-disabled={busy}
                                onClick={() => void remove(secret.name)}
                              >
                                Yes, delete it
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="button"
                                data-act="edit"
                                data-secret={secret.name}
                                aria-label={`Edit ${secret.name}`}
                                onClick={() => {
                                  setEditing(secret.name);
                                  setEditError(null);
                                  setSaid('');
                                  setTimeout(() => editBox.current?.focus(), 0);
                                }}
                              >
                                Edit
                              </button>{' '}
                              <button
                                type="button"
                                className="button"
                                data-act="delete"
                                data-secret={secret.name}
                                aria-label={`Delete ${secret.name}`}
                                onClick={() => {
                                  setConfirming(secret.name);
                                  // The safe answer is the one the keyboard lands on.
                                  setFocusNext({ on: 'keep', name: secret.name });
                                }}
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableRegion>
            </div>
          ))}
        <form className="setting-form" onSubmit={save} noValidate>
          <fieldset>
            <legend>Add or replace a secret</legend>
            <div className="setting-fields">
              <div className="setting-field">
                <label htmlFor={nameId}>Name</label>
                <input
                  id={nameId}
                  ref={nameBox}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={100}
                  value={name}
                  aria-invalid={nameError !== null}
                  aria-describedby={`${nameId}-hint${nameError ? ` ${nameId}-error` : ''}`}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameError(null);
                  }}
                />
                <p className="muted" id={`${nameId}-hint`}>
                  Upper-case letters, digits and underscores, such as MODEL_API_KEY. The name is shown to
                  everyone who can see settings and kept in the history for good, so never put a secret in it.
                </p>
                {nameError && (
                  <p className="field-error" id={`${nameId}-error`}>
                    {nameError}
                  </p>
                )}
              </div>
              <div className="setting-field">
                <label htmlFor={purposeId}>What it is for</label>
                <select
                  id={purposeId}
                  ref={purposeBox}
                  value={purpose}
                  aria-invalid={purposeError !== null}
                  aria-describedby={`${purposeId}-hint${purposeError ? ` ${purposeId}-error` : ''}`}
                  onChange={(event) => {
                    setPurpose(event.target.value as SecretPurpose | '');
                    setPurposeError(null);
                  }}
                >
                  <option value="">Choose what it is for</option>
                  {(Object.keys(PURPOSES) as SecretPurpose[]).map((one) => (
                    <option key={one} value={one}>
                      {PURPOSES[one]}
                    </option>
                  ))}
                </select>
                <p className="muted" id={`${purposeId}-hint`}>
                  A secret is used only for this. It cannot be changed afterwards except by saving the secret
                  again.
                </p>
                {purposeError && (
                  <p className="field-error" id={`${purposeId}-error`}>
                    {purposeError}
                  </p>
                )}
              </div>
              <div className="setting-field">
                <label htmlFor={valueId}>Value</label>
                {/* Never filled in: not by the page, which is never sent a value, and not by the browser. */}
                <input
                  id={valueId}
                  ref={valueBox}
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-invalid={valueError !== null}
                  aria-describedby={valueError ? `${valueId}-error` : undefined}
                  onChange={() => setValueError(null)}
                />
                {valueError && (
                  <p className="field-error" id={`${valueId}-error`}>
                    {valueError}
                  </p>
                )}
              </div>
            </div>
            <p className="setting-actions">
              <button type="submit" className="button" aria-disabled={busy}>
                Save the secret
              </button>
            </p>
          </fieldset>
          <p role="status" className="muted">
            {said}
          </p>
          {failure && (
            <p role="alert" className="field-error">
              {failure}
            </p>
          )}
        </form>
      </details>
    </section>
  );
}

type AuditEntry = AuditResponse['entries'][number];

/** One change, as a sentence. A secret's line never has a value: the history holds none. */
function whatChanged(entry: AuditEntry): string {
  return hostedWords(whatChangedRaw(entry));
}

function whatChangedRaw(entry: AuditEntry): string {
  // A person's own connection: that it happened, never to which account and never a value.
  if (entry.kind === 'connection') {
    return entry.action === 'delete'
      ? 'Disconnected their own Jira account'
      : entry.action === 'replace'
        ? 'Connected their own Jira account again'
        : 'Connected their own Jira account';
  }
  if (entry.kind === 'secret') {
    const did = entry.action === 'delete' ? 'Deleted' : entry.action === 'replace' ? 'Replaced' : 'Set';
    return `${did} the secret ${entry.target}${entry.purpose ? `, as: ${PURPOSES[entry.purpose].toLowerCase()}` : ''}`;
  }
  if (entry.action === 'remove') {
    return `Returned ${entry.target} to the config file's value${entry.before === null ? '' : ` (it was ${entry.before})`}`;
  }
  return entry.before === null
    ? `Set ${entry.target} to ${entry.after ?? 'nothing'}`
    : `Changed ${entry.target} from ${entry.before} to ${entry.after ?? 'nothing'}`;
}

function ChangesSection({ version }: { version: number }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is a reason to read again
  const load = useCallback(() => readAudit(), [version]);
  const { state: now, retry } = useLoad(load);
  /** What was last shown stays while the history is read again, so the page does not jump. */
  const last = useRef<typeof now | null>(null);
  if (now.status !== 'loading') last.current = now;
  const state = now.status === 'loading' && last.current ? last.current : now;
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section id="section-changes" className="panel setting" aria-labelledby={headingId}>
      <h2 id={headingId} className="setting-heading" tabIndex={-1} ref={heading}>
        Changes
      </h2>
      <details className="fold-body">
        <summary>Show</summary>
        <p className="muted">
          Every change made here to a setting or a secret, newest first. It cannot be edited.
        </p>
        {state.status === 'loading' && <Loading>Loading changes</Loading>}
        {state.status === 'failed' && (
          <LoadError error={state.error} onRetry={retry} focusAfterRetry={() => heading.current} />
        )}
        {state.status === 'loaded' &&
          (state.data.entries.length === 0 ? (
            <p className="muted">Nothing has been changed in the app yet.</p>
          ) : (
            <TableRegion label="List of changes">
              <table>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What</th>
                  </tr>
                </thead>
                <tbody>
                  {state.data.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="key">
                        <time dateTime={entry.at}>{when(entry.at)}</time>
                      </td>
                      <td>
                        {entry.by.name} <span className="muted">({entry.by.email})</span>
                      </td>
                      <td>{whatChanged(entry)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableRegion>
          ))}
      </details>
    </section>
  );
}

const readSettings = () => call('GET', '/api/settings', SettingsResponseSchema);

/** The parts of the settings that each tab of the Settings area shows; 'all' is the whole page. */
export type SettingsPart = 'all' | 'rules' | 'connections' | 'people' | 'checks';

export function SettingsPage({ part = 'all', bare = false }: { part?: SettingsPart; bare?: boolean } = {}) {
  usePageTitle('Settings');
  const shows = (one: Exclude<SettingsPart, 'all'>) => part === 'all' || part === one;
  const moves = useContext(MovesEnabledContext);
  const tenantSettings = useContext(TenantSettingsContext);
  const { state, retry } = useLoad(readSettings);
  /** What the last change answered with, until the page next reads from the server. */
  const [fresh, setFresh] = useState<{ over: unknown; now: SettingsResponse } | null>(null);
  /** Goes up with every change, so the history below is read again. */
  const [version, setVersion] = useState(0);

  /**
   * What was last read. Once the page has loaded it stays as it is whatever a later read does: a
   * Refresh that fails must not take the forms, and what is typed in them, away.
   */
  const last = useRef<SettingsResponse | null>(null);
  if (state.status === 'loaded') last.current = state.data;
  const heading = useRef<HTMLHeadingElement>(null);
  const [clearFailed, setClearFailed] = useState<string | null>(null);

  const loaded = last.current;
  const { hash } = useLocation();
  // A link from another page names a section: once the forms are there, bring that one into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the arrival of the forms and the address matter
  useEffect(() => {
    if (!loaded || hash.length < 2) return;
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    target?.scrollIntoView?.();
    target?.querySelector<HTMLElement>('h2')?.focus();
  }, [loaded !== null, hash]);
  if (!loaded) {
    return (
      <section className={bare ? undefined : 'page'}>
        {!bare && <PageHeader title="Settings" />}
        {state.status === 'failed' ? (
          <LoadError error={state.error} onRetry={retry} />
        ) : (
          <Loading>Loading settings</Loading>
        )}
      </section>
    );
  }
  const shown = fresh && fresh.over === loaded ? fresh.now : loaded;
  // The first-run checklist's put-away flag is a setting, but it has a page of its own.
  // The tenant's own telemetry has a section of its own, below the settings.
  const data = {
    ...shown,
    settings: shown.settings.filter(
      (one) =>
        one.key !== PUT_AWAY_KEY &&
        one.key !== 'tenantTelemetry' &&
        // The audit log's retention and destination are set on its own page.
        !one.key.startsWith('auditLog.'),
    ),
  };
  const canEdit = data.admin && data.store.configured;
  const groups = [...SETTING_GROUPS, OTHER_GROUP]
    .filter((group) => shows(group.id === 'access' ? 'people' : 'rules'))
    .map((group) => ({
      id: group.id,
      title: group.title,
      settings: data.settings.filter((setting) => groupIdOf(setting.key) === group.id),
    }))
    .filter((group) => group.settings.length > 0);
  const sections = [
    ...groups.map((group) => ({ id: `group-${group.id}`, label: group.title })),
    ...(canEdit
      ? [
          ...(shows('people')
            ? [
                { id: 'section-admins', label: 'Who could be an admin' },
                { id: 'section-identity', label: 'Find sign-in details' },
              ]
            : []),
          ...(shows('checks')
            ? [
                { id: 'section-platform-stories', label: 'Stories that are really tasks' },
                { id: 'section-unlinked', label: 'Slices with no repo link' },
              ]
            : []),
          ...(shows('people') && !tenantSettings ? [{ id: 'section-secrets', label: 'Secrets' }] : []),
          ...(shows('checks') ? [{ id: 'section-changes', label: 'Changes' }] : []),
        ]
      : []),
  ];
  const changed = (now: SettingsResponse) => {
    setFresh({ over: loaded, now });
    setVersion((n) => n + 1);
  };
  const clear = async (key: string) => {
    setClearFailed(null);
    try {
      changed(await call('DELETE', `/api/settings/${encodeURIComponent(key)}`, SettingsResponseSchema));
      // The button that was pressed goes with its line: the keyboard moves to the top of the page.
      heading.current?.focus();
    } catch (error) {
      setClearFailed(whyRefused(error));
    }
  };

  const Wrap = bare ? Fragment : 'section';
  const wrapProps = bare ? {} : { className: 'page' };
  return (
    <Wrap {...wrapProps}>
      {!bare && (
        <header className="page-header">
          <h1 tabIndex={-1} ref={heading}>
            Settings
          </h1>
        </header>
      )}
      {/* Above the forms and never in place of them: what was last read, and what is typed, stay. */}
      {state.status === 'failed' && (
        <LoadError error={state.error} onRetry={retry} focusAfterRetry={() => heading.current} />
      )}
      {state.status === 'loading' && <Loading>Reading the settings again</Loading>}
      {shows('rules') && (
        <>
          {tenantSettings ? (
            <p className="muted">
              These settings can be changed here by an admin, and take effect at once. What your organisation
              connects to, who its admins are, how people sign in and which parts are on are changed on the{' '}
              <Link to="/settings/connections">Connections</Link> page.
            </p>
          ) : (
            <p className="muted">
              These settings can be changed here by an admin, and take effect at once. Everything else, such
              as who the admins are and what Rangefinder connects to, is set only in the config file.
            </p>
          )}
          {moves && (
            <p className="muted">
              Your own connection to Jira is on the <Link to="/connections">Connections</Link> page.
            </p>
          )}
          {data.admin && (
            <p className="muted">
              New here? The <Link to="/first-run">first-run checklist</Link> walks through these settings in
              order.
            </p>
          )}
          {data.admin && (
            <p className="muted">
              Is everything working? The <Link to="/check">Setup check</Link> tries each integration and says
              what to fix.
            </p>
          )}
          <p className="muted">
            <a href="/api/settings/export" download="rangefinder-settings.yaml">
              Download the settings in use as YAML
            </a>
            {tenantSettings
              ? '. It holds the settings below as they are now, and never a secret.'
              : ' to paste into the config file. It holds the settings below as they are now, and never a secret.'}
          </p>
        </>
      )}
      {!data.store.configured &&
        (data.demo ? (
          <p className="notice">
            This is a demo, and a demo cannot have a store: it answers to anyone as the same person. So
            nothing can be changed here, and every value below is the demo config's.
          </p>
        ) : (
          <p className="notice">
            {hostedWords(
              "No store is configured, so nothing can be changed here and every value below is the config file's. To turn this on, name a store and the admins in the config file: docs/settings.md says how.",
            )}
          </p>
        ))}
      {data.store.configured && !data.admin && (
        <p className="notice">You can see these settings. Only an admin can change them.</p>
      )}
      {data.store.problem && <p className="notice notice-warning">{data.store.problem}</p>}
      {data.problems.length > 0 && (
        <section className="notice notice-warning" aria-label="Stored values that are not in use">
          <ul>
            {data.problems.map((problem) => (
              <li key={`${problem.key}:${problem.message}`}>
                {problem.key} {problem.message}: {hostedWords("the config file's value is in use.")}
                {canEdit && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="button"
                      aria-label={`Remove the stored value for ${problem.key}`}
                      onClick={() => void clear(problem.key)}
                    >
                      Remove the stored value
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {clearFailed && (
            <p role="alert" className="field-error">
              {clearFailed}
            </p>
          )}
        </section>
      )}
      {sections.length > 1 && part !== 'connections' && <SettingsIndex items={sections} />}
      <SourceHelpContext.Provider value={data.sourceControl}>
        {groups.map((group) => (
          <fieldset key={group.id} id={`group-${group.id}`} className="settings-group">
            <legend className="settings-group-title">{group.title}</legend>
            {group.settings.map((setting) => (
              <SettingSection
                key={setting.key}
                setting={setting}
                canEdit={canEdit}
                onChanged={changed}
                bounds={data.serverDraft}
                secretsVersion={version}
              />
            ))}
          </fieldset>
        ))}
        {canEdit && shows('checks') && <DriftSection />}
        {canEdit && shows('people') && <AdminsSection />}
      </SourceHelpContext.Provider>
      {canEdit && shows('people') && <IdentitySection />}
      {canEdit && shows('checks') && <PlatformStoriesSection />}
      {canEdit && shows('checks') && <UnlinkedSlicesSection />}
      {canEdit && shows('connections') && (
        <TelemetrySection version={version} onChanged={() => setVersion((n) => n + 1)} />
      )}
      {canEdit && shows('people') && !tenantSettings && (
        <SecretsSection onChanged={() => setVersion((n) => n + 1)} />
      )}
      {canEdit && shows('checks') && <ChangesSection version={version} />}
    </Wrap>
  );
}
