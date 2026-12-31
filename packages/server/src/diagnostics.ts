import { diagnosticsSettings, isAdmin, type Live, type RangefinderConfig } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import type { Store } from '@rangefinder-dev/store';
import { secretsOf } from './check-parts.js';
import { type CheckOptions, checkAllFor } from './check-routes.js';
import { SettingsRequestError } from './settings.js';

/**
 * A bundle to paste into a chat when something differs from the fakes: versions, the shape of the
 * config, the check's results, and the last few errors per backend.
 *
 * What it never holds: a secret, an address (a host is named by the setting that holds it, such as
 * "<tracker.baseUrl>"), an email address, or the text of an answer from a service (the adapters
 * never quote one). It can still name a project key, a repository or a status, as the check does:
 * read it before sending it on.
 */

/** How many errors are kept for each backend. */
export const MAX_ERRORS_PER_BACKEND = 10;
const MAX_ERROR_CHARS = 500;
/** Backends are the ports an outage can come from; anything else is "other". */
const MAX_BACKENDS = 12;

export interface JournaledError {
  /** When it happened, to the second. */
  at: string;
  /** The adapter's own short cause, as it wrote it. Redacted on the way out, not here. */
  message: string;
}

const DAY_MS = 86_400_000;
const isoSecond = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** Where a journal also keeps what it is told, so that a restart does not lose it. */
export interface JournalPersistence {
  /** The store's journal; the store is this tenant's own, so one tenant's errors never reach another's. */
  store: Store['journal'];
  /** Cleans a cause of secrets and addresses before it is written: called as it is written, with the config in use then. */
  clean: (text: string) => string;
  /** How many days an error is kept (`diagnostics.retentionDays`): asked each time, so a change applies at once. */
  retentionDays: () => number;
}

/**
 * The last few outages of each backend, for this one app (so one tenant's never reach another's).
 * Only the adapters' own causes are kept: nothing else an error holds.
 *
 * Given a store, each is also written there (cleaned first, bounded in number and age), and what
 * is read is what the store holds, so a restart keeps them. A store that cannot be written or read
 * costs the journal its persistence and nothing else: what was heard since is still in memory.
 */
export class ErrorJournal {
  readonly #byBackend = new Map<string, JournaledError[]>();
  readonly #now: () => number;
  readonly #persist: JournalPersistence | undefined;

  constructor(now: () => number = Date.now, persist?: JournalPersistence) {
    this.#now = now;
    this.#persist = persist;
  }

