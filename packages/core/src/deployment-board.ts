import { z } from 'zod';
import { MAX_RELEASE_TICKETS, ReleaseVersionSchema } from './release.js';
import { LinkUrlSchema } from './slice.js';
import { isTeamDone, type Stage, StageSchema, stageIndex } from './stage.js';

/**
 * The deployment board: what goes out in ONE deployment (a fix version), as tasks and defects.
 * A slice is not a card here: it moves to Deployed when its last task is, and to Released by a
 * person, or from the release flag. Nothing here moves anything or prevents a deployment: "can
 * go" is advice for whoever owns the deployment.
 */
export const DEPLOYMENT_COLUMNS = [
  'being-fixed',
  'ready-to-deploy',
  'in-pre-production',
  'passed-pre-production',
  'deployed',
] as const;
export type DeploymentColumn = (typeof DEPLOYMENT_COLUMNS)[number];

export const DEPLOYMENT_COLUMN_WORDS: Record<DeploymentColumn, string> = {
  'being-fixed': 'Being fixed',
  'ready-to-deploy': 'Ready to deploy',
  'in-pre-production': 'In pre-production',
  'passed-pre-production': 'Passed pre-production',
  deployed: 'Deployed',
};

/** Top to bottom: what blocks first, then what is not proved, what is dark, and what is proved scope. */
export const DEPLOYMENT_ROWS = ['blocking', 'not-proved', 'dark', 'proved-scope'] as const;
export type DeploymentRow = (typeof DEPLOYMENT_ROWS)[number];

export const DEPLOYMENT_ROW_WORDS: Record<DeploymentRow, string> = {
  blocking: 'Blocking this deployment',
  'not-proved': 'Not yet proved',
  dark: 'Dark',
  'proved-scope': 'Proved scope',
};

export interface DeploymentCardInput {
  kind: 'task' | 'defect';
  stage: Stage;
  /** For a task: the stage of its slice, where it is known. */
  sliceStage: Stage | null;
  dark: boolean;
  urgent: boolean;
  /** Whether anything is still in the way of it, as the tracker says. */
  blocked: boolean;
}

export interface DeploymentPlace {
  /** Null: a task not yet being tested is not on this board; it is counted. */
  column: DeploymentColumn | null;
  row: DeploymentRow;
}

/**
 * Where a card is. Columns, by how far it has come: Being fixed is for a defect not yet proved;
 * In pre-production for a task being tested; Ready to deploy for one that is proved while its
 * slice is not; Passed pre-production for one that is proved with its slice; Deployed once it is
 * in production. Rows, first match: Blocking (a blocked card, or an urgent defect not yet
 * deployed), Not yet proved, Dark, Proved scope.
 */
export function placeOnDeploymentBoard(card: DeploymentCardInput): DeploymentPlace {
  const deployed = stageIndex(card.stage) >= stageIndex('deployed');
  const done = isTeamDone(card.stage);
  const sliceProved = card.sliceStage !== null && isTeamDone(card.sliceStage);
  let column: DeploymentColumn | null;
  if (deployed) column = 'deployed';
  else if (card.kind === 'defect' && !done) column = 'being-fixed';
  else if (done) column = sliceProved || card.kind === 'defect' ? 'passed-pre-production' : 'ready-to-deploy';
  else if (card.stage === 'in-testing' || card.stage === 'handover') column = 'in-pre-production';
  else column = null;
  let row: DeploymentRow;
  if (!deployed && (card.blocked || (card.kind === 'defect' && card.urgent))) row = 'blocking';
  else if (!deployed && !(done && (sliceProved || card.kind === 'defect'))) row = 'not-proved';
  else if (card.dark) row = 'dark';
  else row = 'proved-scope';
  return { column, row };
}

