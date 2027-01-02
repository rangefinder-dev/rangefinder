import {
  GithubListRefused,
  isAdmin,
  type JiraListing,
  type Live,
  MissingCandidateSecret,
  type StatusMapSuggestion,
  type TenantSettingsActor,
  type TenantSettingsCheck,
  type TenantSettingsEditor,
  TenantSettingsError,
  type TenantSettingsView,
} from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { StoreError } from '@rangefinder-dev/store';
import { z } from 'zod';
import { SettingsRequestError } from './settings.js';

/**
 * Where a tenant's own admins change their tenant's connections, admins, sign-in and modules
 * from the app, because on a shared server they have no config file to edit. Every route here is
 * admin only and is bound to the tenant of the request: the editor it is given is made for that
 * tenant alone, so there is no way to name another one.
 *
 * Nothing here returns, logs or keeps a secret's value. A config names a secret; the vault (see
 * settings.ts) holds it write-only. The only secret facts said here are a name and where it would
 * be read from.
 */

const SectionsBody = z.strictObject({ sections: z.record(z.string().max(40), z.json()) });
const SaveBody = z.strictObject({
  sections: z.record(z.string().max(40), z.json()),
  version: z.number().int().min(0),
});
const RevertBody = z.strictObject({
  seq: z.number().int().min(1).optional(),
  version: z.number().int().min(0),
});

const GithubLookupBody = z.strictObject({
  apiUrl: z.string().max(300),
  tokenEnv: z.string().max(100),
});

const JiraLookupBody = z.strictObject({
  baseUrl: z.string().max(300),
  projectKey: z.string().max(100),
  auth: z.strictObject({ emailEnv: z.string().max(100), tokenEnv: z.string().max(100) }),
});

const JiraListBody = z.strictObject({
  what: z.enum(['projects', 'fields', 'teams']),
  baseUrl: z.string().max(300),
  /** Left out when the project is what is being chosen: a placeholder stands in, and is never used. */
  projectKey: z.string().max(100).optional(),
  owningTeamField: z.string().max(100).optional(),
  auth: z.strictObject({ emailEnv: z.string().max(100), tokenEnv: z.string().max(100) }),
});

const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
function plain(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (depth >= 10) return false;
  if (Array.isArray(value)) return value.every((one) => plain(one, depth + 1));
  return Object.entries(value).every(([key, one]) => !RESERVED.has(key) && plain(one, depth + 1));
}

const actorOf = (user: User): TenantSettingsActor => ({ name: user.name, email: user.email });

function guard(live: Live, user: User, editor: TenantSettingsEditor | undefined): TenantSettingsEditor {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
  // One config file, or a platform with no platform admin: there is nothing to save through.
  if (!editor) throw new SettingsRequestError(404, 'not_available');
  return editor;
}

/** The names of the tenant's own secrets, never their values. */
function secretNames(live: Live): string[] {
  try {
    return live.store ? live.store.vault.list().map((secret) => secret.name) : [];
  } catch (error) {
    if (error instanceof StoreError) throw new SettingsRequestError(503, 'store_unavailable');
    throw error;
  }
}

async function asRequest<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof TenantSettingsError)) throw error;
    const issues = error.problems.map((one) => ({
      path: one.path.slice(0, 200),
      message: one.message.slice(0, 400),
    }));
    switch (error.code) {
      case 'invalid_config':
        throw new SettingsRequestError(400, 'invalid_settings', issues);
      case 'invalid':
        throw new SettingsRequestError(400, 'bad_request');
      case 'not_found':
      case 'no_such_version':
        throw new SettingsRequestError(404, error.code);
      case 'listed_in_file':
        throw new SettingsRequestError(409, 'managed_in_file');
      case 'deleted':
      case 'stale':
      case 'sign_in_not_validated':
        throw new SettingsRequestError(409, error.code);
      case 'identity_clash':
        throw new SettingsRequestError(409, error.code, issues);
      case 'audit_failed':
        throw new SettingsRequestError(503, 'audit_failed');
    }
  }
}

