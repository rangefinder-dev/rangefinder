import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  type Effective,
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

/** Whether a program of that name is on the PATH. Looked for, never run. */
function onPath(program: string, env: Env): boolean {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    try {
      accessSync(join(dir, program), constants.X_OK);
      return true;
    } catch {
      // Not in this one.
    }
  }
  return false;
}

/**
 * How drafting plans on the server stands: what the file allows it to reach, and whether what the
 * app chose is all there. Nothing is cloned and no model is asked; no secret's value is read.
 */
/** A host name that looks like one inside a private network: reachable from the server and from nowhere else. */
export function looksInternal(host: string): boolean {
  return (
    !host.includes('.') ||
    /\.(internal|local|localhost|lan|corp|intranet)$/.test(host) ||
    host.endsWith('.home.arpa')
  );
}

function describeServerDraft(
  config: RangefinderConfig,
  env: Env,
  effective: Effective | null,
  secrets: readonly { name: string; purpose: string }[] | null,
): Pick<SettingsCheck, 'lines' | 'problems'> {
  const file = config.plan.serverDraft;
  if (!file) return { lines: [], problems: [] };
  const lines: string[] = [];
  const problems: SettingsCheck['problems'] = [];
  const megabytes = Math.round(file.maxRepoBytes / 1_000_000);
  lines.push(
    `Drafting plans on the server is set up (plan.serverDraft): the server keeps its own copies of repos under ${file.dir}, at most ${file.maxRepos} of them, each at most ${megabytes} MB, and sends the file contents a model asks for to the model's API.`,
  );
  lines.push(
    `  A model API may be at: ${file.allowedModelHosts.join(', ')} (plan.serverDraft.allowedModelHosts).`,
  );
  lines.push(
    `  At most ${file.limits.perPersonPerDay} plans a day are drafted for one person and ${file.limits.perDay} for everyone (plan.serverDraft.limits); the count starts again at 00:00 UTC.`,
  );
  // Nothing here looks a host up or asks whose it is: the lists say where a key and a token may be
  // sent, and whoever wrote them is believed.
  lines.push(
    '  Hosts in the two allow-lists are trusted as written: the model key is sent to a model host, and the token for cloning to a git host, whatever those names resolve to from where Rangefinder runs.',
  );
  for (const host of [...file.allowedModelHosts, ...file.allowedGitHosts].filter(looksInternal)) {
    lines.push(
      `Warning: ${host} looks like a name inside a private network. If that is meant, nothing is wrong; if not, a name like this resolves to whatever the server's own network says it is. Check plan.serverDraft's allowed hosts.`,
    );
  }
  if (file.allowedRepos.length === 0) {
    lines.push(
      'Warning: no repo can be cloned: plan.serverDraft.allowedRepos is empty or left out, so no plan can be drafted. Name the repos, or an owner as "owner/*".',
    );
  } else {
    lines.push(
      `  Repos that may be cloned, over https from ${file.allowedGitHosts.join(', ') || '(no host)'}: ${file.allowedRepos.join(', ')} (plan.serverDraft.allowedRepos).`,
    );
    if (file.allowedRepos.some((pattern) => pattern.endsWith('/*'))) {
      lines.push(
        '  Note: "owner/*" lets any signed-in person have the server clone any repo of that owner the token can read, by naming it in a task. The token is the real limit: use a read-only one scoped to that owner.',
      );
    }
  }
  if (!onPath('git', env)) {
    problems.push({
      message: 'git is not on the PATH, and drafting plans on the server clones repos with it.',
      fix: 'Install git where Rangefinder runs. The published image has it.',
    });
  }
  const settings = effective?.config.plan.serverDraft;
  if (!settings) {
    lines.push('  Which model and which repos are chosen is in the store, which could not be read here.');
    return { lines, problems };
  }
  const inVault = (name: string, purpose: string) =>
    secrets === null || secrets.some((secret) => secret.name === name && secret.purpose === purpose);
  const missing = (name: string, what: string, purpose: string) =>
    problems.push({
      message: `The secret ${name}, named as ${what}, is not in the vault as one kept for that (purpose ${purpose}).`,
      fix: `Open Settings in the app as an admin and save it under Secrets with the purpose ${purpose}. A secret kept for anything else is never used here. No plan can be drafted until it is there.`,
    });
  if (settings.model === null) {
    lines.push(
      '  No model is chosen yet (plan.serverDraft.model): an admin chooses one on the Settings page.',
    );
  } else {
    lines.push(
      `  The model is ${oneLine(settings.model.model)} (${settings.model.provider}); its key is the secret ${settings.model.keySecret}.`,
    );
    if (!inVault(settings.model.keySecret, 'model-key')) {
      missing(settings.model.keySecret, "the model's key", 'model-key');
    }
  }
  const count = Object.keys(settings.repos).length;
  lines.push(
    `  ${plural(count, 'repo is', 'repos are')} listed by hand (plan.serverDraft.repos); ${
      settings.gitSecret === null
        ? 'no token is sent when cloning (plan.serverDraft.gitSecret is empty), which only public repos allow.'
        : `the token for cloning is the secret ${settings.gitSecret}.`
    }`,
  );
  if (settings.gitSecret !== null && !inVault(settings.gitSecret, 'git-token')) {
    missing(settings.gitSecret, 'the token for cloning', 'git-token');
  }
  return { lines, problems };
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
  let effectiveRead: Effective | null = null;
  let secretNames: { name: string; purpose: string }[] | null = null;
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
      effectiveRead = effective;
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
      secretNames = secrets.map((secret) => ({ name: secret.name, purpose: secret.purpose }));
      lines.push(
        secrets.length === 0
          ? 'No secrets are in the vault.'
          : `${plural(secrets.length, 'secret is', 'secrets are')} in the vault: ${secrets
              .map((secret) => `${oneLine(secret.name)} (${secret.purpose})`)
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
  // A store not made yet holds nothing: the file's own values are what is in use.
  if (opened.absent !== null) {
    effectiveRead = effectiveConfig(config, { overrides: [], problems: [] });
    secretNames = [];
  }
  const serverDraft = describeServerDraft(config, env, effectiveRead, secretNames);
  lines.push(...serverDraft.lines);
  problems.push(...serverDraft.problems);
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