  record(error: unknown): void {
    const backend = error instanceof PortUnavailableError ? error.port : 'other';
    const raw =
      error instanceof PortUnavailableError
        ? error.cause instanceof Error
          ? error.cause.message
          : 'no cause was given'
        : error instanceof Error
          ? // Only what kind of fault it was: what an unexpected error holds is not known.
            `an unexpected ${error.name} was raised`
          : 'an unexpected fault was raised';
    const at = isoSecond(this.#now());
    const message = raw.replace(/\s+/g, ' ').slice(0, MAX_ERROR_CHARS);
    const list = this.#byBackend.get(backend) ?? [];
    list.push({ at, message });
    while (list.length > MAX_ERRORS_PER_BACKEND) list.shift();
    this.#byBackend.set(backend, list);
    while (this.#byBackend.size > MAX_BACKENDS) {
      const oldest = this.#byBackend.keys().next().value;
      if (oldest === undefined) break;
      this.#byBackend.delete(oldest);
    }
    const persist = this.#persist;
    if (!persist) return;
    try {
      persist.store.add(
        { backend, at, message: persist.clean(message) },
        { notBefore: this.#notBefore(persist), perBackend: MAX_ERRORS_PER_BACKEND, backends: MAX_BACKENDS },
      );
    } catch {
      // Not being able to keep an error must never be a second fault on top of the first.
    }
  }

  #notBefore(persist: JournalPersistence): string {
    return isoSecond(this.#now() - persist.retentionDays() * DAY_MS);
  }

  recent(): Record<string, JournaledError[]> {
    const persist = this.#persist;
    if (persist) {
      try {
        const out: Record<string, JournaledError[]> = {};
        for (const one of persist.store.list(this.#notBefore(persist))) {
          const list = out[one.backend] ?? [];
          list.push({ at: one.at, message: one.message });
          out[one.backend] = list;
        }
        return out;
      } catch {
        // The store cannot be read just now: what this process has heard is the next best thing.
      }
    }
    return Object.fromEntries([...this.#byBackend].map(([backend, list]) => [backend, [...list]]));
  }
}

type Env = Record<string, string | undefined>;

/** Every string in the config that is an address, and the setting it is in: "tracker.baseUrl". */
function addressesOf(value: unknown, path: string, found: Map<string, string>): void {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) found.set(value, path);
    return;
  }
  if (Array.isArray(value)) {
    for (const [index, one] of value.entries()) addressesOf(one, `${path}[${index}]`, found);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, one] of Object.entries(value)) addressesOf(one, path ? `${path}.${key}` : key, found);
  }
}

/** Words for text that may hold a secret or an address: the one place the rules are written. */
export function redactor(config: RangefinderConfig, env: Env): (text: string) => string {
  const secrets = [...new Set(secretsOf(config, env).filter((one) => one.length >= 4))].sort(
    (a, b) => b.length - a.length,
  );
  const found = new Map<string, string>();
  addressesOf(config, '', found);
  // The whole address first, then its host alone, longest first so a longer one is not cut by a shorter.
  const names: [string, string][] = [];
  for (const [address, path] of found) {
    names.push([address, `<${path}>`]);
    try {
      names.push([new URL(address).host, `<host of ${path}>`]);
    } catch {
      // Not an address after all: left to the general rules.
    }
  }
  names.sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = text;
    for (const secret of secrets) out = out.split(secret).join('[removed]');
    for (const [from, to] of names) if (from.length >= 4) out = out.split(from).join(to);
    return out
      .replace(/\bhttps?:\/\/[^\s)"'<>]+/gi, '<url>')
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '[removed]')
      .replace(
        /\b(?:ghp_|gho_|ghs_|github_pat_|glpat-|xox[abp]-|ATATT|bbat-)[A-Za-z0-9_=-]{6,}/g,
        '[removed]',
      );
  };
}

/** Strings that are one of a fixed set of words in the config, not text a person wrote. */
const WORDS_KEYS = new Set(['kind', 'provider', 'mode', 'preset', 'type', 'level', 'format', 'apiVersion']);

/**
 * The config as a shape: every setting that is there, with a flag or a number as it is, a
 * variable's name as it is (a name, never its value), a fixed word as it is, and any other text as
 * "<text>". A map's keys are kept only where they read as setting names, so a status name or a
 * team name is not shown. An address is never shown: it is "<address>".
 */
export function configShape(value: unknown, key = ''): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) return '<address>';
    if (/Env$/.test(key) && /^[A-Z][A-Z0-9_]{0,80}$/.test(value)) return value;
    if (WORDS_KEYS.has(key) && /^[\w.-]{1,40}$/.test(value)) return value;
    return '<text>';
  }
  if (Array.isArray(value)) {
    const shown = value.slice(0, 10).map((one) => configShape(one, key));
    return value.length > 10 ? [...shown, `<${value.length - 10} more>`] : shown;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let hidden = 0;
    for (const [name, one] of Object.entries(value)) {
      if (/^[a-z][A-Za-z0-9]{0,39}$/.test(name)) out[name] = configShape(one, name);
      else hidden += 1;
    }
    if (hidden > 0) out['<other keys>'] = hidden;
    return out;
  }
  return '<text>';
}