export interface TenantSettingsResponse extends TenantSettingsView {
  /** True when the vault can be used to set the secrets the settings name. */
  vault: boolean;
  /**
   * Why the saved connections are not the ones in use (a secret they name is not set, naming which),
   * or null when they are. While it is said, a tick would be a free one.
   */
  notRunning: string | null;
}

export function readTenantSettings(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
): Promise<TenantSettingsResponse> {
  const one = guard(live, user, editor);
  return asRequest(() => ({
    ...one.read(secretNames(live)),
    vault: live.store?.hasKey === true,
    notRunning: live.storeProblem(),
  }));
}

export function checkTenantSettings(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<TenantSettingsCheck> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? SectionsBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  return asRequest(() => one.validate(actorOf(user), sent.data.sections, secretNames(live)));
}

export function saveTenantSettings(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<TenantSettingsResponse> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? SaveBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  return asRequest(async () => {
    const view = await one.save(actorOf(user), sent.data, secretNames(live));
    noteSaved(live, user, 'tenant-settings.saved', view);
    return { ...view, vault: live.store?.hasKey === true, notRunning: live.storeProblem() };
  });
}

export function revertTenantSettings(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<TenantSettingsResponse> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? RevertBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  return asRequest(async () => {
    const view = await one.revert(actorOf(user), sent.data, secretNames(live));
    noteSaved(live, user, 'tenant-settings.reverted', view);
    return { ...view, vault: live.store?.hasKey === true, notRunning: live.storeProblem() };
  });
}

/**
 * Writes into the tenant's audit log that these settings were saved or taken back, with the names of
 * the parts that changed (never a value), and that the admins changed when they did. The save is made
 * already, so a log that cannot be written to does not undo it: the save stands.
 */
function noteSaved(
  live: Live,
  user: User,
  action: 'tenant-settings.saved' | 'tenant-settings.reverted',
  view: TenantSettingsView,
): void {
  const by = actorOf(user);
  const parts = view.history[0]?.sections ?? [];
  try {
    live.store?.audit.record({
      action,
      by,
      detail: { parts: parts.length > 0 ? parts.join(', ') : 'none' },
    });
    if (parts.includes('admins')) {
      const admins = view.sections.admins;
      live.store?.audit.record({
        action: 'role.changed',
        by,
        detail: { admins: Array.isArray(admins) ? admins.length : 0 },
      });
    }
  } catch {
    // Nothing is said of why: the log is not the settings' to fail.
  }
}

/**
 * A secret the tenant's settings name cannot be deleted: with it gone the connection could not be
 * made, the tenant could not be built, and nobody could open the page to put it right. Change the
 * setting first. (Replacing the secret is always allowed.) Does nothing where no editor is given
 * or the person is not an admin: the delete route then answers as it always did.
 */
export function refuseSecretInUse(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  name: string,
): void {
  if (!editor || !isAdmin(live.file, user)) return;
  let view: TenantSettingsView;
  try {
    view = editor.read(secretNames(live));
  } catch (error) {
    if (error instanceof TenantSettingsError) return;
    throw error;
  }
  const use = view.secrets.find((one) => one.name === name && one.source === 'secret');
  if (use) {
    throw new SettingsRequestError(409, 'secret_in_use', [
      {
        path: use.path,
        message: `${use.path} uses this secret. Change that setting first, or replace the secret instead of deleting it.`,
      },
    ]);
  }
}

