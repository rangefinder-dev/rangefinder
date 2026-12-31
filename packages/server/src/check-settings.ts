import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  type Effective,
  effectiveConfig,
  moveCallsPerMinute,
  movesOf,
  type RangefinderConfig,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { GROUP_MOVE_CAP } from '@rangefinder-dev/core';
import { freshReadingsPerMinute } from '@rangefinder-dev/ports';
import {
  KeyError,
  openPostgresStore,
  openStore,
  readKey,
  type Store,
  StoreError,
} from '@rangefinder-dev/store';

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

/**
 * Whether people can move work from the boards, what that needs, and how many have connected an
 * account of their own. It reads the config and a count from the store: nothing is asked of Jira,
 * and there is no token here to print.
 */
function describeMoves(config: RangefinderConfig, connected: number | null | 'unread'): string[] {
  const moves = movesOf(config);
  if (!moves) {
    return [
      'Moving work from the boards is off (tracker.moves): Rangefinder moves no ticket, and nobody can from it. docs/moves.md says how to turn it on.',
    ];
  }
  const lines = [
    'Moving work from the boards is on (tracker.moves.enabled): a signed-in person can move one issue at a time, as themselves. A move is made only ever inside a request a signed-in person makes for one named issue: nothing scheduled, no model and no rule moves anything.',
  ];
  if (config.tracker.kind === 'memory') {
    lines.push('  The tracker is sample data: a move changes it in memory, and nothing leaves this machine.');
  } else if (moves.useConfiguredAccount) {
    lines.push(
      '  The one local person moves with the account the config names (tracker.moves.useConfiguredAccount): there is nothing to connect. A token pasted on the Settings page is used in its place when a store is configured.',
    );
  } else {
    lines.push(
      `  Each person connects their own Jira account on the Settings page, with an Atlassian API token of their own. It is checked with Jira, kept sealed in the store, used only for that person's own moves, and never shown again; an admin sees only how many people are connected. The account ${
        moves.allowOtherAccountEmail
          ? 'may have another email address than the person signed in with (tracker.moves.allowOtherAccountEmail).'
          : 'must have the email address the person signed in with.'
      }`,
    );
    lines.push(
      connected === 'unread' || connected === null
        ? '  How many people have connected an account is in the store, which could not be read here.'
        : `  ${connected === 1 ? '1 person has' : `${connected} people have`} connected an account.`,
    );
  }
  lines.push(
    `  At most ${moves.perMinute} moves and checks of a connection a minute for one person (tracker.moves.perMinute); looking up the priorities a defect may be given is counted apart, at most ${moves.perMinute * 5} a minute. What a person's moves ask of Jira is bounded too: at most ${moveCallsPerMinute(moves)} requests to Jira a minute.`,
  );
  if (config.tracker.kind === 'jira') {
    if (config.tracker.platformStories) {
      lines.push(
        `  A slice shown from several stories (tracker.platformStories) moves and is reordered as all its stories together, each as the person who asks: the list of what will change is confirmed first, none is changed unless every one can make the move, a story is moved never against the direction of the move, and a slice of more than ${GROUP_MOVE_CAP} stories is changed in Jira (at most ${GROUP_MOVE_CAP} stories in one go). A story shown as a task of its slice is not moved on its own; sub-tasks and defects are moved as usual. For such a move the stories are read afresh from Jira at most ${freshReadingsPerMinute(moves)} times a minute for everyone together (a tenth of tracker.moves.perMinute, never fewer than 6): about half that many moves, since the list and the move each read once.`,
      );
    }
    lines.push(
      "  tracker.stageLabels is the config file's alone while moves are on: a move writes those labels to Jira, so the Settings page cannot change them, and a value kept for them in the store is not used.",
    );
    lines.push(
      "  Not checked here: whether the workflow has a transition between the statuses of two stages, and whether a person's account may make it. Jira is asked, as that person, when they try: nothing is known until a person tries a move. docs/jira-setup.md lists what the boards need.",
    );
  }
  return lines;
}

/** The store opened to read, or why not. A key that does not fit is said, and the store read without it. */
function openToRead(
  openWith: (key: Buffer | null) => Store,
  key: Buffer | null,
): { store: Store | null; keyFits: boolean; absent: string | null; problem: StoreError | null } {
  const open = openWith;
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
    lines.push(...describeMoves(config, null));
    return { configured: false, lines, problems };
  }
  /** How many people hold a connection of their own. A store not made yet holds none. */
  let connected: number | 'unread' = 'unread';
  let effectiveRead: Effective | null = null;
  let secretNames: { name: string; purpose: string }[] | null = null;
  const storeConfig = config.store;
  const { keyEnv } = storeConfig;
  const path = storeConfig.kind === 'postgres' ? null : storeConfig.path;
  let openWith: (withKey: Buffer | null) => Store;
  if (storeConfig.kind === 'postgres') {
    lines.push(`The store is in Postgres, in the schema ${storeConfig.schema} (store.schema).`);
    const url = env[storeConfig.urlEnv]?.trim();
    if (!url) {
      problems.push({
        message: `${storeConfig.urlEnv} (store.urlEnv) is not set, so the Postgres server cannot be reached.`,
        fix: `Set ${storeConfig.urlEnv} to the connection string of the Postgres server. The server does not start without it.`,
      });
      openWith = () => {
        throw new StoreError('absent', 'No connection string is set.');
      };
    } else {
      lines.push(`The connection string: ${storeConfig.urlEnv} is set (store.urlEnv).`);
      openWith = (withKey) =>
        openPostgresStore({
          postgres: { url, schema: storeConfig.schema, poolMax: storeConfig.poolMax, create: false },
          key: withKey,
          schemas: settingSchemas(),
          readOnly: true,
        });
    }
  } else {
    lines.push(`The store is ${storeConfig.path} (store.path).`);
    openWith = (withKey) =>
      openStore({ path: storeConfig.path, key: withKey, schemas: settingSchemas(), readOnly: true });
  }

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

  const opened = openToRead(openWith, key);
  if (opened.absent !== null) lines.push(`The store is not there yet. ${opened.absent}`);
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
        opened.keyFits
          ? `The store ${path === null ? '' : 'file '}can be read, and the key fits it.`
          : `The store ${path === null ? '' : 'file '}can be read.`,
      );
      const mode = path === null ? 0 : statSync(path).mode & 0o777;
      if (path !== null && (mode & 0o077) !== 0) {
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
      // A count, and nothing else: there is no way here to ask who, or for what they keep.
      connected = store.people.count('person-tracker');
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
    connected = 0;
  }
  const serverDraft = describeServerDraft(config, env, effectiveRead, secretNames);
  lines.push(...serverDraft.lines);
  problems.push(...serverDraft.problems);
  lines.push(adminsLine(config));
  lines.push(...describeMoves(config, connected));
  return { configured: true, lines, problems };
}