/** The same value with every string, and every key, passed through `fn`: text is cleaned where it is, not as one document. */
function mapStrings(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((one) => mapStrings(one, fn));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [fn(key), mapStrings(one, fn)]));
  }
  return value;
}

export interface Diagnostics {
  /** Bumped when the bundle's shape changes. */
  diagnosticsVersion: 1;
  generatedAt: string;
  versions: { rangefinder: string; node: string; platform: string };
  /** The config as a shape: see configShape. */
  config: unknown;
  /** What the Setup check said, with secrets and addresses taken out. */
  check: { ok: boolean; sections: unknown[] };
  /** The last errors of each backend, oldest first. */
  recentErrors: Record<string, JournaledError[]>;
  /** What was left out, so a reader does not look for it. */
  note: string;
}

const NOTE =
  'Secrets, addresses and email addresses are taken out: an address is named by the setting that holds it. Check lines can still name a project key, a repository or a status. Read it before sending it on.';

export interface DiagnosticsInput {
  /** The config in use, and the file's own (they differ by what was changed in the app). */
  config: RangefinderConfig;
  file: RangefinderConfig;
  env: Env;
  /** What the check said: already free of secrets, as the check's own routes make it. */
  report: { ok: boolean; sections: unknown[] };
  journal: ErrorJournal;
  version: string;
  now?: () => number;
}

/** The bundle from what has been gathered. Nothing is read or sent here. */
export function buildDiagnostics(input: DiagnosticsInput): Diagnostics {
  const redact = redactor(input.config, input.env);
  // The file's own config as well: a setting changed in the app is told apart from the file's.
  const redactFile = redactor(input.file, input.env);
  const clean = (text: string) => redact(redactFile(text));
  const recentErrors = Object.fromEntries(
    Object.entries(input.journal.recent()).map(([backend, list]) => [
      backend,
      list.map((one) => ({ at: one.at, message: clean(one.message) })),
    ]),
  );
  return {
    diagnosticsVersion: 1,
    generatedAt: new Date((input.now ?? Date.now)()).toISOString(),
    versions: { rangefinder: input.version, node: process.version, platform: process.platform },
    config: configShape(JSON.parse(JSON.stringify(input.config))),
    check: mapStrings(JSON.parse(JSON.stringify(input.report)), clean) as {
      ok: boolean;
      sections: unknown[];
    },
    recentErrors,
    note: NOTE,
  };
}

export interface DiagnosticsOptions extends CheckOptions {
  journal: ErrorJournal;
  version: string;
  now?: () => number;
}

/** The bundle for an admin. Reads only: it runs the check, which only reads. */
export async function diagnosticsFor(
  live: Live,
  user: User,
  options: DiagnosticsOptions,
): Promise<Diagnostics> {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
  const report = await checkAllFor(live, user, options);
  return buildDiagnostics({
    config: live.deps().config,
    file: live.file,
    env: options.env ?? process.env,
    report,
    journal: options.journal,
    version: options.version,
    ...(options.now ? { now: options.now } : {}),
  });
}

/**
 * A journal that keeps its errors in a store, where there is one. What is written is cleaned with
 * the config in use at that moment (and the file's own), as the download cleans it, so nothing the
 * store holds needs the config to be safe to read.
 */
export function journalOver(
  store: Store | null,
  configs: { file: RangefinderConfig; inUse: () => RangefinderConfig },
  env: Env,
  now?: () => number,
): ErrorJournal {
  if (!store) return new ErrorJournal(now);
  return new ErrorJournal(now, {
    store: store.journal,
    clean: (text) => redactor(configs.inUse(), env)(redactor(configs.file, env)(text)),
    retentionDays: () => diagnosticsSettings(configs.inUse()).retentionDays,
  });
}

/** The journal of a running app: in the live composition's store, with the config as it stands now. */
export function journalFor(live: Live, env: Env, now?: () => number): ErrorJournal {
  return journalOver(live.store, { file: live.file, inUse: () => live.deps().config }, env, now);
}