/** Why Jira could not be read, in words that name no secret and repeat nothing Jira said. */
function jiraWhy(error: unknown): string {
  if (error instanceof MissingCandidateSecret)
    return 'A secret the settings name is not set. Add it under Secrets first.';
  const status =
    error instanceof PortUnavailableError &&
    error.cause !== null &&
    typeof error.cause === 'object' &&
    'status' in error.cause &&
    typeof error.cause.status === 'number'
      ? error.cause.status
      : null;
  if (status === 401 || status === 403) {
    return 'Jira did not accept the account. Check the email and token, and that the account can see the project.';
  }
  if (status === 404) return 'Jira has no such project, or the account cannot see it. Check the project key.';
  return 'Jira could not be reached. Check the address, then try again.';
}

/**
 * The statuses of the Jira project an admin has typed but not saved yet, with the stage each one's
 * name suggests, so that the status map can be built in the app. It reads with the tenant's own
 * secrets through the tenant's guarded fetch, shows no value of either, and changes nothing: the map
 * is saved only when the admin saves the Jira settings.
 */
export function suggestTenantJiraStatuses(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<StatusMapSuggestion> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? JiraLookupBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  return asRequest(async () => {
    const candidate = await one.probeJira(actorOf(user), sent.data, secretNames(live));
    try {
      return await live.suggestStatusMapOf(candidate);
    } catch (error) {
      if (error instanceof TenantSettingsError) throw error;
      throw new SettingsRequestError(503, 'jira_unreachable', [{ path: 'tracker', message: jiraWhy(error) }]);
    }
  });
}

/**
 * One list of the Jira site an admin is setting up: its projects, the fields a team could be kept in, or the
 * teams on a project's tickets, read with the secrets the settings name before anything is saved. Changes nothing.
 */
export function listTenantJira(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<JiraListing> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? JiraListBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  const { what, owningTeamField, projectKey, ...site } = sent.data;
  if (what === 'teams' && (!projectKey || !/^customfield_\d{1,12}$/.test(owningTeamField ?? ''))) {
    throw new SettingsRequestError(400, 'bad_request');
  }
  return asRequest(async () => {
    const candidate = await one.probeJira(
      actorOf(user),
      { ...site, projectKey: projectKey || 'PROJECT' },
      secretNames(live),
    );
    try {
      return await live.listJiraOf(owningTeamField ? { ...candidate, owningTeamField } : candidate, what);
    } catch (error) {
      if (error instanceof TenantSettingsError) throw error;
      throw new SettingsRequestError(503, 'jira_unreachable', [{ path: 'tracker', message: jiraWhy(error) }]);
    }
  });
}

/** Why GitHub could not be read, in words that name no secret and repeat nothing GitHub said. */
function githubWhy(error: unknown): string {
  if (error instanceof MissingCandidateSecret)
    return 'A secret the settings name is not set. Add it under Secrets first.';
  if (error instanceof GithubListRefused && (error.status === 401 || error.status === 403)) {
    return 'GitHub did not accept the token. Check that it is current and can read repositories.';
  }
  return 'GitHub could not be reached. Check the address, then try again.';
}

/**
 * The repositories the GitHub token an admin has chosen (not saved yet) can see, so that repositories are
 * chosen from a list and not typed. Reads with the tenant's own secret through the tenant's guarded fetch,
 * shows no value of either, and changes nothing: the choice is saved only when the admin saves the settings.
 */
export function listTenantGithubRepos(
  live: Live,
  user: User,
  editor: TenantSettingsEditor | undefined,
  body: unknown,
): Promise<{ repos: string[]; cut: boolean }> {
  const one = guard(live, user, editor);
  const sent = plain(body) ? GithubLookupBody.safeParse(body) : null;
  if (!sent?.success) throw new SettingsRequestError(400, 'bad_request');
  return asRequest(async () => {
    const candidate = await one.probeGithub(actorOf(user), sent.data, secretNames(live));
    try {
      return await live.listGithubReposOf(candidate);
    } catch (error) {
      if (error instanceof TenantSettingsError) throw error;
      throw new SettingsRequestError(503, 'github_unreachable', [
        { path: 'sourceControl', message: githubWhy(error) },
      ]);
    }
  });
}