/** Whether the deployment can go, as advice: the top two rows empty and nothing not yet through pre-production. */
export function deploymentCanGo(
  cards: ReadonlyArray<{ column: DeploymentColumn | null; row: DeploymentRow }>,
): {
  canGo: boolean;
  words: string;
} {
  const blocking = cards.filter((card) => card.row === 'blocking').length;
  const unproved = cards.filter((card) => card.row === 'not-proved').length;
  const early = cards.filter(
    (card) =>
      card.column === 'being-fixed' ||
      card.column === 'ready-to-deploy' ||
      card.column === 'in-pre-production',
  ).length;
  if (cards.length === 0)
    return { canGo: false, words: 'Nothing is on this deployment yet, so there is nothing to say can go.' };
  if (blocking === 0 && unproved === 0 && early === 0) {
    return {
      canGo: true,
      words:
        'Can go: nothing blocks this deployment, nothing is unproved, and every card has passed pre-production. This is advice for its owner.',
    };
  }
  const parts: string[] = [];
  if (blocking > 0) parts.push(`${blocking} ${blocking === 1 ? 'card blocks' : 'cards block'} it`);
  if (unproved > 0) parts.push(`${unproved} ${unproved === 1 ? 'is' : 'are'} not yet proved`);
  if (early > 0) parts.push(`${early} ${early === 1 ? 'has' : 'have'} not passed pre-production`);
  return {
    canGo: false,
    words: `Not yet: ${parts.join('; ')}. This is advice for the deployment owner; nothing is stopped.`,
  };
}

// --- deployments read from a source ---

/**
 * How a deployment read from a source stands. `success` and `failure` are the source's last word;
 * `in-progress` and `queued` are not yet finished; `inactive` was superseded by a later one;
 * `cancelled` was stopped;
 * `unknown` is a state the source gave that is not understood.
 */
export const DEPLOYMENT_STATES = [
  'success',
  'failure',
  'in-progress',
  'queued',
  'inactive',
  'cancelled',
  'unknown',
] as const;
export type DeploymentState = (typeof DEPLOYMENT_STATES)[number];
export const DEPLOYMENT_STATE_WORDS: Record<DeploymentState, string> = {
  success: 'succeeded',
  failure: 'failed',
  'in-progress': 'in progress',
  queued: 'queued',
  inactive: 'superseded',
  cancelled: 'cancelled',
  unknown: 'in a state not understood',
};

/**
 * One deployment as a source of deployments (GitHub's, GitLab's) reports it: read, never recorded
 * by a person here. It names no person.
 */
export const ReadDeploymentSchema = z.strictObject({
  repo: z.string().min(1).max(300),
  environment: z.string().min(1).max(200),
  ref: z.string().max(255),
  /** The first characters of the commit, as people write them. */
  sha: z.string().max(64),
  state: z.enum(DEPLOYMENT_STATES),
  /** When it finished where the source says, else when it began. */
  at: z.iso.datetime(),
  /** Where to read more: an https address, or null. */
  url: LinkUrlSchema.nullable(),
});
export type ReadDeployment = z.infer<typeof ReadDeploymentSchema>;

