import { constants } from 'node:fs';
import { access, lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BOARD_COLUMNS } from '@rangefinder-dev/board-summary';
import { checkWorktreeDir, defaultWorktreeDir, gitVersion } from '@rangefinder-dev/checkouts';
import {
  apiBaseUrl,
  apiTokenLimitField,
  assertSafeToServe,
  CLAUDE_CODE_FLAGS_READ_FROM,
  ConfigError,
  DEFAULT_SPECIFY_LIMITS,
  type ExporterStats,
  mappingFindings,
  mappingLines,
  type ProjectIssueType,
  type RangefinderConfig,
  releaseSettings,
  resolveCommand,
  resolveExporter,
  taskLinkFinding,
  taskTieFindings,
  UnconfiguredAgent,
} from '@rangefinder-dev/compose';
import {
  brief,
  DEFAULT_HISTORY_WEEKS,
  DEFAULT_SLICE_NAME_FORM,
  defectOnReleaseBoard,
  defectOnTeamBoard,
  type EnvironmentMap,
  environmentMapPage,
  historyWindow,
  isReleased,
  NO_ACCESSIBILITY_LEVEL,
  namesAccessibilityLevel,
  RUNG_WORDS,
  resolveSliceLimit,
  rungsFor,
  SELECTED_SUGGESTED,
  STAGES,
  type Stage,
  StageSchema,
  sliceStage,
  stageWritten,
  type TrackerProblem,
  tallyDefects,
} from '@rangefinder-dev/core';
import { readGuidance } from '@rangefinder-dev/plan';
import {
  type AgentFailure,
  type AgentRuntime,
  type AutomationFinding,
  agentFailureOf,
  BOOK_AUTOMATIONS,
  type BookAutomation,
  type Deployments,
  type Documents,
  type FlagService,
  freshReadingsPerMinute,
  type Mailer,
  type Notifier,
  type Observability,
  PortUnavailableError,
  type Probeable,
  platformRepoProblems,
  platformReposOf,
  type RankSource,
  type Releases,
  type SourceControl,
  shownLine,
  type Tracker,
  type TrackerWriter,
} from '@rangefinder-dev/ports';
import { adoptionItems, adoptionLines } from './adoption.js';
import { canProbe, commonFailure, probeReport } from './check-failures.js';
import { describeSettings, type SettingsCheck } from './check-settings.js';
import { diagnosisRestrictions } from './diagnosis.js';
import { handoffRestrictions } from './handoff.js';
import { resolveCheckout } from './plan-draft.js';
import { listSliceSummaries } from './slices.js';

/**
 * "Is my setup working?", answered one integration at a time.
 *
 * Everything here reads. There is no call in this file that writes to a tracker, comments on a pull
 * request or posts a message, and the notifier is only ever described. The agent is only described
 * too, unless the person asks for it to be tried: then it is sent one small fixed prompt.
 */

export type CheckStatus = 'ok' | 'problem' | 'not configured';
export type CheckSectionName =
  | 'config'
  | 'tracker'
  | 'source-control'
  | 'documents'
  | 'flag-service'
  | 'deployments'
  | 'agent'
  | 'notifier'
  | 'observability'
  | 'email'
  | 'telemetry'
  | 'identity'
  | 'settings'
  | 'release'
  | 'reporting'
  | 'systems'
  | 'adoption';

export interface CheckProblem {
  /** What went wrong, in words, with the adapter's own short cause where there is one. */
  message: string;
  /** What to do about it. */
  fix: string;
}

/** A tracker status that no setting gives a meaning to, and how much work it hides. */
export interface UnmappedStatus {
  /** The status as the tracker names it. */
  name: string;
  slices: number;
  tasks: number;
  /** Present only when the status hides defects. */
  defects?: number;
}

/** How many defects the Team board would be given, as data: the same numbers the section's line says. */
export interface DefectCounts {
  /** Every defect on the Team board, backlog included, listed or not. */
  onBoard: number;
  /** How many of every defect read are urgent: those on the Team board and those past it. */
  urgent: number;
  /** How many of `onBoard` the list names: fewer when the Team board's list was cut. */
  listed: number;
  /** Past proved and not released: on the Release board. */
  pastBoard: number;
  /** Every defect on the Release board, listed or not: those at proved and those past it. */
  onReleaseBoard: number;
  /** How many of `onReleaseBoard` the list names: fewer when the Release board's list was cut. */
  releaseListed: number;
}

export interface CheckSection {
  name: CheckSectionName;
  title: string;
  status: CheckStatus;
  /** What was found, and anything worth pointing out that is not a failure. */
  lines: string[];
  problems: CheckProblem[];
  /** On the tracker section only, and only when there are any: the same statuses its problem names, as data. */
  unmappedStatuses?: UnmappedStatus[];
  /** On the tracker section only, and only when defects were read. */
  defects?: DefectCounts;
}

export interface CheckReport {
  /** False when any section is a problem. */
  ok: boolean;
  sections: CheckSection[];
}

/**
 * The integrations, each built on its own so that one missing secret cannot stop the others being
 * tried. A maker may throw a ConfigError; its message names a variable and never holds a secret.
 */
export interface CheckParts {
  config: RangefinderConfig;
  configPath: string;
  tracker(): {
    tracker: Tracker;
    trackerWriter: TrackerWriter | null;
    releases?: Releases | null | undefined;
  };
  sourceControl(): SourceControl | null;
  agent(): AgentRuntime | null;
  notifier(): Notifier | null;
  /** What can read the OpenID Connect provider, with nothing sent to it. Left out, the provider is not asked. */
  identity?(): Probeable | null;
  /** The documents adapter, built on its own. Left out, it is taken that none is configured. */
  documents?(): Documents | null;
  /** The flag service adapter, built on its own. Left out, it is taken that none is configured. */
  flagService?(): FlagService | null;
  /** The deployments adapter (GitHub's or GitLab's), built on its own. Left out, it is taken that none is configured. */
  deployments?(): Deployments | null;
  /** The alerts and measures adapter, built on its own. Left out, it is taken that none is configured. */
  observability?(): Observability | null;
  /** The email sender, built on its own so that nothing is sent: only whether it can be made. Left out, it is taken that none is configured. */
  email?(): Mailer | null;
  /**
   * How the running server's exporter has done: its counters and the last send, as the exporter
   * keeps them. Left out (the command line has no running server): the last send is not known.
   */
  telemetryStatus?(): ExporterStats | null;
  /**
   * What the store holds, read without changing it. `config` above is the config in use (the
   * file's with what was changed in the app); this is told the file's own. Left out, the store
   * named by `config` is described with no key to hand.
   */
  settings?(): SettingsCheck;
  /** How long one section's calls may take in all. The adapters' own timeouts apply to each call as well. */
  sectionTimeoutMs?: number;
  /** Send the agent one small prompt. Off unless asked for: it costs money and time. */
  testAgent?: boolean;
  /** The environment programs are looked for in. Left out, this process's own. */
  env?: Record<string, string | undefined>;
  /** The time in milliseconds, for saying how long the agent took. Tests pass their own. */
  now?: () => number;
}

/** What the agent is sent when it is tried: small, harmless, and with an answer that is easy to recognise. */
export const AGENT_TEST_PROMPT = 'Reply with the single word: ready';

/** Checking twenty repos answers the question; a list of hundreds would only use up the token's allowance. */
export const MAX_REPOS_CHECKED = 20;
const DEFAULT_SECTION_TIMEOUT_MS = 60_000;
/** About how long a browser can be counted on to wait for one answer. Not a limit any browser documents. */
const BROWSER_WAITS_SECONDS = 300;
/** The marker of the plan note: reading it proves comments can be read, whether or not there is one. */
const NOTE_MARKER = 'plan';
// Longer than any cause an adapter writes, so nothing is cut here: a cut made before secrets are
// taken out could leave part of one behind.
const MAX_ALSO_NAMED = 20;
const MAX_CAUSE_CHARS = 1_000;
/** A workflow with more unmapped statuses than this is named in full only in --json. */
const MAX_STATUSES_NAMED = 40;
const MAX_STATUS_CHARS = 100;
/** What a tracker says of its own scope is its text, made from the tracker's: so many lines, each so long. */
const MAX_SCOPE_NOTES = 10;
const MAX_SCOPE_NOTE_CHARS = 2_000;

export const CHECK_TITLES: Record<CheckSectionName, string> = {
  config: 'Config',
  tracker: 'Tracker',
  'source-control': 'Source control',
  documents: 'Documents (Confluence)',
  'flag-service': 'Flag service',
  deployments: 'Deployments',
  agent: 'Agent',
  notifier: 'Notifier',
  observability: 'Alerts and measures',
  email: 'Email',
  telemetry: 'Telemetry',
  identity: 'Identity',
  settings: 'Settings and store',
  release: 'Proof and release',
  reporting: 'Reporting',
  systems: 'Systems you do not control',
  adoption: 'Adoption (advice only)',
};

class GaveUp extends Error {}

