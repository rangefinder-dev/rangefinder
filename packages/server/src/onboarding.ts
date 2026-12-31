import { isAdmin, type Live } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { SettingsRequestError } from './settings.js';

/**
 * The first-run checklist: what a new deployment's first admin is walked through, and which steps
 * are done now. Every answer is worked out from the settings in use. Nothing here writes: putting
 * the list away is the one tier 2 setting `onboarding.dismissed`, saved through the Settings route
 * like any other, and nothing else is kept.
 */

/**
 * `done`: the settings show it is in place. `todo`: they do not. `blocked`: it cannot be done yet,
 * and `note` says what comes first. `run`: a check to run when the steps above are in place; it is
 * a button, not a setting, so there is nothing to tick.
 */
export type OnboardingState = 'done' | 'todo' | 'blocked' | 'run';

export interface OnboardingStep {
  id: string;
  title: string;
  state: OnboardingState;
  /** Optional steps do not count against "done". */
  optional: boolean;
  /** What the step is for, in plain words. */
  why: string;
  /** What the settings say now, in plain words. */
  note: string;
  /** Where the setting is kept: only the config file can change a "file" step. */
  where: 'file' | 'app' | 'check';
  /** An address in the web app (a Settings section, or the Setup check). */
  link: { to: string; label: string };
}

export interface OnboardingResponse {
  /** True once an admin has put the list away. */
  dismissed: boolean;
  /** False when nothing can be saved here (no store): the list can be read, but not put away. */
  canDismiss: boolean;
  steps: OnboardingStep[];
  /** Steps that count (not optional, not a check to run) and how many of them are done. */
  done: number;
  total: number;
}

const FILE_WHO =
  'It is set in the config file, so ask whoever runs this deployment (on a shared server, the platform admin).';

