import { statSync } from 'node:fs';
import {
  effectiveConfig,
  type RangefinderConfig,
  settingSchemas,
  settingsAsConfig,
} from '@rangefinder-dev/compose';
import { KeyError, openStore, readKey, type Store, StoreError } from '@rangefinder-dev/store';
import { stringify } from 'yaml';

/**
 * What "rangefinder check" and "rangefinder settings export" say about the store. Everything here
 * reads: the store is opened for reading only, nothing is made, and no secret's value is asked
 * for, so there is none to print.
 */

export interface SettingsCheck {
  /** False when the config names no store. */
  configured: boolean;
  lines: string[];
  problems: { message: string; fix: string }[];
}

type Env = Record<string, string | undefined>;

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** A name someone signed in with, on one line of a terminal: it may hold anything. */
const oneLine = (text: string, max = 100): string =>
  String(text)
    .slice(0, max * 2)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, max);

const day = (at: string): string => (/^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : 'an unknown date');

function adminsLine(config: RangefinderConfig): string {
  if (config.identity.kind === 'local') {
    return 'Identity is local: the one local person is the admin, whatever "admins" lists.';
  }
  const count = (config.admins ?? []).length;
  if (count === 0) {
    return 'No admins are listed (admins), so nobody can change settings or secrets from the app.';
  }
  const listed = `${plural(count, 'admin is', 'admins are')} listed (admins).`;
  // Not tested here: that needs a real assertion. What is said is what the config asks for.
  return config.identity.adminsNeedVerifiedEmail === false
    ? `${listed} A listed address is enough to be one: identity.adminsNeedVerifiedEmail is off.`
    : `${listed} To be one, the proxy's assertion must say the email address is verified, with email_verified: true (identity.adminsNeedVerifiedEmail). If your identity provider does not send that claim, nobody is an admin until it is switched off.`;
}

/** The store opened to read, or why not. A key that does not fit is said, and the store read without it. */
function openToRead(
  path: string,
  key: Buffer | null,
): { store: Store | null; keyFits: boolean; absent: string | null; problem: StoreError | null } {
  const open = (withKey: Buffer | null) =>
    openStore({ path, key: withKey, schemas: settingSchemas(), readOnly: true });
  try {
    return { store: open(key), keyFits: key !== null, absent: null, problem: null };
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    if (error.reason === 'absent')
      return { store: null, keyFits: false, absent: error.message, problem: null };
    if (error.reason !== 'wrong-key') return { store: null, keyFits: false, absent: null, problem: error };
    try {
      return { store: open(null), keyFits: false, absent: null, problem: error };
    } catch {
      return { store: null, keyFits: false, absent: null, problem: error };
    }
  }
}

export function describeSettings(config: RangefinderConfig, env: Env): SettingsCheck {
  const lines: string[] = [];
  const problems: SettingsCheck['problems'] = [];
  if (!config.store) {
    lines.push(
      'No store is configured (store), so settings are changed only in the config file and there is no vault. docs/settings.md says how to turn one on.',
    );
    lines.push(adminsLine(config));
    return { configured: false, lines, problems };
  }
  const { path, keyEnv } = config.store;
  lines.push(`The store is ${path} (store.path).`);

  let key: Buffer | null = null;
  try {
    key = readKey(env[keyEnv], keyEnv);
    lines.push(`The key: ${keyEnv} is set and is the right shape (store.keyEnv).`);
  } catch (error) {
    if (!(error instanceof KeyError)) throw error;
    // The words name the variable and the shape wanted; what the variable held is never in them.
    problems.push({
      message: `${error.message} (store.keyEnv)`,
      fix: `Set ${keyEnv} to the key this store was made with. For a store that has not been made yet, "rangefinder store new-key" prints a fresh one. The server does not start without it.`,
    });
  }

  const opened = openToRead(path, key);
  if (opened.absent !== null) lines.push(`The store file is not there yet. ${opened.absent}`);
  if (opened.problem) {
    problems.push({
      message: opened.problem.message,
      fix:
        opened.problem.reason === 'wrong-key'
          ? `Set ${keyEnv} to the key the store was made with. If that key is lost, so are the secrets: move the file aside, start with a new key and set them again.`
          : 'docs/settings.md, "When the store cannot be used", says what each of these means and how to recover. The server does not start until it is put right.',
    });
  }
  const { store } = opened;
  if (store) {
    try {
      lines.push(
        opened.keyFits ? 'The store file can be read, and the key fits it.' : 'The store file can be read.',
      );
      const mode = statSync(path).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        problems.push({
          message: `The store file can be read by other users of this machine (its mode is ${mode.toString(8).padStart(3, '0')}).`,
          fix: `Make it its owner's alone: chmod 600 ${path}`,
        });
      }
      const effective = effectiveConfig(config, store.settings.all());
      const changed = effective.settings.filter((setting) => setting.source === 'app');
      if (changed.length === 0) {
        lines.push("No setting is changed in the app: every value is the config file's.");
      } else {
        lines.push(`${plural(changed.length, 'setting is', 'settings are')} changed in the app:`);
        for (const setting of changed) {
          const who = setting.by ? `${oneLine(setting.by.name)} (${oneLine(setting.by.email)})` : 'someone';
          lines.push(`  ${setting.key}: changed by ${who} on ${day(setting.at ?? '')}`);
        }
      }
      for (const problem of effective.problems) {
        problems.push({
          message: `The value kept in the store for ${oneLine(problem.key)} ${oneLine(problem.message, 300)}, so the config file's value is in use.`,
          fix: 'Open Settings in the app as an admin and save the setting again, or choose "Return to the config file\'s value".',
        });
      }
      const secrets = store.vault.list();
      lines.push(
        secrets.length === 0
          ? 'No secrets are in the vault.'
          : `${plural(secrets.length, 'secret is', 'secrets are')} in the vault: ${secrets
              .map((secret) => oneLine(secret.name))
              .join(', ')}. Values are never shown.`,
      );
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      problems.push({
        message: error.message,
        fix: 'Run the check again; docs/settings.md says how to recover a store.',
      });
    } finally {
      store.close();
    }
  }
  lines.push(adminsLine(config));
  return { configured: true, lines, problems };
}

/**
 * The settings in use, as YAML that could be pasted into the config file, with a comment for each
 * one that was changed in the app. A name in a comment is made one line: it cannot add a setting.
 */
export function exportSettings(effective: ReturnType<typeof effectiveConfig>): {
  out: string[];
  err: string[];
} {
  const out = [
    '# The settings that can be changed in the app, as they are in use now.',
    '# Each can be pasted under the same key in the config file. See docs/settings.md.',
  ];
  for (const setting of effective.settings) {
    if (setting.source !== 'app') continue;
    const who = setting.by ? oneLine(setting.by.name) : 'someone';
    out.push(`# ${setting.key}: changed in the app by ${who} on ${day(setting.at ?? '')}`);
  }
  out.push(stringify(settingsAsConfig(effective.settings), { lineWidth: 0 }).trimEnd());
  const err = effective.problems.map(
    (problem) =>
      `Warning: the value kept in the store for ${oneLine(problem.key)} ${oneLine(problem.message, 300)}; the config file's value is used.`,
  );
  return { out, err };
}