/** The answer, or GaveUp once `deadline` has passed: a call that never answers must not hang the check. */
function before<T>(deadline: number, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new GaveUp()), Math.max(0, deadline - Date.now()));
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function section(
  name: CheckSectionName,
  lines: string[],
  problems: CheckProblem[],
  configured = true,
): CheckSection {
  const status: CheckStatus = problems.length > 0 ? 'problem' : configured ? 'ok' : 'not configured';
  return { name, title: CHECK_TITLES[name], status, lines, problems };
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** The short cause an adapter gave for an outage. Adapters write these themselves; they hold no secret. */
function causeOf(error: unknown): string {
  if (error instanceof PortUnavailableError && error.cause instanceof Error) {
    return error.cause.message.replace(/\s+/g, ' ').slice(0, MAX_CAUSE_CHARS);
  }
  return '';
}

/** The line for a probe that could not be asked: not a problem, since what it probes is only extra to what was read. */
function probeUnavailable(error: unknown): string {
  const cause = causeOf(error);
  return error instanceof GaveUp
    ? 'Permissions: not checked: the service gave no answer in time.'
    : `Permissions: not checked${cause ? ` (${cause})` : ''}; reading is not affected.`;
}

/** A problem with building or calling an integration that is not an outage with a cause. */
function otherFailure(error: unknown, what: string, seconds: number): CheckProblem | null {
  if (error instanceof ConfigError) {
    return {
      message: error.message,
      fix: 'Set it in the environment Rangefinder runs in, then run the check again.',
    };
  }
  if (error instanceof GaveUp) {
    return {
      message: `${what}: gave up after ${seconds} seconds with no answer.`,
      fix: 'Check the network between this machine and the service, then run the check again.',
    };
  }
  if (error instanceof PortUnavailableError) return null;
  // Anything else is ours. Its message is not shown: what an unexpected error holds is not known.
  return {
    message: `${what}: the check itself failed unexpectedly.`,
    fix: 'Run the check again; if it repeats, report it with the config (which holds no secrets).',
  };
}

/**
 * How the Specify module stands: whether it is on, where pages may be read from and with whose
 * account, and how gatherings are limited. Nothing is contacted. Says nothing at all for a config
 * that says nothing of the module.
 */
function specifyLines(parts: CheckParts): { lines: string[]; problems: CheckProblem[] } {
  const { config } = parts;
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const on = config.modules.specify === true;
  if (!on) {
    if (config.documents)
      lines.push('Note: documents is set but modules.specify is off, so no page is read.');
    if (config.specify) {
      lines.push('Note: specify.limits is set but modules.specify is off, so nothing is gathered.');
    }
    return { lines, problems };
  }
  lines.push(
    "Specify: on. A specification is kept as a note on the slice's ticket (two when one will not hold it), and a slice read on its own carries its examples where it has one.",
  );
  if (config.tracker.kind === 'none') {
    lines.push('Specify: there is no tracker, so there are no slices to specify.');
  } else if (
    (config.tracker.kind === 'jira' ||
      config.tracker.kind === 'jira-server' ||
      config.tracker.kind === 'azure-boards') &&
    !config.tracker.writes.enabled
  ) {
    lines.push(
      'Specify: tracker.writes.enabled is off, so a specification can be drafted and checked on the page but not kept.',
    );
  }
  if (config.agent.kind === 'none') {
    lines.push(
      'Specify: no agent is configured, so "Gather from sources" is not offered. Everything else works.',
    );
  }
  const documents = config.documents;
  if (!documents) {
    lines.push(
      'Specify: no documents are configured, so links to pages are not read. Pasted text and uploads are.',
    );
  } else {
    try {
      parts.documents?.();
      lines.push(
        `Specify: pages are read from Confluence at ${documents.baseUrl}, ${documents.allowedSpaces.length === 1 ? 'space' : 'spaces'} ${documents.allowedSpaces.join(', ')}, with the one account named by documents.emailEnv and documents.tokenEnv. Anyone who can use Specify can have text pulled from those spaces: list only spaces every user may read. The Documents section of this check asks which of them the account can see.`,
      );
    } catch (error) {
      const problem = otherFailure(error, 'Documents', 0);
      if (problem) problems.push(problem);
    }
  }
  if (config.agent.kind !== 'none') {
    const limits = config.specify?.limits ?? DEFAULT_SPECIFY_LIMITS;
    lines.push(
      config.store
        ? `Specify: gathering is limited to ${limits.perPersonPerDay} a day for one person and ${limits.perDay} a day for everyone (specify.limits), counted in the store.`
        : 'Specify: there is no store, so gatherings are not counted: one person may have one running at a time, and that is the only limit.',
    );
  }
  if (config.specify && !config.store) {
    lines.push(
      'Note: specify.limits is set but there is no store, so gatherings are not counted and the limits have no effect. Set "store" (docs/settings.md).',
    );
  }
  return { lines, problems };
}

function checkConfig(parts: CheckParts): CheckSection {
  const { config, configPath } = parts;
  const lines = [`Loaded ${configPath}.`];
  const modules = Object.entries(config.modules);
  const on = modules.filter(([, enabled]) => enabled).map(([name]) => name);
  const off = modules.filter(([, enabled]) => !enabled).map(([name]) => name);
  lines.push(
    `Modules on: ${on.join(', ') || 'none'}.${off.length > 0 ? ` Modules off: ${off.join(', ')}.` : ''}`,
  );
  if (!config.modules.boardSummary) {
    lines.push('Note: modules.boardSummary is off, so the Upstream, Team board and Release tabs are hidden.');
  } else {
    // The limits in use: which of them nobody set, and the one column the book gives no number for.
    const names: Record<string, string> = {
      ready: 'Planning',
      'in-build': 'In build',
      'in-testing': 'In testing',
    };
    const suggested = config.board.suggestedLimits.map(
      (column) => `${names[column] ?? column} ${config.board.limits[column]}`,
    );
    if (suggested.length > 0) {
      const many = suggested.length > 1;
      const list = many ? `${suggested.slice(0, -1).join(', ')} and ${suggested.at(-1)}` : suggested[0];
      lines.push(
        `Limits: ${list} ${many ? 'are the book\u2019s suggested limits' : 'is the book\u2019s suggested limit'}, in use because board.limits sets none for ${many ? 'those columns' : 'that column'}. The Team board says so beside ${many ? 'each' : 'it'}. Limits only advise: nothing is refused.`,
      );
    }
    if (config.board.limits['in-review'] === null) {
      lines.push(
        'Note: In review has no limit (board.limits.in-review). The book suggests the team sets one; there is no suggested number for it.',
      );
    }
    // The shaping limit: said, with that it only advises.
    const shaped = config.board.shapedLimit;
    lines.push(
      shaped === null
        ? 'Note: board.shapedLimit is null, so slices in Shaping and Specifying are not counted and nothing is said of them.'
        : `Shaping limit: a team with more than ${shaped} ${shaped === 1 ? 'slice' : 'slices'} in Shaping and Specifying together is pointed out on the Upstream board and in Walk the board (board.shapedLimit${shaped === 1 ? '; 1 is the book\u2019s number' : ''}). It advises: it is not a gate, and nothing is refused.`,
    );
    // The review limit: said, with that it only advises.
    const review = config.board.reviewLimit;
    lines.push(
      review === null
        ? 'Note: board.reviewLimit is null, so changes waiting for review are not counted against a limit.'
        : `Review limit: a team with more than ${review} ${review === 1 ? 'change' : 'changes'} (tasks In review) waiting for a review is pointed out on the Team board (board.reviewLimit; the book suggests three or four). It advises: it is not a gate, and nothing is refused.`,
    );
    // The slice limit and the name form: each said, with what it does and that nothing is refused.
    const { sliceLimit, activeSlicesLimit } = config.board;
    const resolved = resolveSliceLimit(null, config.board);
    if (activeSlicesLimit !== undefined) {
      lines.push(
        `Note: board.activeSlicesLimit is retired, and still read as the slice limit${activeSlicesLimit === null ? ' (null: no limit)' : ` (${activeSlicesLimit})`}. Use board.sliceLimit instead; a team\u2019s own limit is board.claimedLimit.`,
      );
    }
    lines.push(
      resolved.limit === null
        ? 'Note: the slice limit is off (null), so slices are not counted against a limit, and the gate two-active-slices is not there.'
        : `Slice limit: a team with more than ${resolved.limit} ${resolved.limit === 1 ? 'slice' : 'slices'} claimed and not yet proved is pointed out on the Team board and in Walk the board, and a claim that would make one more asks for a comment (${sliceLimit !== undefined ? 'board.sliceLimit' : resolved.source === 'suggested' ? `not set: ${resolved.limit} is the book\u2019s suggestion, set board.sliceLimit to change it` : `board.${resolved.source}`}). Nothing is refused.`,
    );
    // The upstream board's controls: the limit on Selected, and the limits on Claimed.
    const selected = config.board.selectedLimit;
    lines.push(
      selected === null
        ? `Note: board.selectedLimit is not set, so the limit on features in Selected is the book\u2019s suggestion of ${SELECTED_SUGGESTED}, and the board says so. Over it the board says slicing runs ahead of delivery. It advises: nothing is refused.`
        : `Selected: more than ${selected} ${selected === 1 ? 'feature' : 'features'} in Selected is pointed out on the Upstream board as slicing running ahead of delivery (board.selectedLimit). It advises: nothing is refused.`,
    );
    const claimedTeams = Object.entries(config.board.claimedLimit);
    const total = config.board.upstreamLimit;
    if (claimedTeams.length > 0) {
      lines.push(
        `Claimed: each team has its own limit (board.claimedLimit: ${claimedTeams.map(([team, limit]) => `${team} ${limit}`).join(', ')}), kept for the team boards. The Upstream board counts each team\u2019s claimed slices and no total against any limit, since a finished slice waits in Claimed until it is deployed. Nothing is refused.${total === null ? '' : ' board.upstreamLimit is not read while teams have limits, and counts nothing on the Upstream board.'}`,
      );
    } else if (total !== null) {
      lines.push(
        `Note: board.upstreamLimit (${total}) is set, but the Upstream board counts nothing against a limit on Claimed any more: the book puts the limit on each team\u2019s own board. It is still read, so the file loads. Set board.claimedLimit per team (1 or 2) for the limit that is used.`,
      );
    } else {
      lines.push(
        'Note: no limit on Claimed is set. Limits are on the team boards, not on the Upstream board: set board.claimedLimit (1 or 2 for each team) for the slice limit of a team board.',
      );
    }
    const form = config.board.sliceNameForm;
    lines.push(
      form === null
        ? 'Note: board.sliceNameForm is null, so the names of slices are not held to a form and nothing is said of them.'
        : form === DEFAULT_SLICE_NAME_FORM
          ? 'Name form: a slice named by number, such as "Claims, slice 3", is counted on the Upstream board and in Walk the board, because the book names a slice for what the user can do (board.sliceNameForm; its default, "{outcome}", holds a title to nothing else). A team that set a template of its own is held to that instead. It advises: nothing is renamed or refused.'
          : `Name form: slices whose title does not follow the template "${form}" are counted on the Upstream board and in Walk the board (board.sliceNameForm). It advises: nothing is renamed or refused.`,
    );
  }
  if (!config.modules.review)
    lines.push('Note: modules.review is off, so the review of pull requests is hidden.');
  if (!config.modules.plan) lines.push('Note: modules.plan is off, so the plan on a slice is hidden.');
  if (config.modules.review && config.sourceControl.kind === 'none') {
    lines.push('Note: modules.review is on but there is no source control, so there is nothing to review.');
  }
  if (config.modules.plan && config.tracker.kind === 'none') {
    lines.push('Note: modules.plan is on but there is no tracker, so there are no slices to plan.');
  }
  if (
    config.modules.plan &&
    (config.tracker.kind === 'jira' ||
      config.tracker.kind === 'jira-server' ||
      config.tracker.kind === 'azure-boards') &&
    !config.tracker.writes.enabled
  ) {
    lines.push(
      'Note: modules.plan is on but tracker.writes.enabled is off, so plans can be read but not submitted or approved.',
    );
  }
  const specify = specifyLines(parts);
  lines.push(...specify.lines);
  if (config.demo) lines.push('Note: demo is on. That is for the sample data only, never for real use.');
  return section('config', lines, specify.problems);
}

/** What a tracker outage looks like, as far as its cause says and no further. */
function trackerFailure(config: RangefinderConfig, cause: string, doing: string): CheckProblem {
  const tracker = config.tracker;
  if (tracker.kind === 'azure-boards') return azureBoardsFailure(tracker.tokenEnv, cause, doing);
  if (tracker.kind === 'jira-server') return jiraServerFailure(tracker.tokenEnv, cause, doing);
  const names =
    tracker.kind === 'jira'
      ? `the email in ${tracker.auth.emailEnv} and the API token in ${tracker.auth.tokenEnv}`
      : 'the credentials';
  const tokenEnv = tracker.kind === 'jira' ? tracker.auth.tokenEnv : 'the token';
  const said = cause ? ` (${cause})` : '';
  const common = commonFailure(
    {
      system: 'Jira',
      urlSetting: 'tracker.baseUrl',
      credential: tracker.kind === 'jira' ? tracker.auth.tokenEnv : 'the credentials',
      timeoutSetting: 'tracker.timeoutMs',
    },
    cause,
    doing,
  );
  // The sprint board has words of its own below, which say what to set.
  if (common && !/tracker\.scope\.sprints\.board/.test(cause)) return common;
  if (/redirect/.test(cause)) {
    return {
      message: `${doing} failed: the tracker's address answered with a redirect, which is never followed${said}.`,
      fix: 'Set tracker.baseUrl to the address Jira itself uses, with no redirect to another one (a renamed site, a http address, or a sign-in page in front of it). Open the address in a browser: where it ends up is what to put there.',
    };
  }
  if (/answered 401\b/.test(cause)) {
    return {
      message: `${doing} failed: the tracker refused the credentials${said}.`,
      fix: `Check ${names}: both must be set, belong together, and the token must not have expired or been revoked.`,
    };
  }
  // Before the statuses below: a board that is not found is not a wrong site address.
  if (/tracker\.scope\.sprints\.board/.test(cause)) {
    const fix = /answered 404\b/.test(cause)
      ? "Set tracker.scope.sprints.board to the number in the board's address in Jira: open the board and read the number after /boards/."
      : /answered 403\b/.test(cause)
        ? `Check that the account behind ${tokenEnv} is allowed to see the board, or name a board it can see in tracker.scope.sprints.board.`
        : /answered 400\b/.test(cause)
          ? 'Set tracker.scope.sprints.board to a board that has sprints (a Scrum board), or scope the list another way: tracker.scope.jql, label or features.'
          : /timed out|took too long/.test(cause)
            ? 'Try again; if it keeps happening, check the network or raise tracker.timeoutMs.'
            : /could not be reached/.test(cause)
              ? 'Check tracker.baseUrl and that this machine can reach it.'
              : 'Run the check again; if it repeats, report it with the cause above.';
    return {
      message: `${doing} failed: ${cause}.`,
      fix: `${fix} Nothing is listed until the sprints can be read: Rangefinder never shows unscoped work in their place.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing} failed: the tracker knows the credentials but would not allow this${said}.`,
      fix: `Check that the account behind ${tokenEnv} has permission to browse the project, and that the token has not been restricted.`,
    };
  }
  if (/answered 404\b/.test(cause)) {
    return {
      message: `${doing} failed: nothing answers to that at the tracker's address${said}.`,
      fix: 'Check tracker.baseUrl: it must be the site address only, such as https://your-site.atlassian.net.',
    };
  }
  if (/answered 400\b/.test(cause)) {
    const scope = tracker.kind === 'jira' ? tracker.scope : undefined;
    // The clauses the operator wrote, which the adapter passes on as they are.
    const written = [
      ...(scope?.jql ? ['tracker.scope.jql'] : []),
      ...(scope?.sprints?.orJql ? ['tracker.scope.sprints.orJql'] : []),
    ];
    // The query named sprints, and Jira refused it even after the board was read again. The project
    // and the issue types are not in doubt here more than in any query, so they are not offered.
    if (/named from tracker\.scope\.sprints\b/.test(cause)) {
      return {
        message: `${doing} failed: the tracker rejected the query${said}.`,
        fix: `Run the check again: a sprint deleted a moment ago is read afresh. If it repeats${
          written.length > 0 ? `, check the clause in ${written.join(' and ')}: you wrote it. Then` : ','
        } check that the site knows the field "sprint" (it comes with Jira Software) and that the account may see every sprint of the board in tracker.scope.sprints.board. See docs/jira.md, "Scope by sprints".`,
      };
    }
    return {
      message: `${doing} failed: the tracker rejected the query${said}.`,
      fix: /tracker\.ignoreStatuses/.test(cause)
        ? 'Check the names in tracker.ignoreStatuses, and the statuses mapped to "released" in tracker.statusMap: each must be a status the site really has, spelled as Jira spells it.'
        : written.length > 0
          ? `Check the clause in ${written.join(' and ')} first: it is the one part of the query you wrote. Then tracker.projectKey, tracker.issueTypes and tracker.owningTeamField.`
          : 'Check tracker.projectKey, tracker.issueTypes, tracker.owningTeamField and the status names in tracker.ignoreStatuses against what the site really has.',
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing} failed: the tracker took too long to answer${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise tracker.timeoutMs.',
    };
  }
  if (/could not be reached: (ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)\b/.test(cause)) {
    return {
      message: `${doing} failed: nothing could be reached at the tracker's address${said}.`,
      fix: 'Check tracker.baseUrl for a wrong address, and that this machine can reach it.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing} failed: the tracker could not be reached${said}.`,
      fix: 'Check tracker.baseUrl and that this machine can reach it.',
    };
  }
  return {
    message: cause
      ? `${doing} failed: ${cause}.`
      : `${doing} failed, and the tracker adapter did not say why.`,
    fix: 'Run "rangefinder slices" to see the same failure on its own; docs/jira.md lists what to check.',
  };
}

/** What an Azure Boards outage looks like, as far as its cause says and no further. */
function azureBoardsFailure(tokenEnv: string, cause: string, doing: string): CheckProblem {
  const said = cause ? ` (${cause})` : '';
  const common = commonFailure(
    {
      system: 'Azure DevOps',
      urlSetting: 'tracker.baseUrl',
      credential: tokenEnv,
      timeoutSetting: 'tracker.timeoutMs',
    },
    cause,
    doing,
  );
  if (common) return common;
  if (/redirect/.test(cause)) {
    return {
      message: `${doing} failed: Azure DevOps answered with a redirect, which is never followed${said}.`,
      fix: 'Set tracker.baseUrl to the address Azure DevOps itself uses (the organisation, such as https://dev.azure.com/your-organisation), with no redirect to another one.',
    };
  }
  if (/answered (401|203)\b/.test(cause)) {
    return {
      message: `${doing} failed: Azure DevOps refused the personal access token${said}.`,
      fix: `Check ${tokenEnv}: it must be set, a personal access token of this organisation, and not expired or revoked. Give no user name: Azure DevOps wants none.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing} failed: Azure DevOps knows the token but would not allow this${said}.`,
      fix: `Check that the token in ${tokenEnv} has the "Work Items (Read)" scope, and that its account may see the project.`,
    };
  }
  if (/answered 404\b/.test(cause)) {
    return {
      message: `${doing} failed: nothing answers to that at the organisation's address${said}.`,
      fix: 'Check tracker.baseUrl (the organisation) and tracker.project (as it is named in its address). Azure DevOps says the same of a project that does not exist and one the token cannot see.',
    };
  }
  if (/answered 400\b/.test(cause)) {
    return {
      message: `${doing} failed: Azure DevOps rejected the query${said}.`,
      fix: 'Check tracker.types, tracker.areaPath and tracker.iterationPath against what the project really has, spelled as Azure Boards spells them.',
    };
  }
  return {
    message: cause
      ? `${doing} failed: ${cause}.`
      : `${doing} failed, and the tracker adapter did not say why.`,
    fix: 'Run "rangefinder slices" to see the same failure on its own; docs/azure-boards.md lists what to check.',
  };
}

/** What a Jira Server or Data Center outage looks like, as far as its cause says and no further. */
function jiraServerFailure(tokenEnv: string, cause: string, doing: string): CheckProblem {
  const said = cause ? ` (${cause})` : '';
  const common = commonFailure(
    {
      system: 'Jira Server',
      urlSetting: 'tracker.baseUrl',
      credential: tokenEnv,
      timeoutSetting: 'tracker.timeoutMs',
    },
    cause,
    doing,
  );
  if (common) return common;
  if (/redirect/.test(cause)) {
    return {
      message: `${doing} failed: Jira Server answered with a redirect, which is never followed${said}.`,
      fix: 'Set tracker.baseUrl to the address Jira itself uses, including its context path if it has one (such as /jira), with no redirect to another one.',
    };
  }
  if (/answered 401\b/.test(cause)) {
    return {
      message: `${doing} failed: Jira Server refused the personal access token${said}.`,
      fix: `Check ${tokenEnv}: it must be set, a personal access token of this Jira (Jira 8.14 or later), and not expired or revoked. It is sent as a bearer token, so no user name or password goes with it.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing} failed: Jira Server knows the token but would not allow this${said}.`,
      fix: `Check that the account of the token in ${tokenEnv} may browse the project, and that Jira has not asked it for a CAPTCHA after failed sign-ins.`,
    };
  }
  if (/answered 404\b/.test(cause)) {
    return {
      message: `${doing} failed: nothing answers to that at the address${said}.`,
      fix: 'Check tracker.baseUrl, including its context path, and tracker.projectKey. Jira says the same of a project that does not exist and one the token cannot see.',
    };
  }
  if (/answered 400\b/.test(cause)) {
    return {
      message: `${doing} failed: Jira Server rejected the query${said}.`,
      fix: 'Check tracker.issueTypes against what the project really has, spelled as Jira spells them, and that tracker.epicLinkField, tracker.owningTeamField and tracker.rankField are fields of this site.',
    };
  }
  return {
    message: cause
      ? `${doing} failed: ${cause}.`
      : `${doing} failed, and the tracker adapter did not say why.`,
    fix: 'Run "rangefinder slices" to see the same failure on its own; docs/jira-server.md lists what to check.',
  };
}

function trackerProblemFix(problem: TrackerProblem): string {
  switch (problem.code) {
    case 'unmapped_status':
      return 'Add each status named to tracker.statusMap, with the stage it stands for.';
    case 'too_many_slices':
      return 'Raise tracker.maxSlices, or set defaultTeam so that fewer slices are asked for.';
    case 'too_many_released':
      return 'Lower board.releasedWithinDays, or narrow tracker.scope: recently released slices have a cap of their own, which no setting raises.';
    case 'released_unavailable':
      return 'Only the query for released slices failed: the work in flight was read with the same credentials, scope and status names, so those are not the cause. The cause is given above; if it is an outage, run the check again. If Jira refused the query, see docs/jira.md, "Recently released slices", and report it with the cause. Until then the boards show work in flight without what was released lately.';
    case 'sprint_scope':
      return 'Work is listed only from the board\'s active and future sprints and the closed sprints that ended last. If that leaves too little: start or plan a sprint on the board, raise tracker.scope.sprints.closed (10 at most), or add tracker.scope.sprints.orJql for work to show whatever its sprint. See docs/jira.md, "Scope by sprints".';
    case 'sprint_scope_cut':
      return 'The board has more sprints than Rangefinder reads (1,000 active and future, 1,000 closed), and no setting raises that: starting a sprint or a higher tracker.scope.sprints.closed does not help. Point tracker.scope.sprints.board at a board with fewer sprints, or have old sprints removed in Jira; until then, add tracker.scope.sprints.orJql for the work that is missing. See docs/jira.md, "Scope by sprints".';
    case 'too_many_defects':
      // Four different cuts, and what cures one does nothing for another.
      if (problem.cut === 'release-listed')
        return "This is the Release board's list, not the Team board's: it lists 200 defects at most in each of its two columns, proved and deployed, the urgent ones first and then the most recently updated, and no setting raises that. Every one is still counted in the column's heading. To see them all, release the defects that have gone out, so that their status is one mapped to released. See docs/jira.md, \"Defects\".";
      if (problem.cut === 'scanned')
        return 'Rangefinder looks through 2,000 defects at most, those with the highest issue numbers, and no setting raises that. What is past them is neither shown nor counted, so the board\'s counts are short until fewer are open: release or close the defects that are done with, and give the abandoned ones a status named in tracker.ignoreStatuses, which takes them out of the search itself. See docs/jira.md, "Defects".';
      if (problem.cut === 'partial')
        return 'Jira was too slow for the whole list to be read in the time allowed, which is four times tracker.timeoutMs. Run the check again; if it repeats, raise tracker.timeoutMs, or have fewer defects open (released ones and those in tracker.ignoreStatuses are never read). See docs/jira.md, "Defects".';
      return 'This is the Team board\'s list: only 200 are listed, those at proved first, then the urgent ones and then the most recently updated, and no setting raises that; every one is still counted against the limits. To see them all, release or close the defects that are done with, or give the abandoned ones a status named in tracker.ignoreStatuses. See docs/jira.md, "Defects".';
    case 'defects_unavailable':
      return 'Set tracker.defects.issueType to the issue type the site raises defects as on their own (Jira\'s is "Bug"; it must not be a sub-task type), or remove tracker.defects to leave defects unread. See docs/jira.md, "Defects".';
    case 'too_many_tasks':
      return 'Some tasks were left out because there are too many; fewer slices in flight would bring them back.';
    default:
      return 'See docs/jira.md, "How things are read".';
  }
}

/** The unmapped statuses among the problems, most work hidden first, and the problems that are not that. */
function unmappedStatuses(problems: readonly TrackerProblem[]): {
  statuses: UnmappedStatus[];
  rest: TrackerProblem[];
} {
  const byName = new Map<string, UnmappedStatus>();
  const rest: TrackerProblem[] = [];
  for (const problem of problems) {
    // What the problem carries, never its words: a reworded message must not undo the grouping.
    if (problem.code !== 'unmapped_status' || !problem.status || problem.count === undefined) {
      rest.push(problem);
      continue;
    }
    const name = problem.status;
    const status = byName.get(name) ?? { name, slices: 0, tasks: 0 };
    if (problem.of === 'defect') status.defects = (status.defects ?? 0) + problem.count;
    else status[problem.of === 'task' ? 'tasks' : 'slices'] += problem.count;
    byName.set(name, status);
  }
  // A sort keeps the order they were met in where the counts are equal.
  const hides = (s: UnmappedStatus): number => s.slices + s.tasks + (s.defects ?? 0);
  const statuses = [...byName.values()].sort((a, b) => hides(b) - hides(a));
  return { statuses, rest };
}

/** The tracker's text on one line of a terminal: it may hold anything. */
const oneLine = (text: string, max: number): string =>
  String(text)
    .slice(0, max * 2)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .slice(0, max);

/** A status name on one line of a terminal. */
const shown = (name: string, max = MAX_STATUS_CHARS): string => oneLine(name, max);

/** Words YAML reads as something other than text, in one version of it or another. */
const YAML_WORDS = /^(?:true|false|null|yes|no|on|off|y|n)$/i;

/** A status name as a key in YAML: as it is when that is plainly safe, otherwise in double quotes. */
function yamlKey(name: string): string {
  if (/^[A-Za-z](?:[A-Za-z0-9 _-]*[A-Za-z0-9_-])?$/.test(name) && !YAML_WORDS.test(name)) return name;
  // JSON's quoting is YAML's double-quoted form, and writes every control character as an escape.
  return JSON.stringify(name).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Every unmapped status as one problem: what is hidden, the lines that would map it, and the other ways out. */
function unmappedProblem(statuses: readonly UnmappedStatus[]): CheckProblem {
  const slices = statuses.reduce((sum, s) => sum + s.slices, 0);
  const tasks = statuses.reduce((sum, s) => sum + s.tasks, 0);
  const defects = statuses.reduce((sum, s) => sum + (s.defects ?? 0), 0);
  const counted = [
    ...(slices > 0 ? [plural(slices, 'slice')] : []),
    ...(tasks > 0 ? [plural(tasks, 'task')] : []),
    ...(defects > 0 ? [plural(defects, 'defect')] : []),
  ].join(' and ');
  // Slices as a bare number, which is what the paste block is mostly about; anything else by name.
  const count = (s: UnmappedStatus): string => {
    const others = [
      ...(s.tasks > 0 ? [plural(s.tasks, 'task')] : []),
      ...((s.defects ?? 0) > 0 ? [plural(s.defects ?? 0, 'defect')] : []),
    ].join(' and ');
    return s.slices === 0 ? others : others === '' ? String(s.slices) : `${s.slices}, and ${others}`;
  };
  const named = statuses.slice(0, MAX_STATUSES_NAMED);
  const more = statuses.length - named.length;
  return {
    message:
      `${counted} ${slices + tasks + defects === 1 ? 'is' : 'are'} hidden because ` +
      `${plural(statuses.length, 'Jira status is', 'Jira statuses are')} not mapped to a stage: ` +
      `${named.map((s) => `${shown(s.name)} (${count(s)})`).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    fix: [
      'Add these lines to tracker.statusMap in the config, putting a stage in place of each <stage>:',
      ...named.map((s) => `  ${yamlKey(s.name)}: <stage>`),
      ...(more > 0
        ? [`${plural(more, 'more status is', 'more statuses are')} not listed here; --json lists them all.`]
        : []),
      // The stages are the book's, read from where they are defined, so this list cannot fall behind.
      `The stages are: ${STAGES.map(stageWritten).join(', ')}.`,
      'A status that is not a stage goes elsewhere: tracker.ignoreStatuses for one whose tickets should be left out altogether (a bin), tracker.blockedStatuses for one that means blocked. docs/jira.md, "Statuses that are not stages", describes both.',
    ].join('\n'),
  };
}

const RANK_FIX =
  'If the site does rank its backlog, set tracker.rankField to the id of that field (such as customfield_10019) and run the check again: docs/jira.md, "Rank", says how to find it.';

/**
 * Whether the tracker's order of priority was read, in one line. No rank is not a failure: nothing
 * is hidden by it, and a site that keeps no rank has nothing to fix. The Upstream board is then in
 * key order, and the line says why and what to set where there is something to set. This line is
 * all the check says of rank: the tracker's own `rank_unavailable` line never reaches it, because
 * the list of slices it reads is one that claims no order of priority.
 */
function rankLine(source: RankSource | null, slices: readonly { rank: string | null }[]): string {
  const ranked = slices.some((slice) => slice.rank !== null);
  if (source === null) {
    // A tracker that does not say where its rank comes from: its slices are the only evidence.
    return ranked
      ? 'Rank: read from the tracker.'
      : 'Rank: not available: the tracker gave none. The Upstream board is in key order.';
  }
  const why =
    source.from === null
      ? shown(source.why, MAX_CAUSE_CHARS)
      : slices.length > 0 && !ranked
        ? `none of the ${slices.length} slices read holds a rank in ${shown(source.from)}`
        : null;
  if (why === null) return `Rank: read from ${shown(source.from ?? '')}.`;
  // The tracker is reordering its own ranks, or they cannot be compared: nothing here is to be set.
  if (source.from === null && source.settable === false) {
    return `Rank: not available: ${why}. No setting changes this: run the check again later, and see docs/jira.md, "Rank".`;
  }
  return `Rank: not available: ${why}. The Upstream board is in key order until it is. ${RANK_FIX}`;
}

/**
 * How many defects the Team board would be given, and how many of them are urgent, asked as the
 * board asks: for the default team, which is given its own and those no team owns. A tracker set
 * not to read defects says so, and is asked nothing. A failure here is a problem of its own and
 * stops nothing else: the slices have been read.
 */
async function checkDefects(
  { config }: CheckParts,
  tracker: Tracker,
  deadline: number,
  seconds: number,
  lines: string[],
): Promise<{ problems: TrackerProblem[]; failures: CheckProblem[]; counts?: DefectCounts }> {
  const none = { problems: [], failures: [] };
  if (config.tracker.kind === 'jira' && !config.tracker.defects) {
    lines.push(
      'Defects are not read: set tracker.defects to show them in rows of their own on the Team board. docs/jira.md, "Defects", says how.',
    );
    return none;
  }
  if (!tracker.listDefects) {
    lines.push('Defects are not read: this tracker lists none.');
    return none;
  }
  const team = config.defaultTeam;
  try {
    const list = await before(deadline, tracker.listDefects(team === null ? {} : { owningTeam: team }));
    // Of every defect, listed or not: a tracker that cut its list says how many there were.
    const tally = list.tally ?? tallyDefects(list.defects);
    const ready = tally.byStage.find((at) => at.stage === 'proved')?.count ?? 0;
    const counts: DefectCounts = {
      onBoard: tally.byStage.reduce((sum, at) => sum + at.count, 0),
      // Over every defect read, as the sentence says: one past the board is urgent too.
      urgent: tally.byStage.reduce((sum, at) => sum + at.urgent, 0) + (tally.pastBoardUrgent ?? 0),
      listed: list.defects.filter((defect) => defectOnTeamBoard(defect.stage)).length,
      pastBoard: tally.pastBoard,
      onReleaseBoard: ready + tally.pastBoard,
      releaseListed: list.defects.filter((defect) => defectOnReleaseBoard(defect.stage)).length,
    };
    const read = counts.onBoard + counts.pastBoard;
    lines.push(
      `Read ${plural(read, 'defect')} that ${read === 1 ? 'is' : 'are'} not released` +
        `${team === null ? '' : `, for the default team "${team}" (its own and those with no team)`}` +
        `: ${counts.urgent === 0 ? 'none' : counts.urgent} urgent.` +
        // Each board has a list of its own, so "listed" is said of each, and only where it was cut.
        `${counts.listed < counts.onBoard ? ` ${counts.listed} of the ${counts.onBoard} on the Team board are listed.` : ''}` +
        `${counts.pastBoard > 0 ? ` ${counts.pastBoard} ${counts.pastBoard === 1 ? 'is' : 'are'} past proved, on the Release board.` : ''}` +
        `${counts.releaseListed < counts.onReleaseBoard ? ` ${counts.releaseListed} of the ${counts.onReleaseBoard} on the Release board are listed.` : ''}`,
    );
    return { problems: list.problems, failures: [], counts };
  } catch (error) {
    const doing = 'Listing the defects';
    const cause = causeOf(error);
    const failure =
      otherFailure(error, doing, seconds) ??
      (/tracker\.defects\.issueType/.test(cause)
        ? {
            message: `${doing} failed: ${cause}.`,
            fix: 'Set tracker.defects.issueType to the name of the issue type the site raises defects as (Jira\'s own is "Bug"), spelled as Jira spells it; or remove tracker.defects to leave defects unread.',
          }
        : trackerFailure(config, cause, doing));
    return { problems: [], failures: [failure] };
  }
}

/** The stages of a task and a defect that a slice never stands at: Ready, In review and Handover. */
const TASK_ONLY_STAGES: readonly Stage[] = ['ready', 'in-review', 'handover'];

/** The upstream board's own stages: a workflow may have none of them, and a label may say one. */
const OPTIONAL_STAGES = ['proposed', 'being-sliced', 'sliced', 'committed', 'closed'] as const;

async function checkTracker(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  if (config.tracker.kind === 'none') {
    return section(
      'tracker',
      ['No tracker is configured (tracker.kind is none), so every list of slices is empty.'],
      [],
      false,
    );
  }
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  if (config.tracker.kind === 'memory') lines.push('The tracker is the sample data held in memory.');
  else if (config.tracker.kind === 'azure-boards') {
    lines.push(
      `The tracker is Azure Boards, project ${config.tracker.project}, at ${config.tracker.baseUrl}. The token is read from ${config.tracker.tokenEnv}.`,
      `${Object.keys(config.tracker.statusMap).length} Azure Boards state${Object.keys(config.tracker.statusMap).length === 1 ? ' is' : 's are'} placed in a stage (tracker.statusMap); a state that is not listed is reported, never guessed.`,
    );
  } else if (config.tracker.kind === 'jira-server') {
    const mapped = Object.keys(config.tracker.statusMap).length;
    lines.push(
      `The tracker is Jira Server or Data Center, project ${config.tracker.projectKey}, at ${config.tracker.baseUrl}. The token is read from ${config.tracker.tokenEnv}.`,
      `${mapped} Jira status${mapped === 1 ? ' is' : 'es are'} placed in a stage (tracker.statusMap); a status that is not listed is reported, never guessed.`,
      config.tracker.epicLinkField
        ? `A slice's feature is read from its Epic Link field, ${config.tracker.epicLinkField}.`
        : "tracker.epicLinkField is not set, so no slice is shown under a feature. Name the site's Epic Link field to show them.",
    );
  } else {
    lines.push(`The tracker is Jira, project ${config.tracker.projectKey}.`, ...mappingLines(config.tracker));
    // From the config alone: a stage nothing is mapped to can never show anything, which is worth
    // knowing before wondering why a column is empty. Blocked tickets are shown at blockedStage.
    const { statusMap, blockedStatuses, blockedStage, stageLabels } = config.tracker;
    const reached = new Set<string>(Object.values(statusMap));
    // A status mapped to Ready, In review or Handover says Planning, In build or In testing for a
    // slice: those stages are reached too, so an older config is not asked for statuses it need not have.
    for (const mapped of Object.values(statusMap)) reached.add(sliceStage(mapped));
    if (blockedStatuses.length > 0) reached.add(sliceStage(blockedStage));
    // A stage a label can say is reached too: that is what tracker.stageLabels is for. But a label
    // only refines what a status says, so it reaches nothing unless a status can put a ticket where
    // the label applies: released, for closed; any stage before ready, for the other three.
    const before: readonly Stage[] = ['backlog', 'proposed', 'being-sliced', 'sliced', 'committed'];
    const labelApplies = (stage: Stage) =>
      stage === 'closed' ? reached.has('released') : before.some((early) => reached.has(early));
    const byLabel = OPTIONAL_STAGES.filter(
      (stage) => stageLabels?.[stage] !== undefined && labelApplies(stage),
    );
    const got = (stage: Stage) => reached.has(stage) || (byLabel as readonly Stage[]).includes(stage);
    const optional = OPTIONAL_STAGES.filter((stage) => !got(stage));
    // A workflow that says "proposed" has no need of a plain backlog as well.
    // Ready, In review and Handover are a task's and a defect's stages: a slice never stands at them.
    // Shaping, Specifying, Planning, Proved and Deployed each have a line of their own below, as Sliced has.
    const SLICE_FALLBACKS: readonly Stage[] = ['shaping', 'specifying', 'planning', 'proved', 'deployed'];
    const empty = STAGES.filter(
      (stage) =>
        !reached.has(stage) &&
        !(OPTIONAL_STAGES as readonly Stage[]).includes(stage) &&
        !TASK_ONLY_STAGES.includes(stage) &&
        !SLICE_FALLBACKS.includes(stage) &&
        !(stage === 'backlog' && got('proposed')),
    );
    lines.push(
      empty.length > 0
        ? `Stages with no Jira status mapped: ${empty.join(', ')}. Nothing can be shown at those stages. docs/jira-setup.md says what each stage expects.`
        : optional.length > 0
          ? 'Every stage the boards need has a Jira status mapped to it.'
          : byLabel.some((stage) => !reached.has(stage))
            ? 'Every stage has a Jira status or a label mapped to it.'
            : 'Every stage has a Jira status mapped to it.',
    );
    // The upstream board's own stages: a project may well have none of them, and loses only detail.
    if (optional.length > 0) {
      lines.push(
        `Optional stages with no status or label: ${optional.map(stageWritten).join(', ')}. Nothing is shown at those stages; the Upstream board's Proposed and Committed columns still hold backlog and ready slices: docs/jira-setup.md.`,
      );
    }
    // A Jira that cannot say specifying, planning or proved is not wrong either: the slice reads as the
    // stage before it that the site can say, and what depends on the stage said is said here.
    if (!reached.has('shaping')) {
      lines.push(
        'Shaping has no Jira status here, so a claimed slice reads as the stage before it that has a status or a label (or as Specifying, if that has one), and the Shaping column of the Team board stays empty: docs/jira-setup.md.',
      );
    }
    if (!reached.has('specifying')) {
      lines.push(
        'Specifying has no Jira status here, so a slice that is being specified reads as the stage before it that has a status or a label, and the Specifying column of the Team board stays empty: docs/jira-setup.md.',
      );
    }
    if (!reached.has('planning')) {
      lines.push(
        'Planning has no Jira status here (nor Ready, which reads as Planning), so a slice that is being planned reads as the stage before it that has a status, the Planning column of the Team board and its limit stay empty, and the cycle time starts when work in build starts instead: docs/jira-setup.md.',
      );
    }
    if (!reached.has('proved')) {
      lines.push(
        'Proved has no Jira status here (nor Ready for Release, which reads as Proved), so a slice that has passed its testing reads as In testing until it is deployed or released, and the throughput and the cycle time, which end at Proved, cannot be counted: docs/jira-setup.md.',
      );
    }
    // A Jira that cannot say deployed is not wrong: the slice reads as Proved, which the Upstream board draws in Claimed.
    if (!reached.has('deployed')) {
      lines.push(
        'Deployed has no Jira status here, so a slice whose every part is in production but not yet switched on reads as Proved, and the Upstream board draws it in Claimed, not in Deployed: docs/jira-setup.md.',
      );
    }
    // A Jira that cannot say sliced is not wrong: the slice reads as the stage before it.
    if (!got('sliced')) {
      lines.push(
        "Sliced has no status or label here, so a slice that is sliced reads as Selected, and the Upstream board's Sliced column stays empty (a feature that has been sliced has no card, and its slices would have been in it): docs/jira-setup.md.",
      );
    }
  }

  let firstSlice: string | undefined;
  let unmapped: UnmappedStatus[] = [];
  let defectCounts: DefectCounts | undefined;
  let tracker: Tracker;
  try {
    tracker = parts.tracker().tracker;
    const team = config.defaultTeam;
    // One listing, asked as the boards that show released work ask it, so that the query for
    // released slices is tried here and not first met on a page.
    const days = config.board.releasedWithinDays;
    const listed = await before(deadline, listSliceSummaries({ tracker }, team, { withinDays: days }));
    // Only a listing of every team says what share has none: one team's own all have it.
    if (team === null) slicesRead.set(parts, listed.slices);
    const inFlight = listed.slices.filter((s) => !isReleased(s.stage));
    const features = new Set(inFlight.flatMap((s) => (s.featureKey ? [s.featureKey] : []))).size;
    lines.push(
      `Read ${plural(inFlight.length, 'slice')} in flight, across ${plural(features, 'feature')}` +
        `${team === null ? '' : `, for the default team "${team}"`}.`,
    );
    // Said only of what was read: when they could not be, the problem below says so instead.
    if (!listed.problems.some((problem) => problem.code === 'released_unavailable')) {
      lines.push(
        `Read ${plural(listed.slices.length - inFlight.length, 'slice')} released in the last ${days === 1 ? 'day' : `${days} days`}.`,
      );
    }
    const defects = await checkDefects(parts, tracker, deadline, seconds, lines);
    problems.push(...defects.failures);
    defectCounts = defects.counts;
    const { statuses, rest } = unmappedStatuses([...listed.problems, ...defects.problems]);
    unmapped = statuses;
    // One status or thirty, the fix is one edit to one setting, so it is one problem.
    if (statuses.length > 0) problems.push(unmappedProblem(statuses));
    for (const problem of rest) {
      problems.push({ message: problem.message, fix: trackerProblemFix(problem) });
    }
    firstSlice = (inFlight[0] ?? listed.slices[0])?.key;
    // Asked after the list, so that an adapter which looks its rank field up has already done so.
    // A tracker that cannot say is not a failed check: the line is then made from the slices alone.
    const source = tracker.rankSource ? await before(deadline, tracker.rankSource()).catch(() => null) : null;
    lines.push(rankLine(source, listed.slices));
  } catch (error) {
    problems.push(
      otherFailure(error, 'Listing the slices', seconds) ??
        trackerFailure(config, causeOf(error), 'Listing the slices'),
    );
    return section('tracker', lines, problems);
  }

  if (tracker.scopeNotes) {
    try {
      const notes = await before(deadline, tracker.scopeNotes());
      for (const note of notes.slice(0, MAX_SCOPE_NOTES)) lines.push(oneLine(note, MAX_SCOPE_NOTE_CHARS));
    } catch (error) {
      const doing = 'Reading the sprints in scope';
      problems.push(otherFailure(error, doing, seconds) ?? trackerFailure(config, causeOf(error), doing));
    }
  }

  if (firstSlice === undefined) {
    lines.push('There was no slice to read a note from, so reading comments was not tried.');
  } else {
    try {
      await before(deadline, tracker.getNote(firstSlice, NOTE_MARKER));
      lines.push(`The account can read comments (tried on ${firstSlice}).`);
    } catch (error) {
      const doing = `Reading the comments of ${firstSlice}`;
      problems.push(otherFailure(error, doing, seconds) ?? trackerFailure(config, causeOf(error), doing));
    }
  }

  lines.push(...(await automationLines(tracker, deadline)));

  // What the account may do, feature by feature: reading can work where commenting will not.
  if (canProbe(tracker) && problems.length === 0) {
    try {
      const found = probeReport('Permissions', await before(deadline, tracker.probe()));
      lines.push(...found.lines);
      problems.push(...found.problems);
    } catch (error) {
      lines.push(probeUnavailable(error));
    }
  }

  // The issue types against the mapping: a type the project lacks, or a pairing Jira does not allow.
  if (config.tracker.kind === 'jira' && problems.length === 0) {
    const reader = tracker as { projectIssueTypes?: () => Promise<ProjectIssueType[] | null> };
    if (typeof reader.projectIssueTypes === 'function') {
      try {
        const types = await before(deadline, reader.projectIssueTypes());
        if (types === null) {
          lines.push(
            'Jira did not say which issue types the project has, so the mapping was not checked against them.',
          );
        } else {
          const found = mappingFindings(config.tracker, types);
          const links = tracker as { linkTypeNames?: () => Promise<string[] | null> };
          if (config.tracker.mapping === 'feature-link' && typeof links.linkTypeNames === 'function') {
            const names = await before(deadline, links.linkTypeNames());
            const missing = names === null ? null : taskLinkFinding(config.tracker, names);
            if (missing) found.push(missing);
          }
          const ties = tracker as {
            taskLinkProblems?: () => Promise<{ unlinked: string[]; several: string[] }>;
          };
          if (config.tracker.mapping === 'feature-link' && typeof ties.taskLinkProblems === 'function') {
            found.push(...taskTieFindings(config.tracker, await before(deadline, ties.taskLinkProblems())));
          }
          problems.push(...found);
          if (found.length === 0) {
            lines.push('The issue types the mapping reads exist in the project and fit it.');
          }
        }
      } catch (error) {
        lines.push(
          `The project's issue types could not be read, so the mapping was not checked against them (${causeOf(error)}).`,
        );
      }
    }
  }

  if (
    config.tracker.kind === 'azure-boards' ||
    config.tracker.kind === 'jira-server' ||
    config.tracker.kind === 'jira'
  ) {
    lines.push(
      ...(await noteSigningLines(config.tracker.noteSigning, tracker, firstSlice, (work) =>
        before(deadline, work),
      )),
    );
  }

  if (config.tracker.kind === 'azure-boards') {
    lines.push(
      config.tracker.writes.enabled
        ? 'Writes are switched on (tracker.writes.enabled). This check did not try to write, so it does not show whether writing works. The token needs "Work Items (Read & write)" for it.'
        : 'Writes are off (tracker.writes.enabled): Rangefinder only reads this tracker.',
    );
  }
  if (config.tracker.kind === 'jira-server') {
    lines.push(
      config.tracker.writes.enabled
        ? 'Writes are switched on (tracker.writes.enabled). This check did not try to write, so it does not show whether writing works. The account needs permission to comment on and to create sub-tasks in the project.'
        : 'Writes are off (tracker.writes.enabled): Rangefinder only reads this tracker.',
    );
  }
  if (config.tracker.kind === 'jira') {
    lines.push(
      config.tracker.writes.enabled
        ? 'Writes are switched on (tracker.writes.enabled). This check did not try to write, so it does not show whether writing works.'
        : 'Writes are off (tracker.writes.enabled): Rangefinder only reads this tracker.',
    );
    if (config.tracker.platformStories) {
      lines.push(...storiesAndWrites(config.tracker));
      lines.push(
        ...tasksByRepo(platformReposOf(config.tracker.platformStories.platforms), configuredRepos(config)),
      );
    }
  }
  const result = section('tracker', lines, problems);
  return {
    ...result,
    ...(unmapped.length > 0 ? { unmappedStatuses: unmapped } : {}),
    ...(defectCounts ? { defects: defectCounts } : {}),
  };
}

/**
 * Where signed notes stand, for the tracker section (docs/signed-notes.md). Only reads, and only
 * says: a failed or missing signature is advice and is never a problem of the setup. Nothing is said where
 * the file names no signing key.
 */
async function noteSigningLines(
  signing: { enabled: boolean; keyId: string; previous: ReadonlyArray<{ id: string }> } | undefined,
  tracker: Tracker,
  firstSlice: string | undefined,
  within: <T>(work: Promise<T>) => Promise<T>,
): Promise<string[]> {
  if (!signing) return [];
  if (!signing.enabled) {
    return [
      'Notes are not signed: tracker.noteSigning names the keys, and signing is off. An admin turns it on under Settings; notes written until then read as "written before signing was on".',
    ];
  }
  const held = [signing.keyId, ...signing.previous.map((one) => one.id)];
  const lines = [
    `Notes are signed with key ${signing.keyId}; keys held for checking: ${held.join(', ')}. A signature that fails is shown beside the note and never hides it.`,
  ];
  if (!tracker.verifyNotes) return lines;
  if (firstSlice === undefined) {
    lines.push('There was no slice to read signatures from, so none were checked.');
    return lines;
  }
  try {
    const report = await within(tracker.verifyNotes(firstSlice));
    if (report === null) return lines;
    const tally = (state: string) => report.notes.filter((note) => note.state === state).length;
    lines.push(
      `Signatures read on ${firstSlice}: ${plural(report.notes.length, 'note')} (${tally('signed')} written by Rangefinder, ${tally('edited')} edited since, ${tally('before-signing')} written before signing was on, ${tally('key-unheld')} signed with a key no longer held).`,
    );
  } catch {
    lines.push(
      `The signatures on ${firstSlice} could not be read just now; the notes themselves are unaffected.`,
    );
  }
  return lines;
}

/**
 * What can and cannot be kept on a slice shown from several stories, for a config that shows
 * stories that way. Fixed words: nothing is asked of the tracker to say them.
 */
function storiesAndWrites(tracker: {
  writes: { enabled: boolean };
  moves?: { perMinute: number } | undefined;
}): string[] {
  if (!tracker.writes.enabled) {
    return [
      'Stories shown as one slice (tracker.platformStories), with writes off: the notes of such a slice are read from its stories, counting those that record its title, and nothing can be recorded.',
    ];
  }
  return [
    'Stories shown as one slice (tracker.platformStories), with writes on: such a slice is its title (the title its stories share with the platform taken off, in small letters, runs of spaces made one). Every note written for it records that title, and a note counts for a slice if and only if the title it records is the slice\u2019s now. Which stories the slice has, and when a note was written, decide nothing.',
    '  A note is written on the story the slice is shown under, and each of its other stories is given one small pointer note naming the slice\u2019s title and stories, so that a story that later leaves scope is still found: notes are read from every current story and from the stories their notes and pointers name (at most five more). Lists (the gate log, evidence, flag steps, decisions) are everything those stories hold. A plan or a specification is one thing: the one written last is used and is replaced where it is.',
    '  A note on one of its stories made under another title is said on the slice\u2019s page, by story, is not counted and is not written over: the slice\u2019s own note goes beside it. When no story in scope carries that title any more (the title was edited on every story), the page offers to take the notes up: an act by a person that copies them for the slice and leaves the originals as they are; an approval is not carried. A story whose title names no platform is known by its own key, whatever its title.',
    `  Before each write the stories are read, to know which story that is: from the reading the boards hold when it is a few seconds old, and otherwise afresh (at most ${freshReadingsPerMinute(tracker.moves)} such readings a minute, for moves and notes together). When they cannot be read, the story\u2019s title is no longer what was read, or the slice is no longer shown under the key asked for, nothing is written.`,
    '  The tasks of an approved plan are created under the story of the platform that has each task\u2019s repo, once the person approving has seen where each goes and confirmed it. A task whose repo leads to no story of the slice, or to more than one, is created only under a story that person picks, or is left. From the command line no task is created for such a slice: approve it on the slice\u2019s page.',
    '  The key of such a slice can change (it is the lowest issue number among its stories in scope), and with it the ids of its examples unless it has a specification, which keeps the ids it was made with. What cannot be found: records on a story that left scope before any pointer was written (a slice last written to before this version). The page of a slice with no notes of its own says so. See docs/jira.md.',
  ];
}

/** The repos the config names: those source control may read, and those checked out for drafting. */
function configuredRepos(config: RangefinderConfig): string[] {
  return [
    ...new Set([
      ...(config.sourceControl.kind === 'github' ||
      config.sourceControl.kind === 'gitlab' ||
      config.sourceControl.kind === 'bitbucket' ||
      config.sourceControl.kind === 'azure-repos'
        ? config.sourceControl.repos
        : []),
      ...Object.keys(config.plan?.draft?.checkouts ?? {}),
    ]),
  ];
}

/**
 * Which repos are which platform's, and what in that would leave a task of an approved plan with
 * no story: a platform with no repos, a repo two platforms claim, a configured repo that is no
 * platform's. Warnings: each leaves the task for a person to place. Nothing is asked of anything.
 */
function tasksByRepo(repos: Record<string, string[]>, configured: readonly string[]): string[] {
  const found = platformRepoProblems(repos, configured);
  const said = Object.entries(repos)
    .map(
      ([platform, patterns]) => `${platform} has ${patterns.length > 0 ? patterns.join(', ') : 'no repos'}`,
    )
    .join('; ');
  return [
    `Tasks by repo (tracker.platformStories): ${said}. A task of an approved plan goes under the story of the platform that has its repo.`,
    ...found.noRepos.map(
      (platform) =>
        `Warning: the platform ${platform} has no repos (tracker.platformStories.platforms.${platform}.repos), so no task of an approved plan is placed under its story unless a person picks it.`,
    ),
    ...found.twice.map(
      ({ pattern, platforms: [one, other] }) =>
        `Warning: the repo ${pattern} is claimed by two platforms, ${one} and ${other} (tracker.platformStories): a task for it is placed without asking only when the slice has a story for just one of the two; with a story for each, the person approving chooses. Leave it with one platform.`,
    ),
    ...found.unmatched.map(
      (repo) =>
        `Warning: the configured repo ${oneLine(repo, 200)} is no platform\u2019s (tracker.platformStories): a task for it is placed under no story until a person picks one, or is left uncreated.`,
    ),
  ];
}

/** For a GitHub App: asks which installation covers a repo's owner, minting a token for it on the way. */
interface InstallationProbe {
  installationFor(repo: string): Promise<{ owner: string; installationId: string } | null>;
}

/** The GitHub adapter offers this; the port does not, because only a GitHub App has installations. */
function installationProbe(sourceControl: SourceControl): InstallationProbe | null {
  const probe = sourceControl as Partial<InstallationProbe>;
  return typeof probe.installationFor === 'function' ? (probe as InstallationProbe) : null;
}

/** The GitHub App in use, with the variable its key comes from, or null when a token (or no GitHub) is. */
function appOf(config: RangefinderConfig): { appId: string; keyEnv: string; keyIsFile: boolean } | null {
  const app = config.sourceControl.kind === 'github' ? config.sourceControl.app : undefined;
  if (!app) return null;
  return {
    appId: app.appId,
    keyEnv: app.privateKeyEnv ?? app.privateKeyFileEnv ?? '',
    keyIsFile: app.privateKeyEnv === undefined,
  };
}

const PEM_FILE =
  'the .pem file GitHub gave you when you generated a private key for the app (it begins -----BEGIN RSA PRIVATE KEY-----)';

/**
 * The app's key variable is set, and what it leads to is not the key: the wrong file, or no file.
 * Setting the variable is not the fix for that, so it gets words of its own. Null for anything else.
 */
function keyFault(error: unknown, app: ReturnType<typeof appOf>): CheckProblem | null {
  if (!(error instanceof ConfigError) || !app) return null;
  // The GitHub adapter's own words for a key that does not parse, and for a key file it could not use.
  if (!/ does not hold an RSA private key|^The file named by /.test(error.message)) return null;
  return {
    message: error.message,
    fix: `${app.keyIsFile ? `Point ${app.keyEnv} at` : `Put in ${app.keyEnv} the whole text of`} ${PEM_FILE}, then run the check again.`,
  };
}

/** What a source control outage looks like, as far as its cause says and no further. */
function sourceControlFailure(
  config: RangefinderConfig,
  cause: string,
  doing: string,
  /** Whether the request was one the app makes as itself (minting a token, saying who it is), not one about a repository. */
  appsOwn = false,
): CheckProblem {
  const kindNow = config.sourceControl.kind;
  const common = commonFailure(
    {
      system:
        kindNow === 'gitlab'
          ? 'GitLab'
          : kindNow === 'bitbucket'
            ? 'Bitbucket'
            : kindNow === 'azure-repos'
              ? 'Azure DevOps'
              : 'GitHub',
      urlSetting: kindNow === 'github' ? 'sourceControl.apiUrl' : 'sourceControl.baseUrl',
      credential:
        kindNow === 'gitlab' || kindNow === 'bitbucket' || kindNow === 'azure-repos'
          ? (config.sourceControl as { tokenEnv: string }).tokenEnv
          : (appOf(config)?.keyEnv ??
            (config.sourceControl as { tokenEnv?: string }).tokenEnv ??
            'the token'),
      timeoutSetting: 'sourceControl.timeoutMs',
    },
    cause,
    doing,
  );
  if (common) return common;
  if (config.sourceControl.kind === 'gitlab') return gitlabFailure(config.sourceControl, cause, doing);
  if (config.sourceControl.kind === 'bitbucket') return bitbucketFailure(config.sourceControl, cause, doing);
  if (config.sourceControl.kind === 'azure-repos')
    return azureReposFailure(config.sourceControl, cause, doing);
  const tokenEnv =
    config.sourceControl.kind === 'github' ? (config.sourceControl.tokenEnv ?? 'the token') : 'the token';
  const app = appOf(config);
  const said = cause ? ` (${cause})` : '';
  if (/limiting how often/.test(cause)) {
    return {
      message: `${doing}: rate limited${said}.`,
      fix: 'Wait until the time given and run the check again later; nothing is wrong with the setup itself.',
    };
  }
  if (/refused the app’s key/.test(cause)) {
    const key = app
      ? `the private key ${app.keyIsFile ? 'in the file named by' : 'in'} ${app.keyEnv}`
      : 'the key';
    return {
      message: `${doing}: GitHub refused the app’s key${said}.`,
      fix: `Check sourceControl.app.appId (the app’s number, or its client id) and ${key}: the key must be one generated on that app’s page and not deleted since. The client secret is not a key. A clock that is minutes wrong on this machine has the same effect.`,
    };
  }
  if (/the app is not installed where/.test(cause)) {
    return {
      message: `${doing}: the app is not installed there${said}.`,
      fix: 'Install the app on that account from the app’s page ("Install App"), or add the repository to the ones the installation may see; an owner of the organisation may need to approve it. Check the spelling in sourceControl.repos as well: GitHub says the same for a repository that does not exist.',
    };
  }
  if (/has no installation|no longer has installation/.test(cause)) {
    return {
      message: `${doing}: GitHub knows no installation of the app with that id${said}.`,
      fix: 'Correct sourceControl.app.installationId, or leave it out: Rangefinder then asks GitHub which installation covers each owner in sourceControl.repos.',
    };
  }
  if (/answered 401\b/.test(cause)) {
    if (app) {
      return {
        message: `${doing}: GitHub refused the app’s token, and a newly minted one as well${said}.`,
        fix: 'Check that the app has not been suspended or uninstalled, then run the check again.',
      };
    }
    return {
      message: `${doing}: GitHub refused the token${said}.`,
      fix: `Check the token in ${tokenEnv}: it may be mistyped, expired or revoked. GitHub did not accept this as a token. A GitHub App’s client secret is not a token: use \`sourceControl.app\`, or a personal access token.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    if (app && appsOwn) {
      // No token is held yet, so this is not about what the app may do in a repository.
      return {
        message: `${doing}: GitHub would not let the app do this${said}.`,
        fix: 'The installation may be suspended, or the app may have been given new permissions that have not yet been accepted where it is installed: an owner of the organisation can check both in its settings, under "GitHub Apps". Then run the check again.',
      };
    }
    if (app) {
      return {
        message: `${doing}: the app does not have permission for this${said}.`,
        fix: 'In the app’s permissions give read access to "Contents" and "Metadata", and read and write access to "Pull requests"; then accept the changed permissions where the app is installed.',
      };
    }
    return {
      message: `${doing}: the token does not have permission for this${said}.`,
      fix: `Give the token in ${tokenEnv} read access to "Pull requests" and "Contents" for this repository; where the organisation uses single sign-on, authorise the token for it.`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: the request timed out${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise sourceControl.timeoutMs.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: GitHub pointed somewhere else, which usually means the repository was renamed or moved${said}.`,
      fix: 'List the repository under its new name in sourceControl.repos.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check sourceControl.apiUrl and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: app
      ? 'See docs/github.md, "Using a GitHub App", for what the app needs.'
      : 'See docs/github.md for what the token needs.',
  };
}

/** What a GitLab outage looks like, as far as its cause says and no further. */
function gitlabFailure(
  source: Extract<RangefinderConfig['sourceControl'], { kind: 'gitlab' }>,
  cause: string,
  doing: string,
): CheckProblem {
  const said = cause ? ` (${cause})` : '';
  if (/limiting how often/.test(cause)) {
    return {
      message: `${doing}: rate limited${said}.`,
      fix: 'Wait until the time given and run the check again later; nothing is wrong with the setup itself.',
    };
  }
  if (/answered 401\b/.test(cause)) {
    return {
      message: `${doing}: GitLab refused the token${said}.`,
      fix: `Check the token in ${source.tokenEnv}: it may be mistyped, expired or revoked.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing}: the token does not have permission for this${said}.`,
      fix: `Give the token in ${source.tokenEnv} the read_api scope, and a role on the project that can read merge requests and the repository (Reporter or above).`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: the request timed out${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise sourceControl.timeoutMs.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: GitLab pointed somewhere else, which usually means the project was renamed or moved${said}.`,
      fix: 'List the project under its new path in sourceControl.repos, and check that sourceControl.baseUrl is the address GitLab itself uses (with no redirect to another one).',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check sourceControl.baseUrl (it ends in /api/v4) and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/gitlab.md for what the token needs.',
  };
}

/** What a Bitbucket outage looks like, as far as its cause says and no further. */
function bitbucketFailure(
  source: Extract<RangefinderConfig['sourceControl'], { kind: 'bitbucket' }>,
  cause: string,
  doing: string,
): CheckProblem {
  const said = cause ? ` (${cause})` : '';
  if (/limiting how often/.test(cause)) {
    return {
      message: `${doing}: rate limited${said}.`,
      fix: 'Wait until the time given and run the check again later; nothing is wrong with the setup itself.',
    };
  }
  if (/answered 401\b/.test(cause)) {
    return {
      message: `${doing}: Bitbucket refused the credential${said}.`,
      fix:
        source.usernameEnv === null
          ? `Check the access token in ${source.tokenEnv}: it may be mistyped, expired or revoked. If it is an app password, name the variable that holds its username in sourceControl.usernameEnv.`
          : `Check the app password in ${source.tokenEnv} and the username in ${source.usernameEnv}: either may be mistyped, or the app password revoked. The username is the account's own, not its email address.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing}: the credential does not have permission for this${said}.`,
      fix: `Give the credential in ${source.tokenEnv} read access to repositories and pull requests (and write access to pull requests where Rangefinder is to leave comments).`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: the request timed out${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise sourceControl.timeoutMs.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: Bitbucket pointed somewhere else, which usually means the repository was renamed or moved${said}.`,
      fix: 'List the repository under its new name in sourceControl.repos, and check that sourceControl.baseUrl is the address Bitbucket itself uses (with no redirect to another one).',
    };
  }
  if (/set sourceControl\.login/.test(cause)) {
    return {
      message: `${doing}: Bitbucket would not say which account the credential belongs to${said}.`,
      fix: 'Set sourceControl.login to the nickname the credential writes as (as comments show it). Repository and workspace access tokens are often not allowed to say who they are.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check sourceControl.baseUrl (it ends in /2.0) and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/bitbucket.md for what the credential needs.',
  };
}

/** What an Azure DevOps outage looks like, as far as its cause says and no further. */
function azureReposFailure(
  source: Extract<RangefinderConfig['sourceControl'], { kind: 'azure-repos' }>,
  cause: string,
  doing: string,
): CheckProblem {
  const said = cause ? ` (${cause})` : '';
  if (/answered 401\b/.test(cause)) {
    return {
      message: `${doing}: Azure DevOps did not accept the token${said}.`,
      fix: `Check the personal access token in ${source.tokenEnv}: it may be mistyped, expired or revoked, or made for another organisation. Azure DevOps often answers a token it does not accept with its sign-in page rather than a refusal.`,
    };
  }
  if (/answered 403\b/.test(cause)) {
    return {
      message: `${doing}: the token does not have permission for this${said}.`,
      fix: `Give the token in ${source.tokenEnv} the "Code (Read)" scope (and "Code (Read & write)" where Rangefinder is to leave comments), and check that the account behind it can see the project.`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: the request timed out${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise sourceControl.timeoutMs.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: Azure DevOps pointed somewhere else${said}.`,
      fix: 'This usually means the organisation in sourceControl.baseUrl is not the one the token is for (Azure DevOps sends a stranger to its sign-in page), or the address has moved. Check sourceControl.baseUrl (https://dev.azure.com/your-organisation).',
    };
  }
  if (/set sourceControl\.login/.test(cause)) {
    return {
      message: `${doing}: Azure DevOps would not say which account the token belongs to${said}.`,
      fix: 'Set sourceControl.login to the display name the token writes as (as comments show it).',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check sourceControl.baseUrl (the organisation address) and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/azure-repos.md for what the token needs.',
  };
}

async function checkSourceControl(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const kind = config.sourceControl.kind;
  if (kind === 'none') {
    return section(
      'source-control',
      [
        'No source control is configured (sourceControl.kind is none): pull requests are not shown or reviewed.',
      ],
      [],
      false,
    );
  }
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  lines.push(
    kind === 'memory'
      ? 'Source control is the sample data held in memory; there is no outside system to reach.'
      : config.sourceControl.kind === 'gitlab'
        ? `Source control is GitLab at ${config.sourceControl.baseUrl}.`
        : config.sourceControl.kind === 'bitbucket'
          ? `Source control is Bitbucket Cloud at ${config.sourceControl.baseUrl}.`
          : config.sourceControl.kind === 'azure-repos'
            ? `Source control is Azure Repos at ${config.sourceControl.baseUrl}.`
            : `Source control is GitHub at ${config.sourceControl.apiUrl}.`,
  );
  const app = appOf(config);
  if (app) {
    lines.push(
      `It authenticates as a GitHub App (app id ${app.appId}), with the private key read from the ` +
        `${app.keyIsFile ? 'file named by the ' : ''}environment variable ${app.keyEnv}.`,
    );
  } else if (config.sourceControl.kind === 'github') {
    lines.push(
      `It authenticates with a token, read from the environment variable ${config.sourceControl.tokenEnv ?? ''}.`,
    );
  } else if (config.sourceControl.kind === 'gitlab') {
    lines.push(
      `It authenticates with a token, read from the environment variable ${config.sourceControl.tokenEnv}.`,
    );
  } else if (config.sourceControl.kind === 'bitbucket') {
    lines.push(
      config.sourceControl.usernameEnv === null
        ? `It authenticates with an access token, read from the environment variable ${config.sourceControl.tokenEnv}.`
        : `It authenticates with an app password, read from the environment variable ${config.sourceControl.tokenEnv}, and the username in ${config.sourceControl.usernameEnv}.`,
    );
  } else if (config.sourceControl.kind === 'azure-repos') {
    lines.push(
      `It authenticates with a personal access token, read from the environment variable ${config.sourceControl.tokenEnv}.`,
    );
  }

  let sourceControl: SourceControl | null;
  try {
    sourceControl = parts.sourceControl();
  } catch (error) {
    problems.push(
      keyFault(error, app) ??
        otherFailure(error, 'Setting up source control', seconds) ??
        sourceControlFailure(config, causeOf(error), 'Setting up source control'),
    );
    return section('source-control', lines, problems);
  }
  if (!sourceControl) return section('source-control', lines, problems);

  const all =
    config.sourceControl.kind === 'github' ||
    config.sourceControl.kind === 'gitlab' ||
    config.sourceControl.kind === 'bitbucket' ||
    config.sourceControl.kind === 'azure-repos'
      ? config.sourceControl.repos
      : [];
  const host =
    kind === 'gitlab'
      ? 'GitLab'
      : kind === 'bitbucket'
        ? 'Bitbucket'
        : kind === 'azure-repos'
          ? 'Azure DevOps'
          : 'GitHub';
  const repos = all.slice(0, MAX_REPOS_CHECKED);
  const reader = sourceControl;
  // For an app, one question per owner: an installation covers an owner, however many of its repos are listed.
  const probe = app ? installationProbe(reader) : null;
  const firstOfOwner = new Map<string, string>();
  for (const repo of probe ? repos : []) {
    const owner = (repo.split('/')[0] ?? '').toLowerCase();
    if (!firstOfOwner.has(owner)) firstOfOwner.set(owner, repo);
  }
  const minting = Promise.all(
    [...firstOfOwner].map(([owner, repo]) =>
      before(deadline, (probe as InstallationProbe).installationFor(repo)).then(
        (found) => ({ owner, found }),
        (error: unknown) => ({ owner, error }),
      ),
    ),
  );
  // All at once, each on its own: a repo that fails or never answers costs the others nothing.
  const [who, ...checked] = await Promise.all([
    before(deadline, reader.whoAmI()).then(
      (login) => ({ login }),
      (error: unknown) => ({ error }),
    ),
    ...repos.map((repo) =>
      before(deadline, reader.checkRepo(repo)).then(
        (found) => ({ repo, found }),
        (error: unknown) => ({ repo, error }),
      ),
    ),
  ]);

  // With an app, one refusal (a wrong key, an owner it is not installed for) meets every question that
  // needs a token. It is said for the first question that met it and not again for each repository.
  // It is said once, and everything else that met the same answer is named with it: left out, those
  // would read as fine.
  const told = new Map<string, { problem: CheckProblem; also: string[] }>();
  // `appsOwn`: the answer was to the app itself (minting, saying who it is), or is that answer met
  // again by a repository of an owner no token could be minted for. The same words from GitHub about
  // a repository, with a token in hand, are a different answer and are told apart from it.
  const fail = (error: unknown, doing: string, appsOwn = false): void => {
    const other = otherFailure(error, doing, seconds);
    const cause = causeOf(error);
    if (!other && app && cause) {
      const id = `${appsOwn ? 'app' : 'repo'}\u0001${cause}`;
      const before = told.get(id);
      if (before) {
        before.also.push(doing);
        return;
      }
      const problem = sourceControlFailure(config, cause, doing, appsOwn);
      told.set(id, { problem, also: [] });
      problems.push(problem);
      return;
    }
    problems.push(other ?? sourceControlFailure(config, cause, doing, appsOwn));
  };
  const nameTheRest = (): void => {
    for (const { problem, also } of told.values()) {
      if (also.length === 0) continue;
      const more = also.length - MAX_ALSO_NAMED;
      problem.message += ` The same answer met: ${also.slice(0, MAX_ALSO_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
    }
  };

  const noToken = new Set<string>();
  for (const one of await minting) {
    if ('error' in one) {
      noToken.add(one.owner);
      fail(one.error, `Minting a token for ${one.owner}`, true);
    }
    if ('found' in one && one.found) {
      lines.push(
        `A token could be minted for installation ${one.found.installationId} (${one.found.owner}).`,
      );
    }
  }

  if (who && 'login' in who && who.login) {
    lines.push(`${kind === 'memory' ? 'It' : app ? 'The app' : 'The token'} acts as ${who.login}.`);
  } else if (who && 'login' in who) {
    problems.push({
      message: `${host} will not say which account this token belongs to, so Rangefinder cannot tell its own comments from other people’s.`,
      fix: `Set sourceControl.login to the ${kind === 'gitlab' ? 'username' : kind === 'bitbucket' ? 'nickname' : kind === 'azure-repos' ? 'display name' : 'login'} the token acts as${kind === 'gitlab' || kind === 'bitbucket' || kind === 'azure-repos' ? '' : ', such as my-app[bot]'}. Until then reviews cannot be published.`,
    });
  } else if (who) {
    fail(
      who.error,
      app ? 'Asking GitHub which account the app acts as' : 'Asking which account the token acts as',
      app !== null,
    );
  }

  for (const one of checked) {
    if ('error' in one) {
      fail(one.error, one.repo, noToken.has((one.repo.split('/')[0] ?? '').toLowerCase()));
    } else if (!one.found) {
      problems.push({
        message: `${one.repo}: not found. ${host} says the same for a ${kind === 'gitlab' ? 'project' : 'repository'} that does not exist and for one this ${app ? 'app' : 'token'} cannot see.`,
        fix: `Check the spelling in sourceControl.repos (a renamed ${kind === 'gitlab' ? 'project' : 'repository'} must be listed by its new ${kind === 'gitlab' ? 'path' : 'name'}), and that ${app ? 'the app’s installation includes' : 'the token has been given access to'} this ${kind === 'gitlab' ? 'project' : 'repository'}.`,
      });
    } else {
      const count = one.found.more
        ? `${one.found.openPullRequests} or more open pull requests`
        : plural(one.found.openPullRequests, 'open pull request');
      lines.push(`${one.found.repo}: readable, ${count}.`);
    }
  }
  // What the credential may do, feature by feature: reading can work where commenting will not.
  // Only where everything above worked: a refused credential would only be told again.
  if (canProbe(reader) && problems.length === 0) {
    try {
      const found = probeReport('Permissions', await before(deadline, reader.probe()));
      lines.push(...found.lines);
      problems.push(...found.problems);
    } catch (error) {
      lines.push(probeUnavailable(error));
    }
  }
  if (all.length > repos.length) {
    lines.push(
      `${plural(all.length - repos.length, 'more repository', 'more repositories')} in sourceControl.repos ` +
        `not checked: only the first ${MAX_REPOS_CHECKED} are tried.`,
    );
  }
  if (kind === 'github' || kind === 'gitlab' || kind === 'bitbucket' || kind === 'azure-repos')
    lines.push('This check only read: it left no comment anywhere.');
  nameTheRest();
  return section('source-control', lines, problems);
}

/** What a Confluence outage looks like, as far as its cause says and no further. */
function documentsFailure(
  documents: NonNullable<RangefinderConfig['documents']>,
  cause: string,
  doing: string,
): CheckProblem {
  const common = commonFailure(
    {
      system: 'Confluence',
      urlSetting: 'documents.baseUrl',
      credential: documents.tokenEnv,
      timeoutSetting: 'documents.timeoutSeconds',
    },
    cause,
    doing,
  );
  if (common) return common;
  const said = cause ? ` (${cause})` : '';
  if (/answered 404\b/.test(cause)) {
    return {
      message: `${doing}: Confluence has nothing at that address${said}.`,
      fix: 'Check documents.baseUrl: it must be the site address only, such as https://your-site.atlassian.net, with no /wiki.',
    };
  }
  if (/refused the credentials|status 40[13]\b/.test(cause)) {
    return {
      message: `${doing}: Confluence refused the credentials, or they may not read this${said}.`,
      fix: `Check the email in ${documents.emailEnv} and the API token in ${documents.tokenEnv}: the token must belong to that email, and not be expired or revoked. The account must be allowed to view the spaces in documents.allowedSpaces.`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: Confluence took too long to answer${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise documents.timeoutSeconds.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: the address answered with a redirect, which is never followed${said}.`,
      fix: 'Set documents.baseUrl to the address Confluence itself uses, with no path and no redirect to another one. Open it in a browser: where it ends up is what to put there.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check documents.baseUrl (the site address only, such as https://your-site.atlassian.net) and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/specify.md for what the Confluence account needs.',
  };
}

/** The Confluence site, tried with one read-only question: which of the allowed spaces the account can see. Never writes. */
async function checkDocuments(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const documents = config.documents;
  if (!documents) {
    return section(
      'documents',
      ['No documents are configured (documents), so links to pages are not read.'],
      [],
      false,
    );
  }
  const lines = [
    `Pages are read from Confluence at ${documents.baseUrl}, with the account named by ${documents.emailEnv} and ${documents.tokenEnv}.`,
  ];
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  let adapter: Documents | null;
  try {
    adapter = parts.documents?.() ?? null;
  } catch (error) {
    problems.push(
      otherFailure(error, 'Setting up documents', seconds) ??
        documentsFailure(documents, causeOf(error), 'Setting up documents'),
    );
    return section('documents', lines, problems);
  }
  if (!adapter) return section('documents', lines, problems);
  if (!canProbe(adapter)) {
    lines.push('This reading has no read-only probe, so nothing was contacted.');
    return section('documents', lines, problems);
  }
  try {
    const found = probeReport('Spaces', await before(deadline, adapter.probe()));
    lines.push(...found.lines);
    problems.push(...found.problems);
  } catch (error) {
    const doing = 'Asking which spaces the account can see';
    problems.push(otherFailure(error, doing, seconds) ?? documentsFailure(documents, causeOf(error), doing));
  }
  lines.push('This check only read: it changed nothing in Confluence.');
  return section('documents', lines, problems);
}

/** What a LaunchDarkly outage looks like, as far as its cause says and no further. */
function flagServiceFailure(
  flagService: NonNullable<RangefinderConfig['flagService']>,
  cause: string,
  doing: string,
): CheckProblem {
  const common = commonFailure(
    {
      system: 'LaunchDarkly',
      urlSetting: 'flagService.baseUrl',
      credential: flagService.tokenEnv,
      timeoutSetting: 'flagService.timeoutMs',
    },
    cause,
    doing,
  );
  if (common) return common;
  const said = cause ? ` (${cause})` : '';
  if (/refused the token/.test(cause)) {
    return {
      message: `${doing}: LaunchDarkly did not accept the token, or it may not read this${said}.`,
      fix: `Check the access token in ${flagService.tokenEnv}: it may be mistyped, expired or revoked, or made for another account. A reader role is enough; Rangefinder never switches a flag.`,
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: the request timed out${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise flagService.timeoutMs.',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: the address answered with a redirect, which is never followed${said}.`,
      fix: 'Set flagService.baseUrl to the address LaunchDarkly itself uses for your account (https://app.launchdarkly.com, or the one for your region), with no path.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check flagService.baseUrl and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/launchdarkly.md for what the token needs.',
  };
}

/** What an outage of the alerts and measures source looks like, as far as its cause says and no further. */
function observabilityFailure(
  observability: NonNullable<RangefinderConfig['observability']>,
  cause: string,
  doing: string,
): CheckProblem {
  const system = observability.kind === 'grafana' ? 'Grafana' : 'Prometheus';
  const credential = observability.tokenEnv ?? 'a token variable';
  const common = commonFailure(
    {
      system,
      urlSetting: 'observability.baseUrl',
      credential,
      timeoutSetting: 'observability.timeoutMs',
    },
    cause,
    doing,
  );
  if (common) return common;
  const said = cause ? ` (${cause})` : '';
  if (/answered 40[13]\b/.test(cause)) {
    return {
      message: `${doing}: ${system} refused the credentials, or they may not read this${said}.`,
      fix:
        observability.tokenEnv === undefined
          ? `${system} wants a token and none is named: set observability.tokenEnv to the name of a secret that holds one.`
          : `Check the token in ${observability.tokenEnv}: it must be current and allowed to read ${observability.kind === 'grafana' ? 'alert rules and dashboards (a service account with the Viewer role)' : 'the query and alerts API'}.`,
    };
  }
  if (/answered 404\b/.test(cause)) {
    return {
      message: `${doing}: ${system} has nothing at that address${said}.`,
      fix: 'Check observability.baseUrl: it is the server and its path if it has one (for example a prefix a reverse proxy adds), with no /api on the end.',
    };
  }
  if (/timed out|took too long/.test(cause)) {
    return {
      message: `${doing}: ${system} took too long to answer${said}.`,
      fix: 'Try again; if it keeps happening, check the network or raise observability.timeoutMs (at most 30000).',
    };
  }
  if (/redirect/.test(cause)) {
    return {
      message: `${doing}: the address answered with a redirect, which is never followed${said}.`,
      fix: 'Set observability.baseUrl to the address the service itself uses. Open it in a browser: where it ends up is what to put there.',
    };
  }
  if (/could not be reached/.test(cause)) {
    return {
      message: `${doing}: nothing could be reached at the address given${said}.`,
      fix: 'Check observability.baseUrl and that this machine can reach it.',
    };
  }
  return {
    message: cause ? `${doing}: ${cause}.` : `${doing}: failed, and the adapter did not say why.`,
    fix: 'See docs/observability.md for what the account needs.',
  };
}

/**
 * The flag service, tried with read-only questions only: whether the token can read the project,
 * whether the environment is there, and whether it can read the change history. It never asks for
 * a flag to be switched, and has no way to.
 */
async function checkFlagService(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const flagService = config.flagService;
  if (!flagService) {
    return section(
      'flag-service',
      ['No flag service is configured (flagService): only the steps people record are shown.'],
      [],
      false,
    );
  }
  const lines = [
    `Flags are read from LaunchDarkly at ${flagService.baseUrl}, project ${flagService.projectKey}, environment ${flagService.environment}.`,
    `It authenticates with an access token, read from the environment variable ${flagService.tokenEnv}.`,
    'What it says is shown beside what people recorded on a slice, marked as read from LaunchDarkly. It never replaces a record, and no flag is ever switched from here.',
  ];
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  let adapter: FlagService | null;
  try {
    adapter = parts.flagService?.() ?? null;
  } catch (error) {
    problems.push(
      otherFailure(error, 'Setting up the flag service', seconds) ??
        flagServiceFailure(flagService, causeOf(error), 'Setting up the flag service'),
    );
    return section('flag-service', lines, problems);
  }
  if (!adapter) return section('flag-service', lines, problems);
  if (!canProbe(adapter)) {
    lines.push('This reading has no read-only probe, so nothing was contacted.');
    return section('flag-service', lines, problems);
  }
  try {
    const found = probeReport('LaunchDarkly', await before(deadline, adapter.probe()));
    lines.push(...found.lines);
    problems.push(...found.problems);
  } catch (error) {
    const doing = 'Asking what the token can read';
    problems.push(
      otherFailure(error, doing, seconds) ?? flagServiceFailure(flagService, causeOf(error), doing),
    );
  }
  lines.push('This check only read: it changed nothing in LaunchDarkly.');
  return section('flag-service', lines, problems);
}

/**
 * The alerts and measures source, tried with its own read-only requests: the alerts that are
 * firing, each configured measure once (over the last half hour) and the dashboards it would
 * link. Never writes, and never interprets what it reads.
 */
async function checkObservability(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const observability = config.observability;
  if (!observability) {
    return section(
      'observability',
      ['No source of alerts and measures is configured (observability), so a first diagnosis shows none.'],
      [],
      false,
    );
  }
  const name = observability.kind === 'grafana' ? 'Grafana' : 'Prometheus';
  const queries = observability.kind === 'prometheus' ? observability.queries : [];
  const lines = [
    `Alerts${observability.kind === 'prometheus' ? ' and measures' : ' and dashboard links'} are read from ${name} at ${observability.baseUrl}${observability.tokenEnv ? `, with the token named by ${observability.tokenEnv}` : ', with no token'}.`,
  ];
  if (observability.kind === 'prometheus') {
    lines.push(
      queries.length === 0
        ? 'No measures are configured (observability.queries, also on the Settings page), so only alerts are read.'
        : `${plural(queries.length, 'measure')} configured: ${queries.map((one) => one.name).join(', ')}. Each is the admin's own query, asked as written.`,
    );
  }
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  let adapter: Observability | null;
  try {
    adapter = parts.observability?.() ?? null;
  } catch (error) {
    problems.push(
      otherFailure(error, 'Setting up alerts and measures', seconds) ??
        observabilityFailure(observability, causeOf(error), 'Setting up alerts and measures'),
    );
    return section('observability', lines, problems);
  }
  if (!adapter) return section('observability', lines, problems);
  try {
    const read = await before(deadline, adapter.alerts());
    const firing = read.alerts.filter((one) => one.state === 'firing').length + read.notShown;
    lines.push(
      `Alerts: read. ${plural(read.alerts.length + read.notShown, 'alert')} firing or pending${read.alerts.length + read.notShown > firing ? ` (${firing} firing)` : ''}${read.rules === null ? '' : `, of ${plural(read.rules, 'alert rule')}`}.`,
    );
  } catch (error) {
    const doing = 'Reading the alerts';
    problems.push(
      otherFailure(error, doing, seconds) ?? observabilityFailure(observability, causeOf(error), doing),
    );
    return section('observability', lines, problems);
  }
  if (adapter.reads.measures && queries.length > 0) {
    try {
      const now = new Date();
      const read = await before(deadline, adapter.measures(now, now));
      for (const one of read.measures) {
        lines.push(
          `Measure ${one.name}: read, ${plural(one.series.length, 'series', 'series')}${one.seriesNotShown > 0 ? ` (${one.seriesNotShown} more not listed)` : ''}.`,
        );
      }
      for (const note of read.notes) {
        problems.push({
          message: `Reading the measures: ${note}`,
          fix: 'Check the query in observability.queries (the Settings page): try it in Prometheus itself first. A query that is slow may need a shorter range.',
        });
      }
    } catch (error) {
      const doing = 'Reading the measures';
      problems.push(
        otherFailure(error, doing, seconds) ?? observabilityFailure(observability, causeOf(error), doing),
      );
    }
  }
  if (adapter.reads.dashboards) {
    try {
      const read = await before(deadline, adapter.dashboards());
      lines.push(
        `Dashboards: ${plural(read.links.length, 'link')} would be offered${read.notShown > 0 ? ' (there are more)' : ''}.`,
      );
    } catch (error) {
      const doing = 'Listing the dashboards';
      problems.push(
        otherFailure(error, doing, seconds) ?? observabilityFailure(observability, causeOf(error), doing),
      );
    }
  }
  lines.push(`This check only read: it changed nothing in ${name}.`);
  return section('observability', lines, problems);
}

async function checkDeployments(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const deployments = config.deployments;
  if (!deployments) {
    return section(
      'deployments',
      ['No service is set to read deployments from (deployments), so none are read from one.'],
      [],
      false,
    );
  }
  const where = deployments.kind === 'gitlab' ? 'GitLab' : 'GitHub';
  const lines = [
    `Deployments are read from ${where} deployments, for ${plural(deployments.repos.length, deployments.kind === 'gitlab' ? 'project' : 'repository', deployments.kind === 'gitlab' ? 'projects' : 'repositories')}, with the token named by ${deployments.tokenEnv}. Environments counted as production: ${deployments.productionEnvironments.join(', ')}.`,
  ];
  const problems: CheckProblem[] = [];
  const seconds = Math.ceil(timeoutMs / 1000);
  const deadline = Date.now() + timeoutMs;
  let adapter: Deployments | null;
  try {
    adapter = parts.deployments?.() ?? null;
  } catch (error) {
    problems.push(
      otherFailure(error, 'Setting up deployments', seconds) ?? {
        message: `Deployments could not be set up: ${causeOf(error) || 'see the settings'}.`,
        fix: 'Check the deployments settings and run the check again.',
      },
    );
    return section('deployments', lines, problems);
  }
  if (!adapter?.inspect) return section('deployments', lines, problems);
  try {
    const found = await before(deadline, adapter.inspect());
    for (const repo of found.repos) {
      if (repo.reading === 'allowed') {
        lines.push(
          `${repo.repo}: the token can read its deployments${repo.hasDeployments === false ? ' (it has none yet)' : ''}. ${
            repo.environments === null
              ? 'Its environments could not be listed with this token, so only the environments seen in deployments are known.'
              : repo.environments.length === 0
                ? 'It has no environments.'
                : `Environments: ${repo.environments.slice(0, 20).join(', ')}.`
          }`,
        );
      } else {
        const why =
          repo.reading === 'missing'
            ? `${where} says there is no such ${deployments.kind === 'gitlab' ? 'project' : 'repository'} for this token.`
            : 'the token may not read its deployments.';
        problems.push({
          message: `${repo.repo}: ${why}`,
          fix:
            deployments.kind === 'gitlab'
              ? `Check the name, and that the token (${deployments.tokenEnv}) has the read_api scope and an account that can read the project's environments.`
              : `Check the name, and that the token (${deployments.tokenEnv}) can read deployments on it: "Deployments: read" for a fine-grained token, or the repo scope for a classic one.`,
        });
      }
    }
    if (found.productionNotSeen.length > 0) {
      lines.push(
        `No listed ${deployments.kind === 'gitlab' ? 'project' : 'repository'} has an environment named ${found.productionNotSeen.join(', ')}, which the settings count as production: if it is spelled differently, set deployments.productionEnvironments.`,
      );
    }
    if (found.repos.length < deployments.repos.length) {
      lines.push(`Only the first ${found.repos.length} of ${deployments.repos.length} were asked.`);
    }
  } catch (error) {
    const doing = 'Asking which deployments the token can read';
    problems.push(
      otherFailure(error, doing, seconds) ?? {
        message: `${doing}: ${causeOf(error) || `${where} did not answer`}.`,
        fix: 'Check the address and the token in the deployments settings, and that this machine can reach it.',
      },
    );
  }
  lines.push(`This check only read: it created no deployment and no status in ${where}.`);
  return section('deployments', lines, problems);
}

type AgentConfig = RangefinderConfig['agent'];

/** What is configured, in words. Only what the config itself says: no argument and no secret. */
function describeAgent(agent: Exclude<AgentConfig, { kind: 'none' }>): string[] {
  const limit = `a time limit of ${Math.round(agent.timeoutMs / 1000)} seconds for one answer`;
  if (agent.kind === 'api') {
    return [
      `A model API is configured (${agent.provider}): the model ${agent.model} at ${apiBaseUrl(agent)}, with ${limit}.`,
      `Its key is read from the environment variable ${agent.apiKeyEnv}.`,
      'An API has no tools and reads nothing but the prompt.',
    ];
  }
  // Only the program: the arguments are the deployment's own and could hold anything.
  const program = resolveCommand(agent)[0] ?? '';
  const how =
    agent.preset === undefined
      ? 'A command agent is configured'
      : `A command agent is configured by the ${agent.preset} preset${agent.model === undefined ? '' : ` (model ${agent.model})`}`;
  const lines = [`${how}: it runs the program "${program}", with ${limit}.`];
  if (agent.env.length > 0) lines.push(`It may see these environment variables: ${agent.env.join(', ')}.`);
  return lines;
}

/** What a harness prints when it is not signed in, as Claude Code words it. Matched only to add how to sign in. */
const NOT_SIGNED_IN = [/authentication error/i, /not logged in/i];

/** A little over the agent's own limit, which covers the whole of one answer, a retry included. */
export function agentAllowanceMs(agent: Exclude<AgentConfig, { kind: 'none' }>): number {
  return agent.timeoutMs + 5_000;
}

/**
 * What to do about a tried agent that did not answer. Chosen by the failure's code alone: the words
 * beside it may be a harness's or an API's own, and text from outside must not steer the advice.
 */
function agentFix(agent: Exclude<AgentConfig, { kind: 'none' }>, failure: AgentFailure | null): string {
  const byHand =
    'Run the same command by hand to see what it prints; docs/agents.md shows the command each preset stands for.';
  const general =
    agent.kind === 'api'
      ? 'docs/agents.md describes the request that is sent and what each answer means.'
      : byHand;
  const model =
    agent.kind === 'api'
      ? 'The model was not found. Check agent.model against the ids the API lists, and that agent.baseUrl is the API’s address with its path prefix.'
      : general;
  switch (failure?.code) {
    case 'program_not_found':
      return 'Install the program, or give it by absolute path: it is looked for on the PATH of the environment Rangefinder runs in.';
    case 'not_started':
      return 'The program is there but could not be started. Check that it is executable by the user Rangefinder runs as.';
    case 'timeout':
      return agent.kind === 'api'
        ? 'Check the network between this machine and agent.baseUrl, or raise agent.timeoutMs (how long one answer may take, retry included), then run the check again.'
        : 'A harness that is waiting to be signed in, or for a question to be answered, looks like this. Run it by hand to see; otherwise raise agent.timeoutMs.';
    case 'exit':
      return agent.kind === 'command' && agent.preset === 'claude-code'
        ? `${byHand} The preset’s flags were read from Claude Code ${CLAUDE_CODE_FLAGS_READ_FROM}: an older version may refuse some of them.`
        : byHand;
    case 'reported': {
      const signIn = NOT_SIGNED_IN.some((phrase) => phrase.test(failure.said ?? ''))
        ? ' If it is not signed in: sign in to it as the user Rangefinder runs as, or name the variable holding its key in agent.env.'
        : '';
      return `The harness ran and reported a failure of its own. ${byHand}${signIn} If it works by hand but not here, the difference is the environment: the agent is given only PATH, HOME, who it runs as, the proxy and certificate variables, and what agent.env names, so name there any other variable the harness needs.`;
    }
    case 'http_401':
    case 'http_403':
      return agent.kind === 'api'
        ? `The key was refused. Check that ${agent.apiKeyEnv} holds a key for this API that is still valid and may use the model.`
        : general;
    case 'http_404':
      return model;
    case 'http_429':
      return 'The model is busy or the allowance is used up. Wait a while and run the check again later.';
    case 'http_5xx':
      return 'The API is failing or busy. Wait a while and run the check again later.';
    case 'http_4xx':
      // The API's own name for the kind of error: a short token of its choosing, not its prose.
      if (failure.kind === 'model_not_found') return model;
      if (
        failure.kind === 'unsupported_parameter' &&
        agent.kind === 'api' &&
        agent.provider === 'openai-compatible'
      ) {
        const other = apiTokenLimitField(agent) === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
        return `The API refused a parameter of the request. If it is the limit on the answer, set agent.tokenLimitField to ${other}: models differ in the name they take for it.`;
      }
      return general;
    case 'cut_off':
      return 'Raise agent.maxOutputTokens.';
    case 'declined':
      return 'The model, or a filter in front of it, refused a harmless prompt. Look at the content filter of the gateway, or try another model.';
    case 'unreachable':
      return 'Check agent.baseUrl and the network (and any proxy) between this machine and it, then run the check again.';
    case 'redirect':
      return 'Set agent.baseUrl to the address the API itself answers at: a redirect is never followed, since the key would follow it.';
    case 'bad_answer':
      return agent.kind === 'api'
        ? 'Check that agent.baseUrl is the address of a model API of the kind agent.provider names; docs/agents.md describes the answer that is expected.'
        : byHand;
    case 'not_configured':
      return 'Set it in the environment Rangefinder runs in, then run the check again.';
    default:
      return general;
  }
}

/**
 * Why a tried agent did not answer, with what to do about it. The cause is the adapter's own short
 * account; what a harness or an API said of itself is one bounded line, and is marked as theirs.
 */
function agentFailure(agent: Exclude<AgentConfig, { kind: 'none' }>, error: unknown): CheckProblem {
  const failure = agentFailureOf(error);
  const cause =
    failure?.code === 'reported' && failure.said !== undefined
      ? `the harness said: ${failure.said.replace(/\s+/g, ' ').slice(0, MAX_CAUSE_CHARS)}`
      : causeOf(error);
  const message = `The agent did not answer: ${cause || 'no reason was given'}.`.replace(/\.\.$/, '.');
  return { message, fix: agentFix(agent, failure) };
}

/**
 * Whether a plan can be drafted here: each configured checkout, found or not, and whether the agent
 * can read repos. Nothing is run for this, with --agent or without.
 */
async function describeDrafting(
  parts: CheckParts,
  runtime: AgentRuntime | null,
): Promise<{ lines: string[]; problems: CheckProblem[] }> {
  const draft = parts.config.plan.draft;
  if (draft === undefined) {
    return {
      lines: parts.config.modules.plan
        ? [
            parts.config.plan.serverDraft
              ? 'Drafting a plan from a slice’s page is done on the server (plan.serverDraft), with a model API and not with this agent: see "settings" below.'
              : 'Drafting a plan from a slice’s page is off: plan.draft is not set. docs/plan-check.md says how to set it.',
          ]
        : [],
      problems: [],
    };
  }
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const shown = (text: string) => shownLine(text).slice(0, 300);
  // What `rangefinder serve` would refuse this config for, said here so it is not first met there.
  try {
    assertSafeToServe(parts.config);
  } catch (error) {
    if (error instanceof ConfigError && error.message.includes('plan.draft')) {
      problems.push({
        message: `Drafting: rangefinder serve will not start with this config. ${error.message}`,
        fix: 'Drafting a plan is for your own machine only: identity.kind local, server.host a loopback address, demo off. docs/plan-check.md, "Drafting a plan from the slice\'s page".',
      });
    }
  }
  const missing: { repo: string; path: string }[] = [];
  const found: { name: string; dir: string }[] = [];
  const entries = Object.entries(draft.checkouts);
  for (const [repo, path] of entries) {
    const state = await resolveCheckout(path);
    if (state.ok) {
      lines.push(`Drafting: ${shown(repo)} is checked out at ${shown(path)}.`);
      found.push({ name: repo, dir: state.dir });
      // A folder, not a file: a worktree's .git is a file, and that is a checkout too.
      const hasGit = await lstat(join(state.dir, '.git')).then(
        () => true,
        () => false,
      );
      if (!hasGit) {
        lines.push(
          `Warning: Drafting: ${shown(path)} (${shown(repo)}) has no .git, so it may not be a checked-out repo. Check the path in plan.draft.checkouts: the agent is given whatever is there to read.`,
        );
      }
    } else if (state.why === 'missing') {
      missing.push({ repo: shown(repo), path: shown(path) });
    } else {
      problems.push({
        message: `Drafting: the checkout for ${shown(repo)} is ${state.why === 'root' ? 'the whole filesystem' : 'your home directory'}, not a repo. No agent is given it.`,
        fix: 'Point its entry in plan.draft.checkouts at the checked-out repo itself.',
      });
    }
  }
  // The book asks the standing guidance to name an accessibility level, so that agents work to it.
  // Said once for all the checkouts together, and only where some guidance was read: with none, the
  // plan's own notices already say there is none. Advice: nothing here is a problem.
  if (found.length > 0) {
    const guidance = await readGuidance(found);
    if (guidance.files.length > 0 && !guidance.files.some((file) => namesAccessibilityLevel(file.text))) {
      lines.push(
        `Note: Standing guidance: ${NO_ACCESSIBILITY_LEVEL} To fix: add a line such as "Meet WCAG 2.2 AA" to a file in .rangefinder/.`,
      );
    }
  }
  if (missing.length > 0 && missing.length === entries.length) {
    // Nothing can be drafted at all.
    problems.push({
      message: `Drafting: none of the configured checkouts is there. ${missing
        .map(({ repo, path }) => `${repo}: ${path} is not a directory on this machine.`)
        .join(' ')}`,
      fix: 'Correct the paths in plan.draft.checkouts, or check the repos out there. No plan can be drafted until one is.',
    });
  } else {
    // Some are there: slices whose tasks name those can be drafted, so this is worth knowing and
    // no more. A team does not check out every repo on every machine.
    for (const { repo, path } of missing) {
      lines.push(
        `Warning: Drafting: the checkout for ${repo} is missing. ${path} is not a directory on this machine. A slice whose tasks name this repo cannot have a plan drafted until it is there: correct plan.draft.checkouts, or check the repo out.`,
      );
    }
  }
  if (typeof runtime?.explore === 'function') {
    const agent = parts.config.agent;
    const limit = `One draft may take ${draft.timeoutSeconds} seconds. It was not run for this.`;
    lines.push(
      agent.kind === 'command' && agent.preset !== undefined
        ? // Said of the preset only, whose command Rangefinder keeps; and no further than is known.
          `Drafting: the ${agent.preset} preset gives the agent three read-only tools (Read, Grep, Glob) and these checkouts. Whether the harness keeps its reading to them is not proven, so a draft can hold anything you can read: read it before you keep it. docs/plan-check.md, "Prove it before you trust it". ${limit}`
        : `Drafting: the agent reads the checkouts with the exploreCommand written out in the config. Rangefinder cannot check what that command can do: whoever wrote the config vouches that it only reads. ${limit}`,
    );
    if (draft.timeoutSeconds > BROWSER_WAITS_SECONDS) {
      lines.push(
        `Note: plan.draft.timeoutSeconds is ${draft.timeoutSeconds}. From the slice's page, a browser may give up on an answer it has waited about five minutes for; the agent is then stopped and nothing is drafted. For drafts that take longer, use "rangefinder plan draft <slice>", which waits the whole time.`,
      );
    }
  } else {
    problems.push({
      message:
        parts.config.agent.kind === 'none'
          ? 'Drafting: plan.draft is set, but no agent is configured to draft with.'
          : 'Drafting: plan.draft is set, but the configured agent has no read-only way to read repos.',
      fix: 'Use the claude-code preset, or give a written-out command an "exploreCommand". A model API and the antigravity preset cannot draft. docs/agents.md says why.',
    });
  }
  return { lines, problems };
}

/** The agent section: whether it answers, then whether it can draft. */
async function checkAgent(parts: CheckParts): Promise<CheckSection> {
  const answers = await checkAgentAnswers(parts);
  let runtime: AgentRuntime | null = null;
  try {
    runtime = parts.config.agent.kind === 'none' ? null : parts.agent();
  } catch {
    // Already said by the part above.
  }
  const drafting = await describeDrafting(parts, runtime);
  const handoff = await describeHandoff(parts);
  const cloud = describeCloudHandoff(parts);
  handoff.lines.push(...cloud.lines);
  handoff.problems.push(...cloud.problems);
  const configured = parts.config.agent;
  if (configured.kind === 'command' && configured.preset !== undefined && configured.readOnly === true) {
    handoff.lines.push(
      'Note: agent.readOnly is ignored with a preset: the preset says for itself whether it is read-only. Take readOnly out, or write the command out in place of the preset.',
    );
  }
  // A first diagnosis is only asked for where the Operate module is on. Nothing is run for it here.
  if (parts.config.modules.operate === true) {
    handoff.lines.push(
      ...diagnosisRestrictions(parts.config.agent).map((text) => `First diagnosis: ${text}`),
    );
  }
  if (
    drafting.lines.length === 0 &&
    drafting.problems.length === 0 &&
    handoff.lines.length === 0 &&
    handoff.problems.length === 0
  ) {
    return answers;
  }
  const problems = [...answers.problems, ...drafting.problems, ...handoff.problems];
  return {
    ...answers,
    lines: [...answers.lines, ...drafting.lines, ...handoff.lines],
    problems,
    status: problems.length > 0 ? 'problem' : answers.status,
  };
}

/**
 * Hand-off to the cloud, as far as it can be said without calling anyone: that the token's
 * variable is set and looks like a hand-off token (never its value), and that serving is allowed.
 * cloud-agents is not called: a check that spends nothing and reaches nothing.
 */
function describeCloudHandoff(parts: CheckParts): { lines: string[]; problems: CheckProblem[] } {
  const cloud = parts.config.handoff?.cloud;
  if (cloud?.enabled !== true) return { lines: [], problems: [] };
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const shown = (text: string) => shownLine(text).slice(0, 300);
  lines.push(
    `Hand-off to the cloud: on, to ${shown(cloud.baseUrl)}, ${Object.keys(cloud.repos).length} repository(ies). cloud-agents pushes the branch and opens the draft pull request; Rangefinder never does, and the run's proof is shown as captured by the runner, never as verified.`,
  );
  if (cloud.spaces?.enabled === true) {
    lines.push(
      'Cloud spaces: on. A hand-off makes one space in cloud-agents per slice, named by its ticket key, saves the slice’s approved plan there as a draft, and makes one session per task inside it once the space’s owner has approved the plan in cloud-agents. Rangefinder never approves a plan there. cloud-agents must let a hand-off token use spaces (docs/design/cloud-agents-requirements.md); this check does not call it, so it cannot say whether it does.',
    );
    lines.push(
      cloud.spaces.planDraft === true
        ? 'Cloud spaces: a plan draft may be asked of a read-only planner session in the space. What comes back is read as text and checked as a local draft is.'
        : 'Cloud spaces: a plan draft is not asked of a cloud planner (handoff.cloud.spaces.planDraft is off).',
    );
  }
  const value = (parts.env ?? process.env)[cloud.tokenEnv];
  if (value === undefined || value.trim() === '') {
    problems.push({
      message: `Hand-off to the cloud: the environment variable ${shown(cloud.tokenEnv)} is not set, so a hand-off will say so and send nothing.`,
      fix: `Set ${shown(cloud.tokenEnv)} to a hand-off token (rf_...) minted in cloud-agents, in the environment Rangefinder runs in. Never put it in the config file.`,
    });
  } else if (!/^rf_[\x21-\x7e]{1,500}$/.test(value.trim())) {
    problems.push({
      message: `Hand-off to the cloud: the environment variable ${shown(cloud.tokenEnv)} does not hold a hand-off token (one line, no spaces, starting rf_).`,
      fix: 'Check the variable holds the whole token and nothing else.',
    });
  } else {
    lines.push(
      `Hand-off to the cloud: ${shown(cloud.tokenEnv)} holds a token of the right shape (not shown, and not sent anywhere by this check).`,
    );
  }
  try {
    assertSafeToServe(parts.config);
  } catch (error) {
    if (error instanceof ConfigError && error.message.includes('handoff.cloud')) {
      problems.push({
        message: `Hand-off to the cloud: rangefinder serve will not start with this config. ${error.message}`,
        fix: 'Set demo to false, or set handoff.cloud.enabled to false.',
      });
    }
  }
  return { lines, problems };
}

/** The first of a program's places on the PATH where it is an executable file, or null. */
async function programFound(program: string, env: Record<string, string | undefined>): Promise<boolean> {
  const candidates = program.includes('/')
    ? [program]
    : (env.PATH ?? '')
        .split(':')
        .filter((dir) => dir !== '')
        .map((dir) => join(dir, program));
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return true;
    } catch {
      // Not there, or not runnable: the next.
    }
  }
  return false;
}

/**
 * Whether work can be handed to an agent here: the setting, each listed repo found or not, git, and
 * the agent's program, and what the agent in run mode is and is not kept from. Nothing is run for
 * this: not the agent, with --agent or without, and not git beyond asking its version.
 */
async function describeHandoff(parts: CheckParts): Promise<{ lines: string[]; problems: CheckProblem[] }> {
  const settings = parts.config.handoff;
  if (settings?.enabled !== true) {
    return {
      lines: ['Hand to agent is off: handoff.enabled is not set. docs/handoff.md says how to set it.'],
      problems: [],
    };
  }
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const shown = (text: string) => shownLine(text).slice(0, 300);
  const dir = settings.worktreeDir ?? 'the Rangefinder folder in your cache directory';
  lines.push(
    `Hand to agent: on, mode ${settings.mode}, up to ${Math.round(settings.timeoutMs / 1000)} seconds for an agent; worktrees go under ${shown(dir)}. Rangefinder never pushes, opens a pull request or moves a ticket.`,
  );
  try {
    assertSafeToServe(parts.config);
  } catch (error) {
    if (error instanceof ConfigError && error.message.includes('handoff.enabled')) {
      problems.push({
        message: `Hand to agent: rangefinder serve will not start with this config. ${error.message}`,
        fix: 'Handing work to an agent is for your own machine only: identity.kind local, server.host a loopback address, demo off.',
      });
    }
  }
  for (const repo of settings.repos) {
    const path = parts.config.plan.draft?.checkouts[repo];
    const state = path === undefined ? null : await resolveCheckout(path);
    if (state?.ok) lines.push(`Hand to agent: ${shown(repo)} is checked out at ${shown(path ?? '')}.`);
    else {
      lines.push(
        `Warning: Hand to agent: the checkout for ${shown(repo)} is not a directory on this machine (${shown(path ?? 'none configured')}). Nothing can be handed off in it until it is.`,
      );
    }
  }
  const where = await checkWorktreeDir(
    settings.worktreeDir ?? defaultWorktreeDir(parts.env ?? process.env),
    Object.values(parts.config.plan.draft?.checkouts ?? {}),
  );
  if (!where.ok) {
    problems.push({
      message: `Hand to agent: ${where.reason}`,
      fix: 'Set handoff.worktreeDir to a directory outside every checkout (and not a link into one), or leave it out.',
    });
  }
  const version = await gitVersion();
  if (version === null) {
    problems.push({
      message: 'Hand to agent: git was not found, so no worktree can be made.',
      fix: 'Install git, or put it on the PATH of the environment Rangefinder runs in.',
    });
  } else lines.push(`Hand to agent: git was found (${shown(version)}).`);
  const agent = parts.config.agent;
  const env = parts.env ?? process.env;
  if (agent.kind !== 'command') {
    if (settings.mode === 'run') {
      problems.push({
        message:
          'Hand to agent: mode is run, and the configured agent is not a command that can be run with edits enabled.',
        fix: 'Set handoff.mode to paste, or configure agent.kind command with the claude-code preset or an editCommand.',
      });
    } else lines.push('Hand to agent: paste mode starts no agent, so none is needed.');
    return { lines, problems };
  }
  const restrictions = handoffRestrictions(agent);
  lines.push(...restrictions.lines.map((text) => `Hand to agent: ${text}`));
  if (settings.mode === 'run' && !restrictions.canRun) {
    problems.push({
      message: 'Hand to agent: mode is run, and the agent cannot run with edits enabled.',
      fix: 'Set handoff.mode to paste, or use the claude-code preset or an editCommand.',
    });
  }
  if (restrictions.program !== null) {
    const found = await programFound(restrictions.program, env);
    const label = `the agent command "${shown(restrictions.program)}"`;
    if (found) lines.push(`Hand to agent: ${label} was found. It was not run.`);
    else if (settings.mode === 'run') {
      problems.push({
        message: `Hand to agent: ${label} was not found on the PATH.`,
        fix: 'Install the program, or give it by absolute path: it is looked for on the PATH of the environment Rangefinder runs in.',
      });
    } else lines.push(`Note: Hand to agent: ${label} was not found. Paste mode does not need it.`);
  }
  return { lines, problems };
}

async function checkAgentAnswers(parts: CheckParts): Promise<CheckSection> {
  const agent = parts.config.agent;
  if (agent.kind === 'none') {
    return section(
      'agent',
      [
        'No agent is configured (agent.kind is none): checks run their rules only.',
        ...(parts.testAgent
          ? ['So there is nothing for --agent to try. docs/agents.md says how to set one.']
          : []),
      ],
      [],
      false,
    );
  }
  const lines = describeAgent(agent);
  let runtime: AgentRuntime | null;
  try {
    runtime = parts.agent();
  } catch (error) {
    const problem = otherFailure(error, 'Setting up the agent', 0);
    return section('agent', lines, problem ? [problem] : []);
  }
  if (runtime instanceof UnconfiguredAgent) {
    // Said whether or not the agent was to be tried: nothing can be sent, and every check that
    // would ask the model will run its rules only until this is put right.
    return section('agent', lines, [
      {
        message: `The agent cannot answer: ${runtime.problem}.`,
        fix: 'Set it in the environment Rangefinder runs in, then run the check again. Until then the checks run their rules only.',
      },
    ]);
  }
  if (!parts.testAgent || runtime === null) {
    lines.push(
      'Not tested: run with --agent to send one small prompt. That is off by default because it costs money and time.',
    );
    return section('agent', lines, []);
  }
  // The agent's own limit decides how long this may take.
  const allowed = parts.sectionTimeoutMs ?? agentAllowanceMs(agent);
  const now = parts.now ?? Date.now;
  const started = now();
  try {
    const { text } = await before(Date.now() + allowed, runtime.run({ prompt: AGENT_TEST_PROMPT }));
    const took = `${(Math.max(0, now() - started) / 1000).toFixed(1)} seconds`;
    // The answer is never shown: it is a model's text, and here only whether it came matters.
    lines.push(
      /ready/i.test(text.slice(0, 100_000))
        ? `Tested with one small prompt. It answered in ${took}.`
        : `Tested with one small prompt. It answered in ${took}, but not with the word asked for. The checks validate every answer, so this alone is not a fault.`,
    );
    return section('agent', lines, []);
  } catch (error) {
    const problem =
      otherFailure(error, 'Asking the agent', Math.round(allowed / 1000)) ?? agentFailure(agent, error);
    return section('agent', lines, [problem]);
  }
}

function checkNotifier(parts: CheckParts): CheckSection {
  const notifier = parts.config.notifier;
  if (notifier.kind === 'none') {
    return section(
      'notifier',
      ['No notifier is configured (notifier.kind is none): the board summary is shown, never sent.'],
      [],
      false,
    );
  }
  const what = notifier.kind === 'webhook' ? `a webhook in the ${notifier.format} format` : 'Microsoft Teams';
  const lines = [
    `The notifier is ${what}; its address is read from the environment variable ${notifier.urlEnv}.`,
  ];
  try {
    parts.notifier();
  } catch (error) {
    const problem = otherFailure(error, 'Setting up the notifier', 0);
    return section('notifier', lines, problem ? [problem] : []);
  }
  lines.push(`${notifier.urlEnv} is set and holds an https address.`);
  lines.push(
    'Sending was not tested: checking would post a message. "rangefinder board --send" posts the real one.',
  );
  return section('notifier', lines, []);
}

/**
 * Whether the email sender can be made: the key's variable is set and looks like a key, and a
 * sender address is set. Nothing is sent and nothing is asked of the provider: Resend is not
 * known to offer a read-only call that works for every key (a key allowed only to send is refused
 * by the calls that list things), so whether it accepts this key is NOT KNOWN here, and is said so.
 * `rangefinder email test --to ADDRESS` sends one message, only when somebody runs it.
 */
function checkEmail(parts: CheckParts): CheckSection {
  const email = parts.config.email;
  if (!email || email.kind === 'none') {
    return section('email', ['No email sender is set up (email): nothing is sent.'], [], false);
  }
  const lines = [
    `Email is sent through Resend, from ${email.from}${email.replyTo ? `, with replies to ${email.replyTo}` : ''}. The key is read from the environment variable ${email.keyEnv}.`,
  ];
  try {
    parts.email?.();
  } catch (error) {
    const problem = otherFailure(error, 'Setting up the email sender', 0);
    return section('email', lines, problem ? [problem] : []);
  }
  lines.push(`${email.keyEnv} is set and holds something shaped like a key. The sender address is set.`);
  lines.push(
    'Whether Resend accepts the key and the sender address is not known: this page sends nothing, and Resend offers no read-only check that works for every key. "rangefinder email test --to ADDRESS" sends one test message, only when you run it.',
  );
  lines.push(
    'No email is sent on a schedule. A single-tenant deployment sends no system email of its own yet (docs/email.md).',
  );
  return section('email', lines, []);
}

/**
 * Where telemetry goes and how the last send went. Nothing is sent here, and the collector is not
 * asked anything: OTLP has no read-only call, so whether it accepts the address and the headers is
 * NOT KNOWN from this page. What is known is the config (is the header variable set, is the address
 * allowed) and, on a running server, what the exporter's own last send came to, in one fixed word.
 * `rangefinder telemetry test` sends one test metric, only when somebody runs it.
 */
function checkTelemetry(parts: CheckParts): CheckSection {
  const file = parts.config.telemetry;
  if (!file) return section('telemetry', ['No telemetry is set up (telemetry): nothing is sent.'], [], false);
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  const resolved = resolveExporter(file, parts.env ?? process.env);
  const signals = (['metrics', 'traces', 'logs'] as const).filter((name) => file.signals[name]);
  lines.push(
    `Telemetry (metrics, traces and logs about Rangefinder itself) goes to ${resolved.host} over OTLP with JSON, ${file.enabled ? 'and is on' : 'but is switched off (telemetry.enabled)'}. Signals: ${signals.join(', ') || 'none'}. Traces sampled: ${Math.round(file.sampling * 100)}%.`,
  );
  if (!file.enabled) return section('telemetry', lines, [], true);
  if (!resolved.ok) {
    problems.push({
      message: resolved.reason,
      fix: 'Set the environment variable named by telemetry.headersEnv (header lines such as "Name: value", or one bearer token), then restart.',
    });
  } else if (file.headersEnv) {
    lines.push(`The headers are read from the environment variable ${file.headersEnv}, which is set.`);
  }
  lines.push(
    'Whether the collector accepts the address and the headers is not known: OTLP has no read-only call, and this page sends nothing. "rangefinder telemetry test" sends one test metric, only when you run it.',
  );
  const stats = parts.telemetryStatus?.();
  if (!stats) {
    lines.push('The last send is not known here: only a running server keeps it.');
  } else if (stats.lastAt === null) {
    lines.push('Nothing has been sent yet since the server started.');
  } else {
    lines.push(
      `Last send: ${stats.lastStatus} at ${stats.lastAt}. Since the server started: ${stats.sent} sent, ${stats.dropped} dropped, ${stats.failed} failed, ${stats.attributesDropped} values left out as not allowed.`,
    );
    if (['unreachable', 'timeout', 'rejected', 'server-error', 'refused'].includes(stats.lastStatus)) {
      problems.push({
        message: `The last send to the collector failed (${stats.lastStatus}).`,
        fix: 'Check the address and the headers, and that the collector is up. "rangefinder telemetry test" tries one metric. Telemetry going missing never affects the rest of Rangefinder.',
      });
    }
  }
  return section('telemetry', lines, problems);
}

async function checkIdentity(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const lines =
    config.identity.kind === 'local'
      ? [
          'Identity is local: everyone who opens Rangefinder acts as the one person named in the config. That suits your own machine and nothing wider.',
        ]
      : config.identity.kind === 'oidc'
        ? [
            `Identity is oidc: Rangefinder signs people in itself, with ${config.identity.issuer}.`,
            'Signing in itself needs a browser: open /auth/login to try it; docs/sign-in.md says what to register with the provider. The provider’s discovery document and keys are read below.',
          ]
        : config.identity.kind === 'aws-alb'
          ? [
              `Identity is aws-alb: people sign in at the AWS load balancer in front of Rangefinder (${config.identity.loadBalancerArn}), which says who they are.`,
              'Not tested: that needs a request signed by the load balancer. docs/sign-in.md says how to try it.',
            ]
          : config.identity.kind === 'platform'
            ? [
                "Identity is platform: people sign in through the platform's own sign-in, and only the admins and the addresses and domains under Members are let in.",
                'Not tested: signing in needs a browser and the platform host.',
              ]
            : [
                'Identity is trusted-proxy: people sign in at the proxy in front of Rangefinder, which says who they are.',
                'Not tested: that needs a request signed by the proxy. docs/sign-in.md says how to try it.',
              ];
  const roles = config.roles;
  if (roles) {
    const groups = roles.adminGroups.length + roles.viewerGroups.length + roles.memberGroups.length;
    lines.push(
      `Roles: everyone else is a ${roles.defaultRole}; ${config.admins.length} admin address${config.admins.length === 1 ? '' : 'es'}, ${roles.viewers.length} viewer${roles.viewers.length === 1 ? '' : 's'} and ${roles.members.length} member${roles.members.length === 1 ? '' : 's'} listed${groups > 0 ? `, ${groups} group name${groups === 1 ? '' : 's'} mapped (read from the "${config.identity.kind === 'local' || config.identity.kind === 'platform' ? '' : (config.identity.claims.groups ?? '')}" claim)` : ''}. A viewer may read everything and change nothing.`,
    );
    if (roles.defaultRole === 'viewer' && roles.members.length === 0 && roles.memberGroups.length === 0) {
      lines.push(
        'Nobody is a member, so nobody but an admin can change anything. List members or member groups, or set roles.defaultRole to member.',
      );
    }
  }
  const problems: CheckProblem[] = [];
  const probe = config.identity.kind === 'oidc' ? parts.identity?.() : null;
  if (probe) {
    try {
      const found = probeReport('Provider', await before(Date.now() + timeoutMs, probe.probe()));
      lines.push(...found.lines);
      problems.push(...found.problems);
    } catch (error) {
      lines.push(
        error instanceof GaveUp
          ? 'Provider: not checked: it gave no answer in time.'
          : 'Provider: not checked, and the check could not say why.',
      );
    }
  }
  return section('identity', lines, problems);
}

function checkSettings(parts: CheckParts): CheckSection {
  const found = parts.settings ? parts.settings() : describeSettings(parts.config, {});
  return section('settings', found.lines, found.problems, found.configured);
}

/**
 * How proof and release are set up, with the module on: what the file says, who may decide,
 * whether anything can be kept, and one read of the releases to show the tracker gives them.
 */
async function checkRelease(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const settings = releaseSettings(config);
  const rungs = rungsFor(settings.flagLevel).map((rung) => RUNG_WORDS[rung]);
  const lines = [
    settings.flagLevel === 'none'
      ? `Slices are released behind no flag (release.flagLevel is none). A slice's evidence counts as complete in ${settings.proveIn}, with every example passing; a build reports with --flag n/a.`
      : `Flags are ${settings.flagLevel}: ${rungs.join(', ')}. A slice's evidence counts as complete in ${settings.proveIn}${settings.flagLevel === 'all-or-nothing' ? ', with every example passing with the flag on and the whole suite passing with it off' : ', with every example passing with the flag on'}.`,
    `Environments: ${settings.environments.join(', ')}.`,
    `A ticket carrying the label "${settings.darkLabel}" is merged and inactive. Rangefinder reads the label; it never adds or removes it.`,
    config.flagService
      ? 'The state of a flag is recorded by a person, a step at a time, on the slice (release.flags.kind: recorded). The flag service (flagService) is read beside it and is marked as read from there. It never replaces a record, and no flag is switched.'
      : 'The state of a flag is recorded by a person, a step at a time, on the slice (release.flags.kind: recorded). No flag service is asked, and no flag is switched.',
    config.identity.kind === 'local'
      ? 'Release decisions: identity is local, so the one local person may record them.'
      : settings.owners.length > 0
        ? `Release decisions: ${settings.owners.length} release owner${settings.owners.length === 1 ? '' : 's'} listed in release.owners may record them.`
        : 'Nobody can record a release decision: release.owners is empty. List the release owners there by the address they sign in with.',
  ];
  const problems: CheckProblem[] = [];
  const seconds = Math.round(timeoutMs / 1000);
  try {
    const made = parts.tracker();
    lines.push(
      made.trackerWriter
        ? 'Evidence, flag steps and decisions can be kept: writing to the tracker is on.'
        : 'Writing to the tracker is switched off: proof can be read, and nothing can be recorded (no evidence from a build, no proof by hand, no flag step, no decision).',
    );
    if (!made.releases)
      lines.push('There is no tracker here that names releases, so no release can be shown.');
    else {
      try {
        const { versions, notes } = await before(Date.now() + timeoutMs, made.releases.listVersions());
        const open = versions.filter((version) => !version.released).length;
        lines.push(
          `Releases can be read: ${open} not yet released, ${versions.length - open} released lately.`,
          ...notes,
        );
      } catch (error) {
        problems.push(
          otherFailure(error, 'Listing the releases', seconds) ?? {
            message: `The releases could not be read: ${causeOf(error) || 'the tracker did not answer'}.`,
            fix: 'The tracker account needs to browse the project and see its versions: docs/jira-setup.md says what that takes.',
          },
        );
      }
    }
  } catch (error) {
    const problem = otherFailure(error, 'Setting up the tracker', 0);
    if (problem) problems.push(problem);
  }
  return section('release', lines, problems);
}

/**
 * The environment map, where the file has one: who keeps it, when the file says it last changed,
 * each environment, and where its names and the environments evidence is reported against do
 * not line up. Advice only: the map is the team's to keep, and nothing here is a failure.
 */
function checkSystems(parts: CheckParts, map: EnvironmentMap): CheckSection {
  const { config } = parts;
  const evidence = config.modules.release === true ? releaseSettings(config).environments : null;
  const page = environmentMapPage(map, evidence);
  return section(
    'systems',
    [
      `The environment map is kept by: ${page.owner}.`,
      page.changed,
      ...page.environments.map(
        (one) =>
          `${one.name}: ${one.talksTo.charAt(0).toLowerCase()}${one.talksTo.slice(1)}. Talks to: ${one.system}. Test data is marked: ${one.dataIdentifier}. Slot owned by: ${one.slotOwner}. Available: ${one.available}.${one.standInChecked === null ? '' : ` ${one.standInChecked}`}`,
      ),
      ...(evidence === null
        ? [
            'Proof and release is off (modules.release), so no evidence names an environment and the map is not compared with any.',
          ]
        : []),
      ...page.findings,
    ],
    [],
  );
}

/**
 * What the reporting module can and cannot reach, with the module on: how much history it reads,
 * one reading of that history to show the tracker gives it, and which of the things the report
 * draws on are there to be read.
 */
async function checkReporting(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  const weeks = config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS;
  const window = historyWindow(new Date(), weeks, config.reporting?.historyFrom);
  const lines = [
    `${weeks} whole weeks of history are read (reporting.weeks); weeks are Monday to Sunday in UTC.`,
    ...(config.reporting?.historyFrom
      ? [
          `reporting.historyFrom is ${config.reporting.historyFrom}: the history before it is ignored, and the weeks begin on the first Monday on or after it.`,
        ]
      : []),
  ];
  const problems: CheckProblem[] = [];
  const seconds = Math.round(timeoutMs / 1000);
  try {
    const { tracker } = parts.tracker();
    // Whether defects are read is the tracker's to say: none read is never "none raised".
    const defectsRead = tracker.readsDefects ? tracker.readsDefects() : Boolean(tracker.listDefects);
    if (!tracker.stageHistory) {
      lines.push(
        'The history cannot be reached: this tracker gives no record of changes, so every flow measure, the forecast and what was delivered say n/a.',
      );
    } else {
      try {
        const read = await before(Date.now() + timeoutMs, tracker.stageHistory({}, { since: window.since }));
        const count = (kind: string): number => read.items.filter((item) => item.kind === kind).length;
        lines.push(
          `The history can be read: ${count('slice')} slices${defectsRead ? ` and ${count('defect')} defects` : ''} that changed in the window or are in flight.`,
          count('task') > 0
            ? `Tasks are in the history: ${count('task')} of them, counted for the team's throughput.`
            : "Tasks are not in the history, so the team's throughput counts slices, and says n/a for tasks.",
          ...read.notes.slice(0, 10).map((note) => brief(note, 600)),
        );
      } catch (error) {
        problems.push(
          otherFailure(error, 'Reading the history', seconds) ?? {
            message: `The history could not be read: ${causeOf(error) || 'the tracker did not answer'}.`,
            fix: "For Jira, the tracker account needs to browse the project and read its issues' change history: docs/reporting.md says what is asked for.",
          },
        );
      }
    }
    lines.push(
      defectsRead
        ? 'Defects are read, so defects raised and unplanned work can be counted.'
        : 'Defects cannot be reached: this tracker reads no defects (for Jira, set tracker.defects), so defects raised, its trend and unplanned work say "n/a: this tracker reads no defects", never 0.',
    );
  } catch (error) {
    const problem = otherFailure(error, 'Setting up the tracker', 0);
    if (problem) problems.push(problem);
  }
  lines.push(
    config.deployments
      ? `Deployments are read from ${config.deployments.kind === 'gitlab' ? 'GitLab' : 'GitHub'} deployments (see the Deployments section). Only what it reports is counted: when service was restored, whether a deployment was rework and when work began are not in it, so those measures say n/a and what each would need.`
      : 'Deployments cannot be reached: there is no source of them yet, so the five DORA measures say n/a and what each would need.',
    config.modules.specify === true
      ? 'Open questions and decisions in specifications are read (modules.specify is on).'
      : 'modules.specify is off, so the report has no open questions and no decisions from specifications.',
    config.modules.release === true
      ? 'Release decisions, release dates and flags are read (modules.release is on).'
      : 'modules.release is off, so the report has no release decisions and no release dates, and every slice released counts as delivered.',
    "These are measures of the team's system: they are not targets, and nothing is measured per person.",
  );
  return section('reporting', lines, problems);
}

/** Each of the book's three automations: its plain name, and what to look for in Jira by hand. */
const AUTOMATIONS: Record<BookAutomation, { name: string; byHand: string }> = {
  'close-on-release': {
    name: 'Close tickets on release',
    byHand:
      "in Jira, under the project's settings, Automation, a rule that moves the tickets of a version to their closed status when the version is released",
  },
  'flag-defect-without-team': {
    name: 'Flag a defect with no team',
    byHand:
      "in Jira, under the project's settings, Automation, a rule that flags or comments on a defect created with no owning team",
  },
  'record-resolved': {
    name: 'Record when resolved',
    byHand:
      'in Jira, a rule or a post function of the workflow that sets the resolution, and so the resolved date, when a ticket reaches its last status',
  },
};

/**
 * Whether the tracker appears to have the book's three automations. Rangefinder performs none
 * of them and this only reads. Where the tracker cannot tell, the line says "could not be read"
 * with why and what to look for by hand: never "there" or "missing" on a guess. Lines only: a
 * rule Rangefinder does not run is no fault of the setup this checks.
 */
async function automationLines(tracker: Tracker, deadline: number): Promise<string[]> {
  const unreadable = (reason: string): AutomationFinding => ({ state: 'unreadable', reason });
  let found: Partial<Record<BookAutomation, AutomationFinding>> = {};
  let why = 'this tracker cannot be asked about automation rules';
  if (tracker.automations) {
    try {
      found = await before(deadline, tracker.automations());
      why = 'the tracker did not say';
    } catch {
      // Why is not repeated: what an adapter fails with is not ours to print here.
      why = 'the tracker could not be asked just now';
    }
  }
  const lines = [
    'The three Jira automations the book asks for (Rangefinder performs none of them; it only looks):',
  ];
  for (const id of BOOK_AUTOMATIONS) {
    const { name, byHand } = AUTOMATIONS[id];
    const one = found[id] ?? unreadable(why);
    lines.push(
      one.state === 'present'
        ? `${name}: appears to be there.`
        : one.state === 'missing'
          ? `${name}: appears to be missing. To look by hand: ${byHand}.`
          : `${name}: could not be read (${oneLine(one.reason, 240)}). To look by hand: ${byHand}.`,
    );
  }
  return lines;
}

/** A section that failed in a way nobody planned for is still a section, so the others are still read. */
/**
 * Whether the setup carries what the book's practices lean on. Read-only: the statuses and one
 * list of slices from the tracker, and what the file says. Each thing not yet in place says what
 * to change; none is ever a problem, and one that cannot be read is said to be not known.
 */
/** The slices the tracker section read, for every team, kept for the adoption section so that the check lists them once. */
const slicesRead = new WeakMap<CheckParts, ReadonlyArray<{ owningTeam?: string | null | undefined }>>();

async function checkAdoption(parts: CheckParts, timeoutMs: number): Promise<CheckSection> {
  const { config } = parts;
  let tracker: Tracker | null = null;
  try {
    tracker = parts.tracker().tracker;
  } catch {
    tracker = null;
  }
  const deadline = Date.now() + timeoutMs;
  const read = async <T>(work: (() => Promise<T>) | undefined): Promise<T | null> => {
    if (!work) return null;
    try {
      return await before(deadline, work());
    } catch {
      return null;
    }
  };
  const categories = await read(
    tracker?.statusCategories
      ? () => (tracker as Tracker).statusCategories?.() as Promise<ReadonlyMap<string, string>>
      : undefined,
  );
  const statusMap =
    config.tracker.kind === 'jira' ||
    config.tracker.kind === 'jira-server' ||
    config.tracker.kind === 'azure-boards'
      ? config.tracker.statusMap
      : null;
  let buildSignal: 'configured' | 'not' | 'unknown' = 'not';
  if (config.sourceControl.kind !== 'none') {
    try {
      buildSignal = typeof parts.sourceControl()?.mainLineBuild === 'function' ? 'configured' : 'not';
    } catch {
      buildSignal = 'unknown';
    }
  }
  const items = adoptionItems({
    provedStatuses:
      statusMap === null
        ? null
        : Object.entries(statusMap)
            .filter(([, stage]) => StageSchema.safeParse(stage).data === 'proved')
            .map(([name]) => name),
    categories,
    slices: slicesRead.get(parts) ?? null,
    oneTeam: config.defaultTeam !== null && config.defaultTeam !== undefined,
    darkMarker: config.modules.release === true ? releaseSettings(config).darkLabel : null,
    buildSignal,
    unsetLimits: BOARD_COLUMNS.filter(
      (column) =>
        typeof config.board.limits[column] !== 'number' || config.board.suggestedLimits.includes(column),
    ),
    // No tracker setting says who tests for a team, so this is not checked: it is never guessed.
    testersMissing: null,
  });
  return section('adoption', adoptionLines(items), []);
}

async function guarded(
  name: CheckSectionName,
  work: () => CheckSection | Promise<CheckSection>,
): Promise<CheckSection> {
  try {
    return await work();
  } catch (error) {
    const problem = otherFailure(error, `Checking the ${CHECK_TITLES[name].toLowerCase()}`, 0);
    return section(name, [], problem ? [problem] : [{ message: 'The check failed.', fix: 'Run it again.' }]);
  }
}

/** The sections a check of this config has, in the order they are listed. The optional ones follow the config. */
export function checkSectionNames(config: RangefinderConfig): CheckSectionName[] {
  return [
    'config',
    'tracker',
    'source-control',
    // Only where the config names a Confluence site: without one the report is what it was.
    ...(config.documents ? (['documents'] as const) : []),
    // Likewise for a flag service: without one the report is what it was.
    ...(config.flagService ? (['flag-service'] as const) : []),
    // Only where the config reads deployments from a service.
    ...(config.deployments ? (['deployments'] as const) : []),
    'agent',
    'notifier',
    // Only where the config names a source of alerts and measures: without one the report is what it was.
    ...(config.observability ? (['observability'] as const) : []),
    // Only where the config sets a sender: without one the report is what it was.
    ...(config.email ? (['email'] as const) : []),
    // Only where the config has a telemetry section: without one the report is what it was.
    ...(config.telemetry ? (['telemetry'] as const) : []),
    'identity',
    'settings',
    // Only with the module on: with it off the report is the seven sections it always was.
    ...(config.modules.release === true ? (['release'] as const) : []),
    ...(config.modules.reporting === true ? (['reporting'] as const) : []),
    // Only where the file has a map: without one the report is what it was.
    ...(config.systems?.environmentMap ? (['systems'] as const) : []),
    // Advice only, and last: it uses the tracker section's listing. Never a problem.
    'adoption',
  ];
}

/**
 * One section on its own, with read-only requests. Never rejects. Asking for a section the config
 * does not have (a module that is off) gives that section's own "not configured" answer rather than an error.
 */
export async function checkSection(parts: CheckParts, name: CheckSectionName): Promise<CheckSection> {
  const timeoutMs = parts.sectionTimeoutMs ?? DEFAULT_SECTION_TIMEOUT_MS;
  switch (name) {
    case 'config':
      return guarded(name, () => checkConfig(parts));
    case 'tracker':
      return guarded(name, () => checkTracker(parts, timeoutMs));
    case 'source-control':
      return guarded(name, () => checkSourceControl(parts, timeoutMs));
    case 'documents':
      return guarded(name, () => checkDocuments(parts, timeoutMs));
    case 'flag-service':
      return guarded(name, () => checkFlagService(parts, timeoutMs));
    case 'deployments':
      return guarded(name, () => checkDeployments(parts, timeoutMs));
    case 'agent':
      return guarded(name, () => checkAgent(parts));
    case 'notifier':
      return guarded(name, () => checkNotifier(parts));
    case 'observability':
      return guarded(name, () => checkObservability(parts, timeoutMs));
    case 'email':
      return guarded(name, () => checkEmail(parts));
    case 'telemetry':
      return guarded(name, () => checkTelemetry(parts));
    case 'identity':
      return guarded(name, () => checkIdentity(parts, timeoutMs));
    case 'settings':
      return guarded(name, () => checkSettings(parts));
    case 'release':
      return guarded(name, () => checkRelease(parts, timeoutMs));
    case 'reporting':
      return guarded(name, () => checkReporting(parts, timeoutMs));
    case 'systems':
      return guarded(name, async () => {
        const map = parts.config.systems?.environmentMap;
        if (!map) return section('systems', ['No map of environments is set (systems.environmentMap).'], []);
        return checkSystems(parts, map);
      });
    case 'adoption':
      return guarded(name, () => checkAdoption(parts, timeoutMs));
  }
}

/** Tries each integration on its own, with read-only requests, and says what it found. Never rejects. */
export async function checkSetup(parts: CheckParts): Promise<CheckReport> {
  const names = checkSectionNames(parts.config);
  const last = names.filter((name) => name === 'adoption');
  // The ones that reach outside run side by side, so the whole check is bounded by one section's time.
  const sections = await Promise.all(
    names.filter((name) => name !== 'adoption').map((n) => checkSection(parts, n)),
  );
  for (const name of last) sections.push(await checkSection(parts, name));
  return { ok: sections.every((s) => s.status !== 'problem'), sections };
}

/** The report for a config that could not be loaded: there is nothing else to check until it can be. */
export function configFailure(message: string): CheckReport {
  return {
    ok: false,
    sections: [
      section(
        'config',
        ['Nothing else was checked: the integrations are only known once the config loads.'],
        [
          {
            message,
            fix: 'Correct the config file, or point --config at the right one; docs/configuration.md describes every setting.',
          },
        ],
      ),
    ],
  };
}

/** Takes every given secret out of a report. The adapters already keep them out; this is the second lock. */
export function withoutSecrets(report: CheckReport, secrets: readonly string[]): CheckReport {
  // Longest first, so a secret that contains another is removed whole.
  const real = [...new Set(secrets.filter((s) => s.length >= 4))].sort((a, b) => b.length - a.length);
  if (real.length === 0) return report;
  const clean = (text: string): string => real.reduce((t, secret) => t.split(secret).join('[removed]'), text);
  return {
    ok: report.ok,
    sections: report.sections.map((s) => ({
      ...s,
      lines: s.lines.map(clean),
      problems: s.problems.map((p) => ({ message: clean(p.message), fix: clean(p.fix) })),
      ...(s.unmappedStatuses
        ? { unmappedStatuses: s.unmappedStatuses.map((u) => ({ ...u, name: clean(u.name) })) }
        : {}),
    })),
  };
}