/** The steps, from the settings in use. */
export function onboardingFor(
  live: Live,
  user: User,
  options: { tenantSettings?: boolean } = {},
): OnboardingResponse {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
  const config = live.deps().config;
  const jira =
    config.tracker.kind === 'jira' ||
    config.tracker.kind === 'jira-server' ||
    config.tracker.kind === 'azure-boards'
      ? config.tracker
      : null;
  const jiraOnly = config.tracker.kind === 'jira' ? config.tracker : null;
  const azureBoards = config.tracker.kind === 'azure-boards';
  const trackerName = azureBoards
    ? 'Azure Boards'
    : config.tracker.kind === 'jira-server'
      ? 'Jira Server'
      : 'Jira';
  const gitlab = config.sourceControl.kind === 'gitlab';
  const bitbucket = config.sourceControl.kind === 'bitbucket';
  const azure = config.sourceControl.kind === 'azure-repos';
  const github = config.sourceControl.kind === 'github' || gitlab || bitbucket || azure;
  const host = gitlab ? 'GitLab' : bitbucket ? 'Bitbucket' : azure ? 'Azure Repos' : 'GitHub';
  const connected = jira !== null || github;

  const shared = options.tenantSettings === true;
  const steps: OnboardingStep[] = [
    {
      id: 'jira',
      title: `Connect ${trackerName}`,
      state: jira ? 'done' : 'todo',
      optional: false,
      why: `${trackerName} holds the work. Rangefinder reads it and never keeps it.`,
      note: jira ? `${trackerName} is connected.` : `${trackerName} is not connected yet. ${FILE_WHO}`,
      where: 'file',
      link: { to: '/check', label: 'Open the Setup check' },
    },
    {
      id: 'github',
      title: `Connect ${host}`,
      state: github ? 'done' : 'todo',
      optional: false,
      why: `${host} holds the code and the ${gitlab ? 'merge' : 'pull'} requests that the boards and the review read.`,
      note: github ? `${host} is connected.` : `${host} is not connected yet. ${FILE_WHO}`,
      where: 'file',
      link:
        github && !gitlab && !bitbucket && !azure
          ? { to: '/settings#setting-sourceControl-repos', label: 'Open the GitHub repos setting' }
          : { to: '/check', label: 'Open the Setup check' },
    },
    {
      id: 'confluence',
      title: 'Connect Confluence',
      state: config.documents ? 'done' : 'todo',
      optional: true,
      why: 'Confluence is where linked pages are read from, for specifying work. You can leave it out.',
      note: config.documents
        ? 'Pages can be read from Confluence.'
        : `Confluence is not connected, so linked pages are not read. ${FILE_WHO}`,
      where: 'file',
      link: { to: '/check', label: 'Open the Setup check' },
    },
    {
      id: 'status-map',
      title: `Say which ${trackerName} ${azureBoards ? 'state' : 'status'} is which stage`,
      state: jira ? (Object.keys(jira.statusMap).length > 0 ? 'done' : 'todo') : 'blocked',
      optional: false,
      why: 'A status that is not listed is reported, never guessed. "Suggest from Jira" fills it in for you to check.',
      note: jira
        ? `${Object.keys(jira.statusMap).length} ${trackerName} ${azureBoards ? `state${Object.keys(jira.statusMap).length === 1 ? ' is' : 's are'}` : `status${Object.keys(jira.statusMap).length === 1 ? ' is' : 'es are'}`} placed in a stage.`
        : 'Connect Jira first.',
      where: 'app',
      link: { to: '/settings#setting-tracker-statusMap', label: 'Open the status map' },
    },
    {
      id: 'platform-stories',
      title: 'Stories that are really tasks',
      state: jiraOnly ? (jiraOnly.platformStories ? 'done' : 'todo') : 'blocked',
      optional: true,
      why: 'If one slice is written as one story for each platform, this shows them together. Skip it if you do not do that.',
      note: jiraOnly
        ? jiraOnly.platformStories
          ? 'Stories are grouped as configured.'
          : 'Nothing is grouped. That is fine if every story is a slice.'
        : jira
          ? 'Only a Jira tracker groups stories.'
          : 'Connect Jira first.',
      where: 'file',
      link: { to: '/settings#section-platform-stories', label: 'Look for stories that repeat' },
    },
    {
      id: 'admins',
      title: 'Have a second admin',
      state: config.identity.kind === 'local' || config.admins.length >= 2 ? 'done' : 'todo',
      optional: false,
      why: 'With one admin, nothing can be changed while that person is away. "Who could be an admin" lists who Jira and GitHub say run the place.',
      note:
        config.identity.kind === 'local'
          ? 'Sign-in is local: the one local person is the admin.'
          : config.admins.length >= 2
            ? `${config.admins.length} admins are listed.`
            : `${config.admins.length} admin is listed. ${FILE_WHO}`,
      where: 'file',
      link: { to: '/settings#section-admins', label: 'Find who could be an admin' },
    },
    {
      id: 'identity',
      title: 'Sign-in',
      state: config.identity.kind === 'local' ? 'todo' : 'done',
      optional: false,
      why: 'Everyone signs in through your own provider. "Find sign-in details" shows what to put in the file for a proxy.',
      note:
        config.identity.kind === 'local'
          ? 'Sign-in is local, for one person on one machine.'
          : `Sign-in is by ${config.identity.kind}.`,
      where: 'file',
      link: { to: '/settings#section-identity', label: 'Find sign-in details' },
    },
    {
      id: 'drift',
      title: 'Check the settings against Jira and GitHub',
      state: connected ? 'run' : 'blocked',
      optional: true,
      why: 'Points out a renamed status or a lost repo before it breaks a page. It reads and reports, and changes nothing.',
      note: connected
        ? 'Run it when the steps above are in place, and again after a workflow changes.'
        : 'Connect Jira or GitHub first.',
      where: 'check',
      link: { to: '/settings#section-drift', label: 'Check against Jira and GitHub' },
    },
    {
      id: 'setup-check',
      title: 'Run the Setup check',
      state: 'run',
      optional: true,
      why: 'Tries each connection and says what to fix, a section at a time.',
      note: 'It never sends the agent a prompt.',
      where: 'check',
      link: { to: '/check', label: 'Open the Setup check' },
    },
  ];

  // On a shared server a tenant's admins have no file: the steps that are the file's are done in the app.
  if (shared) {
    for (const step of steps) {
      if (step.where !== 'file') continue;
      step.where = 'app';
      step.note = step.note.replace(` ${FILE_WHO}`, ' Change it under Settings, Connections.');
      step.link = { to: '/settings/connections', label: 'Open Connections' };
    }
  }

  const counted = steps.filter((step) => !step.optional && step.state !== 'run');
  return {
    dismissed: config.onboarding?.dismissed === true,
    canDismiss: live.store !== null,
    steps,
    done: counted.filter((step) => step.state === 'done').length,
    total: counted.length,
  };
}

/**
 * Whether to offer the list unprompted (in the menu and on the home page) to someone who is an
 * admin: only where it can be put away again, and never in a demo, which has no store to say so.
 */
export function offerOnboarding(live: Live, user: User): boolean {
  if (live.file.demo === true || live.store === null) return false;
  if (!isAdmin(live.file, user)) return false;
  return live.deps().config.onboarding?.dismissed !== true;
}