/** A fix version is named by a deployment's ref when the ref is the version's name, or the name with a leading "v". */
export function refNamesVersion(ref: string, versionName: string): boolean {
  const norm = (text: string): string =>
    text
      .trim()
      .replace(/^refs\/tags\//, '')
      .replace(/^v(?=\d)/i, '')
      .toLowerCase();
  return ref.trim() !== '' && versionName.trim() !== '' && norm(ref) === norm(versionName);
}

// --- the HTTP contract ---

export const MAX_DEPLOYMENT_CARDS = MAX_RELEASE_TICKETS;

export const DeploymentCardSchema = z.strictObject({
  key: z.string().min(1).max(100),
  kind: z.enum(['task', 'defect']),
  title: z.string().max(500),
  url: LinkUrlSchema.nullable(),
  stage: StageSchema,
  column: z.enum(DEPLOYMENT_COLUMNS).nullable(),
  row: z.enum(DEPLOYMENT_ROWS),
  /** `dark`: carries the marker label. `proved`: its slice is proved. Null: neither is said. */
  marker: z.enum(['dark', 'proved']).nullable(),
  /** For a task: its slice. */
  sliceKey: z.string().min(1).max(100).nullable(),
  /** For a defect: the tracker's priority. */
  priority: z.string().min(1).max(100).nullable(),
  /** What is in the way, as the tracker says. Who it waits on and since when only where the tracker states it. */
  blocked: z
    .strictObject({
      what: z.string().max(300),
      waitingOn: z.string().min(1).max(200).optional(),
      since: z.iso.datetime().optional(),
    })
    .nullable(),
  /** The deployment this card names, where the tracker records one beside the fix version. */
  deployment: z.string().min(1).max(255).nullable(),
});
export type DeploymentCard = z.infer<typeof DeploymentCardSchema>;

export const DeploymentBoardResponseSchema = z.strictObject({
  drawn: z.strictObject({ at: z.iso.datetime(), from: z.string().max(300) }),
  /** The deployments to choose between: fix versions, newest first. */
  versions: z.array(ReleaseVersionSchema).max(100),
  version: ReleaseVersionSchema.nullable(),
  /** What the cards are grouped by, said plainly beside the board. */
  groupedBy: z.enum(['fix-version', 'deployment-field']),
  groupedWords: z.string().max(400),
  /** The marker's word for a card that is not proved: `release.deploymentMarker`, by default the dark label. */
  markerLabel: z.string().max(255),
  cards: z.array(DeploymentCardSchema).max(MAX_DEPLOYMENT_CARDS),
  /** Tasks not yet being tested, which are not on the board. */
  notOnBoard: z.number().int().min(0),
  canGo: z.boolean(),
  canGoWords: z.string().max(600),
  /** Deployment names among the cards, where the tracker records one beside the fix version. */
  deployments: z.array(z.string().min(1).max(255)).max(100),
  /** Advice lines about the deployment itself, from what plans record. Never a stop. */
  advice: z.array(z.string().max(600)).max(5).default([]),
  notes: z.array(z.string().max(600)).max(20),
  /**
   * Beside the board, where a source of deployments is connected: the deployments it reports whose
   * ref names this fix version. Shown as read, and never moves a card or changes a column: the
   * columns are the tracker's. Absent where no source is connected.
   */
  read: z
    .strictObject({
      /** What it was read from, such as "GitHub deployments". */
      source: z.string().min(1).max(100),
      /** What this says about the board, and where it differs from what the tracker records. */
      words: z.string().max(600),
      deployments: z.array(ReadDeploymentSchema).max(50),
    })
    .nullable()
    .optional(),
});
export type DeploymentBoardResponse = z.infer<typeof DeploymentBoardResponseSchema>;

/** What a slice's recorded plan says its tasks touch, for the advice on a deployment. */
export interface DeploymentPlanTouches {
  sliceKey: string;
  touches: readonly string[];
}

/**
 * Advice, never a stop: a deployment that carries a change to stored data or to a contract is
 * risky in itself, however well each slice is proved, because it cannot be taken back by
 * switching a flag off. Made only from what plans already record (what a task touches).
 */
export function deploymentRiskAdvice(plans: readonly DeploymentPlanTouches[]): string | null {
  const data = plans.filter((plan) => plan.touches.includes('data')).map((plan) => plan.sliceKey);
  const contract = plans.filter((plan) => plan.touches.includes('contract')).map((plan) => plan.sliceKey);
  if (data.length === 0 && contract.length === 0) return null;
  const what = [
    data.length > 0 ? `a change to stored data (${[...new Set(data)].slice(0, 5).join(', ')})` : null,
    contract.length > 0 ? `a change to a contract (${[...new Set(contract)].slice(0, 5).join(', ')})` : null,
  ]
    .filter((one): one is string => one !== null)
    .join(' and ');
  return `This deployment carries ${what}, as the plans record. A flag does not take that back, so the deployment is risky in itself: say how it would be undone before it goes. This is advice; nothing is stopped.`;
}
