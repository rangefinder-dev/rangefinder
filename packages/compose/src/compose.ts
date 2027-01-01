import { ApiAgent, ApiAgentConfigError } from '@rangefinder-dev/adapter-agent-api';
import { CommandAgent } from '@rangefinder-dev/adapter-agent-command';
import { AzureBoardsTracker, AzureBoardsTrackerWriter } from '@rangefinder-dev/adapter-azure-boards';
import { AzureReposSourceControl } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketSourceControl } from '@rangefinder-dev/adapter-bitbucket';
import { ConfluenceDocuments } from '@rangefinder-dev/adapter-confluence';
import {
  DeploymentsConfigError,
  GitHubDeployments,
  GitLabDeployments,
} from '@rangefinder-dev/adapter-deployments';
import { CloudAgentsConfigError, CloudAgentsDispatch } from '@rangefinder-dev/adapter-dispatch-cloud-agents';
import { LaunchDarklyFlags } from '@rangefinder-dev/adapter-flags-launchdarkly';
import { RecordedFlags, releaseFlagsOver } from '@rangefinder-dev/adapter-flags-recorded';
import {
  GitHubConfigError,
  GitHubSourceControl,
  GithubUserAuthClient,
  readGitHubCredentials,
} from '@rangefinder-dev/adapter-github';
import { GitLabSourceControl } from '@rangefinder-dev/adapter-gitlab';
import {
  AwsAlbIdentity,
  OidcConfigError,
  OidcSignIn,
  PlatformHandoff,
  PlatformSignInConfigError,
  TenantPlatformSignIn,
  TrustedProxyIdentity,
} from '@rangefinder-dev/adapter-identity-proxy';
import {
  AtlassianOAuthClient,
  apiTokenCredential,
  JiraMoves,
  JiraReleaseRecords,
  JiraReleases,
  JiraTracker,
  JiraTrackerWriter,
  jiraAuthoringOf,
  StoryLocks,
} from '@rangefinder-dev/adapter-jira';
import { JiraServerTracker, JiraServerTrackerWriter } from '@rangefinder-dev/adapter-jira-server';
import {
  InMemoryReleaseRecords,
  InMemoryReleases,
  InMemorySourceControl,
  InMemoryTracker,
  InMemoryTrackerAuthoring,
  InMemoryTrackerMoves,
  InMemoryTrackerWriter,
  SAMPLE_SPECIFIED_SLICE,
  sampleData,
  sampleSourceControl,
  sampleSpecification,
} from '@rangefinder-dev/adapter-memory';
import { TeamsConfigError, TeamsNotifier } from '@rangefinder-dev/adapter-notifier-teams';
import { WebhookConfigError, WebhookNotifier } from '@rangefinder-dev/adapter-notifier-webhook';
import {
  GrafanaObservability,
  ObservabilityConfigError,
  PrometheusObservability,
} from '@rangefinder-dev/adapter-observability';
import {
  compareRank,
  DECISION_FACTS_MARKER,
  DecisionFactsNoteSchema,
  decisionFactsNoteLines,
  ExpectationNoteSchema,
  expectationNoteLines,
  FeatureShapeNoteSchema,
  FundNoteSchema,
  featureShapeNoteLines,
  fundNoteLines,
  isInDelivery,
  LEFT_BEHIND_MARKER,
  LearnDecisionNoteSchema,
  LeftBehindNoteSchema,
  learnDecisionNoteLines,
  leftBehindLines,
  occurrenceLines,
  RoughCountNoteSchema,
  roughCountNoteLines,
  ShapeNoteSchema,
  SliceCardNoteSchema,
  shapeNoteLines,
  sliceCardNoteLines,
  stageIndex,
  TOIL_OCCURRENCES_MARKER,
  ToilOccurrencesNoteSchema,
} from '@rangefinder-dev/core';
import type {
  AgentDispatch,
  AgentRuntime,
  Clock,
  Deployments,
  Documents,
  FlagService,
  Flags,
  Identity,
  Notifier,
  Observability,
  PersonCredential,
  ReleaseRecords,
  Releases,
  SessionHooks,
  SignIn,
  SourceControl,
  Tracker,
  TrackerAuthoring,
  TrackerMoves,
  TrackerWriter,
} from '@rangefinder-dev/ports';
import {
  type AdapterKind,
  type GithubUserAuth,
  NoteKeyError,
  NoteSigner,
  type NoteSigningConfig,
  noopTelemetry,
  noteAttribution,
  plainText,
  structuredNoteText,
  type Telemetry,
  tenantConsole,
} from '@rangefinder-dev/ports';
import { SPEC_MARKER, specNotes, withSpecifiedExamples } from '@rangefinder-dev/specify';
import { groupsOfInterest } from './admins.js';
import { ConfigError, type RangefinderConfig } from './config.js';
import { FixVersionDeployments } from './fix-version-deployments.js';
import type { OutboundControls } from './limits.js';
import { LocalIdentity } from './local-identity.js';
import { movesOf } from './moves.js';
import { NoTracker } from './no-tracker.js';
import type { PlatformAdminConfig } from './platform-config.js';
import { releaseSettings } from './release.js';
import type { EnabledSignup } from './signup-config.js';
import { adapterKindOf, DEFAULT_PROPAGATE_TO, measuredOutbound } from './telemetry.js';
import type { Tenant } from './tenant.js';
import { UnconfiguredAgent } from './unconfigured-agent.js';
import { UnconfiguredDispatch } from './unconfigured-dispatch.js';

export interface Deps {
  config: RangefinderConfig;
  tracker: Tracker;
  /** Null unless writing to the tracker is switched on. Without it there is no code path that writes. */
  trackerWriter: TrackerWriter | null;
  /**
   * Null (or absent) unless `tracker.moves.enabled` is set in the config file. It holds no
   * credential: every move is given the credential of the person who asked for it.
   */
  trackerMoves?: TrackerMoves | null;
  /**
   * Null (or absent) unless `tracker.authoring.enabled` is set (with moves on). Like moves it holds
   * no credential: each act is given the credential of the person who asked for it.
   */
  trackerAuthoring?: TrackerAuthoring | null;
  /**
   * Null (or absent) unless `sourceControl.userAuth` is set: signing a person in through the GitHub
   * App. It holds the app's client secret and no person's token.
   */
  githubUserAuth?: GithubUserAuth | null;
  /**
   * The account the config names for the tracker, as a credential a move may use. Only ever set
   * for one person on their own machine (`tracker.moves.useConfiguredAccount` with local
   * identity); null on every shared server, whatever the config says.
   */
  configuredAccount?: PersonCredential | null;
  identity: Identity;
  /**
   * Null (or absent) unless `identity.kind` is oidc: Rangefinder then signs people in itself, and
   * this is the part that does it. It is the same object as `identity`.
   */
  signIn?: SignIn | null;
  clock: Clock;
  /**
   * Null when no agent is configured: checks then run their rules only. An agent that is configured
   * but cannot be built (its key is not set) is an UnconfiguredAgent, which never answers.
   */
  agent: AgentRuntime | null;
  /**
   * Where a hand-off to the cloud goes. Null (or absent) unless `handoff.cloud.enabled` is set.
   * Like `agent`, one whose token is not set is an UnconfiguredDispatch, which never answers.
   */
  cloudDispatch?: AgentDispatch | null;
  /**
   * A different model for the second check of a high-tier change (`review.disprove.highTierAgent`).
   * Left out unless the config names one. Like `agent`, one that cannot be built never answers.
   */
  disproveAgentAtHigh?: AgentRuntime | null;
  /** Null when no source control is configured: views that need it say so and show nothing. */
  sourceControl: SourceControl | null;
  /** Null when nowhere is configured to post to. */
  notifier: Notifier | null;
  /**
   * The releases the tracker names and the tickets carrying them. Null (or absent) unless
   * `modules.release` is on and there is a tracker to ask.
   */
  releases?: Releases | null;
  /**
   * Releases as issues of their own (the book's release: a named decision behind one flag), where
   * the tracker has them. Null (or absent) unless `modules.release` is on and there is a tracker
   * to ask. With no issue type set it is still there, and says so when asked.
   */
  releaseRecords?: ReleaseRecords | null;
  /** Where the state of a slice's flag comes from. Null (or absent) unless `modules.release` is on. */
  flags?: Flags | null;
  /**
   * Where the state of a RELEASE's flag comes from: a person's record on the release's own issue,
   * where the tracker keeps notes on one. Null (or absent) unless `modules.release` is on.
   */
  releaseFlags?: Flags | null;
  /** Null (or absent) unless `documents` is set in the config file: no link to a page is then read. */
  documents?: Documents | null;
  /**
   * Where flags are switched, read beside what people recorded. Null (or absent) unless
   * `flagService` is set: only the record is then shown. Read-only, whatever the adapter.
   */
  flagService?: FlagService | null;
  /**
   * Where deployments to production come from, for the DORA measures, what changed and the
   * deployment board. Deployments read from GitHub or GitLab where the config has a `deployments`
   * section (they say what they were read from: `source`); else the tracker's released fix versions
   * where `release.deploymentMeaning` is deployment (a person's record); else absent, and every
   * DORA measure says n/a and what it would need.
   */
  deployments?: Deployments | null;
  /**
   * Where alerts and measures are read from, for the first diagnosis. Null (or absent) unless
   * `observability` is set in the config. Read only.
   */
  observability?: Observability | null;
}

export type Env = Record<string, string | undefined>;

/**
 * The one place that knows which adapters are in use.
 * Secrets come from the environment, by the names the config gives; they are never in the config itself.
 */
export function compose(
  config: RangefinderConfig,
  env: Env = process.env,
  options: ComposeOptions = {},
): Deps {
  // The sample is dated from the clock given, where one is: never from another clock beside it.
  const today = options.today ?? options.clock;
  // Calls to each connected system are counted and timed where telemetry is on (see telemetry.ts).
  const telemetry = options.telemetry ?? noopTelemetry;
  const propagateTo = options.propagateTo ?? DEFAULT_PROPAGATE_TO;
  const kindOf = adapterKindOf;
  const through = (kind: AdapterKind) => measuredOutbound(kind, options.outbound, telemetry, propagateTo);
  const outbound = through(kindOf(config.tracker.kind));
  const {
    tracker,
    trackerWriter,
    trackerMoves,
    trackerAuthoring,
    configuredAccount,
    releases,
    releaseRecords,
    flags,
    releaseFlags,
    deployments,
  } = makeTracker(config, env, today, outbound);
  return {
    config,
    tracker,
    trackerWriter,
    trackerMoves,
    trackerAuthoring,
    configuredAccount,
    // Only where the module is on: with it off these are not there at all, as before.
    ...(config.modules.release === true ? { releases, releaseRecords, flags, releaseFlags } : {}),
    // Read from a service where the config says so, and then in place of the fix versions' dates:
    // the reports say which (`source`). Otherwise as before.
    ...(() => {
      const read = makeDeployments(config, env, through('deployments'));
      const chosen = read ?? (config.modules.release === true ? deployments : null);
      return chosen ? { deployments: chosen } : {};
    })(),
    agent: makeAgent(config, env, 'agent', through('agent')),
    // Only where the config switches it on: with it off this is not there at all, as before.
    ...(config.handoff?.cloud?.enabled === true
      ? { cloudDispatch: makeCloudDispatch(config, env, through('dispatch')) }
      : {}),
    // Only where the config names one: a different model for the second check of a high-tier change.
    ...(config.review.disprove.highTierAgent
      ? {
          disproveAgentAtHigh: makeAgent(
            { ...config, agent: config.review.disprove.highTierAgent },
            env,
            'review.disprove.highTierAgent',
            through('agent'),
          ),
        }
      : {}),
    sourceControl: makeSourceControl(config, env, through(kindOf(config.sourceControl.kind))),
    githubUserAuth: makeGithubUserAuth(config, env, through('github')),
    notifier: makeNotifier(config, env, through('notifier')),
    documents: makeDocuments(config, env, through('confluence')),
    // Only where the config names one: with none this is not there at all, as before.
    ...(config.observability
      ? { observability: makeObservability(config, env, through('observability')) }
      : {}),
    flagService: makeFlagService(config, env, through('flags')),
    ...makeIdentity(
      config,
      env,
      options.tenant,
      options.carryOverUntil,
      through('identity'),
      options.platformSignIn,
      options.sessions,
    ),
    clock: options.clock ?? { now: () => new Date() },
  };
}

/** What compose may be given beside the config and the environment. */
export interface ComposeOptions {
  /** The clock in use, and the one the sample data is dated from. Left out: the real one. */
  clock?: Clock;
  /** Only what "today" is for the sample data, where the clock in use is left as it is. */
  today?: Clock;
  /** The tenant this composition is for (see tenant.ts). Left out: the default tenant, as before. */
  tenant?: string;
  /** Until when (ms since the epoch) the sign-in cookie of before this was a tenant is still accepted. See OidcSignInOptions. */
  carryOverUntil?: number;
  /** Budgets and network controls for this tenant's outbound calls (see limits.ts). Left out: none. */
  outbound?: OutboundControls;
  /** Where this tenant's metrics, traces and logs go (docs/telemetry.md). Left out: nowhere, and nothing is measured. */
  telemetry?: Telemetry;
  /** The adapter kinds a `traceparent` is sent to. Default: dispatch. */
  propagateTo?: readonly AdapterKind[];
  /** Where people's sessions are kept on the server (the store's). Left out: the cookie alone is the session. */
  sessions?: SessionHooks;
  /** The sign-in of a tenant whose `identity.kind` is platform: made by the deployment, which holds its secret. */
  platformSignIn?: { identity: Identity; signIn: SignIn | null };
}

/** The tracker and its writer alone: also what is rebuilt when a tracker setting is changed in the app. */
export function makeTracker(
  config: RangefinderConfig,
  env: Env,
  /** What "today" is for the sample data. Left out: the real clock. */
  today?: Clock,
  /** Budgets and the deny list for this tenant's calls to the tracker (see limits.ts). Left out: none. */
  outbound?: OutboundControls,
): {
  tracker: Tracker;
  trackerWriter: TrackerWriter | null;
  trackerMoves: TrackerMoves | null;
  trackerAuthoring: TrackerAuthoring | null;
  configuredAccount: PersonCredential | null;
  releases: Releases | null;
  releaseRecords: ReleaseRecords | null;
  flags: Flags | null;
  releaseFlags: Flags | null;
  /** The released fix versions as deployments, for the DORA measures: only where a fix version means a deployment. */
  deployments: Deployments | null;
} {
  const made = makeTrackerAlone(config, env, today, outbound);
  if (config.modules.release !== true) {
    return {
      ...made,
      releases: null,
      releaseRecords: null,
      flags: null,
      releaseFlags: null,
      deployments: null,
    };
  }
  // The one adapter there is: a person's record on the slice, kept through the same tracker and
  // its writer. A flag service would be another case here, and nothing else would change.
  return {
    ...made,
    flags: new RecordedFlags(made.tracker, made.trackerWriter),
    releaseFlags: made.releaseRecords ? releaseFlagsOver(made.tracker, made.trackerWriter) : null,
    deployments:
      made.releases && releaseSettings(config).deploymentMeaning === 'deployment'
        ? new FixVersionDeployments(made.releases)
        : null,
  };
}

function makeTrackerAlone(
  config: RangefinderConfig,
  env: Env,
  today?: Clock,
  outbound?: OutboundControls,
): {
  tracker: Tracker;
  trackerWriter: TrackerWriter | null;
  trackerMoves: TrackerMoves | null;
  trackerAuthoring: TrackerAuthoring | null;
  configuredAccount: PersonCredential | null;
  releases: Releases | null;
  releaseRecords: ReleaseRecords | null;
} {
  const made = makeBareTracker(config, env, today, outbound);
  // With the Specify module on, a slice is read with the examples of its specification where it
  // has one. With it off the tracker is handed on untouched, exactly as it always was.
  return config.modules.specify === true && config.tracker.kind !== 'none'
    ? { ...made, tracker: withSpecifiedExamples(made.tracker) }
    : made;
}

/** The sample data's one specification, as the note it is kept as, for a demo to open on. */
function sampleSpecificationNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const slice = seed.slices.find((s) => s.key === SAMPLE_SPECIFIED_SLICE);
  if (!slice) return [];
  // Small enough for one note, always: were it not, the demo would simply open without it.
  const { single } = specNotes(sampleSpecification(slice, today), null);
  if (single === null) return [];
  const attribution = noteAttribution({ id: 'sample', name: 'Priya Nair', email: 'priya@example.com' });
  return [{ sliceKey: slice.key, marker: SPEC_MARKER, text: plainText(single), attribution }];
}

/**
 * The sample data's shape notes: the specified slice has a design and a solution design and names
 * its designer and technical lead; the slice being shaped names both and has a design so far;
 * and the claims feature links its journey and one decision record. Every address is invented
 * and under example.com: nothing reads one. Invented, like the rest.
 */
function sampleShapeNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const at = new Date(today.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();
  const by = 'Priya Nair';
  const attribution = noteAttribution({ id: 'sample', name: by, email: 'priya@example.com' });
  const notes: Array<{ sliceKey: string; marker: string; text: string; attribution: string }> = [];
  const slice = (key: string, held: Record<string, unknown>) => {
    if (!seed.slices.some((s) => s.key === key)) return;
    const note = ShapeNoteSchema.parse({ version: 1, sliceKey: key, ...held, by, at });
    const words = shapeNoteLines(note);
    notes.push({
      sliceKey: key,
      marker: 'shape',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  };
  slice(SAMPLE_SPECIFIED_SLICE, {
    design: {
      url: 'https://design.example.com/claims/receipt-photo',
      label: 'Receipt photo screens',
      by,
      at,
    },
    solutionDesign: {
      url: 'https://wiki.example.com/claims/photo-upload',
      label: 'Photo upload, solution design',
      by,
      at,
    },
    designer: 'Dee Okafor',
    technicalLead: 'Raj Patel',
  });
  slice('RENEW-3', {
    design: { url: 'https://design.example.com/renew/price-change', label: 'Price change screens', by, at },
    designer: 'Dee Okafor',
    technicalLead: 'Sam Reyes',
  });
  const feature = seed.features.find((f) => f.key === 'CLAIM');
  if (feature) {
    const note = FeatureShapeNoteSchema.parse({
      version: 1,
      featureKey: feature.key,
      journey: { url: 'https://wiki.example.com/claims/journey', label: 'Make a claim: the journey', by, at },
      decisionRecords: [
        {
          url: 'https://wiki.example.com/claims/adr-7',
          label: 'ADR 7: every claim in the pilot is assessed by a person',
          by,
          at,
        },
      ],
      by,
      at,
    });
    const words = featureShapeNoteLines(note);
    notes.push({
      sliceKey: feature.key,
      marker: 'feature-shape',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
    // What is recorded of that decision record: the day it was decided, and its decision in one
    // line. A note of its own kind beside the shape note. No link here has a check recorded.
    const facts = DecisionFactsNoteSchema.parse({
      version: 1,
      featureKey: feature.key,
      facts: [
        {
          url: 'https://wiki.example.com/claims/adr-7',
          decidedOn: new Date(today.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
          decision: 'Every claim in the pilot is assessed by a person before it is paid.',
          by,
          at,
        },
      ],
      by,
      at,
    });
    const factWords = decisionFactsNoteLines(facts);
    notes.push({
      sliceKey: feature.key,
      marker: DECISION_FACTS_MARKER,
      text: structuredNoteText(factWords.summary, facts, factWords.more),
      attribution,
    });
  }
  return notes;
}

/** The slice of the sample data that says why it is where it is in the order. */
const SAMPLE_POSITIONED_SLICE = 'CLAIM-3';

/**
 * The sample data's one "why this position": a note on a slice saying why it is ahead of what
 * follows, with the slice that is just below it in the sample's own order. Invented, like the rest.
 */
function samplePositionWhyNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const slice = seed.slices.find((s) => s.key === SAMPLE_POSITIONED_SLICE);
  if (!slice || (slice.rank ?? null) === null) return [];
  const below = seed.slices
    .filter((s) => (s.rank ?? null) !== null && s.owningTeam === slice.owningTeam)
    .filter((s) => s.stage !== 'released' && s.stage !== 'closed')
    .sort((a, b) => compareRank(a.rank ?? null, b.rank ?? null) || (a.key < b.key ? -1 : 1));
  const above = below[below.findIndex((s) => s.key === slice.key) + 1]?.key ?? null;
  const why =
    'The status screen is what the pilot group asked for first, and the photo slice cannot be shown without it.';
  const attribution = noteAttribution({ id: 'sample', name: 'Priya Nair', email: 'priya@example.com' });
  return [
    {
      sliceKey: slice.key,
      marker: 'position-why',
      text: structuredNoteText(`Why ${slice.key} is ahead of what follows: ${why}`, {
        version: 1,
        sliceKey: slice.key,
        why,
        by: 'Priya Nair',
        // Written three days before whatever "today" is, so a demo reads the same on any date.
        at: new Date(today.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        above,
      }),
      attribution,
    },
  ];
}

/**
 * The sample data's Learn notes, only where the release module is on: a released slice whose
 * review date has passed with nothing decided (QUOTE-1), a slice closed on a recorded decision
 * (QUOTE-7), and a released slice with neither (QUOTE-6, which so has no note here). Dated from
 * whatever "today" is, so a demo reads the same on any date. Invented, like the rest.
 */
function sampleLearnNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const day = (ago: number) => new Date(today.getTime() - ago * 24 * 60 * 60 * 1000).toISOString();
  const attribution = noteAttribution({ id: 'sample', name: 'Priya Nair', email: 'priya@example.com' });
  const notes: Array<{ sliceKey: string; marker: string; text: string; attribution: string }> = [];
  const has = (key: string) => seed.slices.some((slice) => slice.key === key);
  const expectation = (key: string, held: Record<string, unknown>) => {
    if (!has(key)) return;
    const note = ExpectationNoteSchema.parse({ version: 1, sliceKey: key, by: 'Priya Nair', ...held });
    const words = expectationNoteLines(note);
    notes.push({
      sliceKey: key,
      marker: 'learn-expectation',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  };
  expectation('QUOTE-1', {
    lines: [
      {
        expect: 'People who start a quote finish it and pay by card.',
        number: '4 in 10 quotes started',
        measuredIn: 'Sales funnel report',
      },
      { expect: 'Fewer calls asking for a quote by phone.' },
    ],
    reviewOn: day(7).slice(0, 10),
    at: day(24),
  });
  const seen = 'Fewer people leave at the email question.';
  expectation('QUOTE-7', {
    lines: [{ expect: seen, number: 'Half as many', measuredIn: 'Sales funnel report' }],
    reviewOn: day(12).slice(0, 10),
    at: day(30),
  });
  if (has('QUOTE-7')) {
    const note = LearnDecisionNoteSchema.parse({
      version: 1,
      sliceKey: 'QUOTE-7',
      decisions: [
        {
          decision: 'continue',
          why: 'Showing the price first kept people in the form, as we hoped.',
          seen: [{ expect: seen, result: 'met', line: 'Down from 31% to 14% in two weeks.' }],
          by: 'Priya Nair',
          at: day(11),
        },
      ],
    });
    const words = learnDecisionNoteLines(note);
    notes.push({
      sliceKey: 'QUOTE-7',
      marker: 'learn-decision',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  }
  return notes;
}

/**
 * Operate's sample notes: the incident OPS-2, closed, left a test and an alert behind, recorded
 * in the hours after it closed. OPS-3, closed, has nothing recorded, and OPS-1 is still open.
 * Every address is invented. Invented, like the rest.
 */
function sampleOperateNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const notes: Array<{ sliceKey: string; marker: string; text: string; attribution: string }> = [];
  // The two toil items have happened again, the first more often and more lately than the second.
  const ago = (days: number): string =>
    new Date(today.getTime() - days * 24 * 3600_000 - 3600_000).toISOString();
  const happened: Array<[string, Array<[number, string?]>]> = [
    ['TOIL-1', [[70], [45, 'Stuck after the weekly deploy.'], [20], [9, 'Stuck again after a deploy.'], [2]]],
    ['TOIL-2', [[60, 'The supplier file arrived late.'], [12]]],
  ];
  for (const [key, days] of happened) {
    if (!seed.toil?.some((item) => item.key === key)) continue;
    const held = ToilOccurrencesNoteSchema.parse({
      v: 1,
      item: key,
      earlier: 0,
      occurrences: days.map(([before, note]) => ({
        at: ago(before),
        ...(note === undefined ? {} : { note }),
        by: 'Sam Okoro',
        email: 'sam@example.com',
      })),
    });
    const words = occurrenceLines(held);
    notes.push({
      sliceKey: key,
      marker: TOIL_OCCURRENCES_MARKER,
      text: structuredNoteText(words.summary, held, words.more),
      attribution: noteAttribution({ id: 'sample', name: 'Sam Okoro', email: 'sam@example.com' }),
    });
  }
  const closed = seed.incidents?.find((one) => one.key === 'OPS-2')?.closedAt;
  if (closed != null) {
    const after = (hours: number): string => new Date(Date.parse(closed) + hours * 3600_000).toISOString();
    const left = LeftBehindNoteSchema.parse({
      v: 1,
      incident: 'OPS-2',
      entries: [
        {
          kind: 'test',
          value: 'https://github.example.com/insurer/claims-service/pull/31',
          by: 'Priya Nair',
          email: 'priya@example.com',
          at: after(3),
        },
        {
          kind: 'alert',
          value: 'Receipt upload failures over 5% for 5 minutes',
          by: 'Sam Okoro',
          email: 'sam@example.com',
          at: after(22),
        },
      ],
    });
    const words = leftBehindLines(left);
    notes.push({
      sliceKey: 'OPS-2',
      marker: LEFT_BEHIND_MARKER,
      text: structuredNoteText(words.summary, left, words.more),
      attribution: noteAttribution({ id: 'sample', name: 'Sam Okoro', email: 'sam@example.com' }),
    });
  }
  return notes;
}

/**
 * The sample data's slicing notes, only where the reporting module is on (so that the roadmap
 * has forecasts to hold a needed-by point against): two slices in delivery with a slice card
 * and a needed-by point, one earlier than its forecast and one well after; a proposed slice
 * marked too big, with what was deferred; a rough count on the feature with no slices; and a
 * fund note on a feature. Dated from whatever "today" is. Invented, like the rest.
 */
function sampleSlicingNotes(seed: ReturnType<typeof sampleData>, today: Date) {
  const day = (ahead: number) => new Date(today.getTime() + ahead * 24 * 60 * 60 * 1000).toISOString();
  const attribution = noteAttribution({ id: 'sample', name: 'Priya Nair', email: 'priya@example.com' });
  const who = { by: 'Priya Nair', at: day(-5) };
  const notes: Array<{ sliceKey: string; marker: string; text: string; attribution: string }> = [];
  const card = (key: string, held: Record<string, unknown>) => {
    const note = SliceCardNoteSchema.parse({ version: 1, sliceKey: key, ...who, ...held });
    const words = sliceCardNoteLines(note);
    notes.push({
      sliceKey: key,
      marker: 'slice-card',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  };
  // The two slices furthest along: the ones Reporting forecasts first.
  const [first, second] = seed.slices
    .filter((slice) => isInDelivery(slice.stage) && slice.kind === undefined)
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || (a.key < b.key ? -1 : 1));
  if (first) {
    card(first.key, {
      tier: 'must-have',
      tierWhy: 'The pilot group cannot start without it.',
      // Three days on: sooner than any forecast, which works in whole weeks to come.
      neededBy: { name: 'Pilot start', date: day(3).slice(0, 10) },
      size: 'medium',
    });
  }
  if (second) {
    card(second.key, {
      tier: 'fast-follow',
      neededBy: { name: 'Public launch', date: day(200).slice(0, 10) },
      size: 'small',
    });
  }
  if (seed.slices.some((slice) => slice.key === 'END-1')) {
    card('END-1', {
      tier: 'nice-to-have',
      size: 'too-big',
      deferred: [{ what: 'Refunds to a card that has since expired', to: 'END-2' }],
    });
  }
  const feature = (title: string) => seed.features.find((one) => one.title === title)?.key;
  const unsliced = feature('Pay monthly');
  if (unsliced !== undefined) {
    const note = RoughCountNoteSchema.parse({ version: 1, featureKey: unsliced, low: 4, high: 6, ...who });
    const words = roughCountNoteLines(note);
    notes.push({
      sliceKey: unsliced,
      marker: 'rough-count',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  }
  const funded = feature('Cancel a policy');
  if (funded !== undefined) {
    const note = FundNoteSchema.parse({
      version: 1,
      featureKey: funded,
      range: '6 to 10 weeks of one team',
      assumptions: [
        'Refunds go back to the card the policy was bought with.',
        'One team, with no other feature in its way.',
      ],
      stopConditions: [
        'Fewer than 1 in 5 cancellations are made online a month after the first slice is on.',
      ],
      ...who,
    });
    const words = fundNoteLines(note);
    notes.push({
      sliceKey: funded,
      marker: 'fund',
      text: structuredNoteText(words.summary, note, words.more),
      attribution,
    });
  }
  return notes;
}

function makeBareTracker(
  config: RangefinderConfig,
  env: Env,
  clock?: Clock,
  outbound?: OutboundControls,
): {
  tracker: Tracker;
  trackerWriter: TrackerWriter | null;
  trackerMoves: TrackerMoves | null;
  trackerAuthoring: TrackerAuthoring | null;
  configuredAccount: PersonCredential | null;
  releases: Releases | null;
  releaseRecords: ReleaseRecords | null;
} {
  const tracker = config.tracker;
  const release = config.modules.release === true ? releaseSettings(config) : null;
  const moves = movesOf(config);
  // Asked here as well as when the config is read: the account everyone shares is never a
  // credential for a move unless there is one person and the machine is theirs.
  const own = moves?.useConfiguredAccount === true && config.identity.kind === 'local';
  switch (tracker.kind) {
    case 'none':
      return {
        tracker: new NoTracker(),
        trackerWriter: null,
        trackerMoves: null,
        trackerAuthoring: null,
        configuredAccount: null,
        releases: null,
        releaseRecords: null,
      };
    case 'memory': {
      // From the clock compose was given, so that a world made with a fixed clock is dated by
      // it throughout; the real clock only where none was given.
      const today = clock ? clock.now() : new Date();
      // The book's release, with its proof and its flag, only where the release module is on.
      const seed = sampleData(today, {
        groupedSlice: tracker.groupedSlice === true,
        groupedNotes: tracker.groupedNotes ?? false,
        release: release !== null,
        // The sample plan, kept and approved, only where the plan module is on.
        plan: config.modules.plan === true,
      });
      if (config.modules.specify === true) {
        seed.notes = [
          ...(seed.notes ?? []),
          ...sampleSpecificationNotes(seed, today),
          ...sampleShapeNotes(seed, today),
        ];
      }
      seed.notes = [...(seed.notes ?? []), ...samplePositionWhyNotes(seed, today)];
      if (release !== null) seed.notes = [...seed.notes, ...sampleLearnNotes(seed, today)];
      // Slice cards, a rough count and a fund note, where the roadmap has forecasts beside them.
      if (config.modules.reporting === true) {
        seed.notes = [...seed.notes, ...sampleSlicingNotes(seed, today)];
      }
      // What one closed incident left behind, where Operate shows it.
      if (config.modules.operate === true) seed.notes = [...seed.notes, ...sampleOperateNotes(seed, today)];
      // Its own sense of "lately" and its stamps go by the clock the sample was dated from, not another.
      const memory = new InMemoryTracker(seed, clock ? { now: () => clock.now().getTime() } : {});
      return {
        tracker: memory,
        releases: release ? new InMemoryReleases(memory, { darkLabel: release.darkLabel }) : null,
        releaseRecords: release ? new InMemoryReleaseRecords(memory) : null,
        trackerWriter: new InMemoryTrackerWriter(memory),
        trackerMoves: moves && own ? new InMemoryTrackerMoves(memory) : null,
        // The sample data is authored only by the one local person, as it is moved, and only where the file says so.
        trackerAuthoring:
          moves && own && tracker.authoring?.enabled === true ? new InMemoryTrackerAuthoring(memory) : null,
        // The sample data has no accounts: this stands for "the one local person" and is sent nowhere.
        configuredAccount: moves && own ? { authorization: async () => 'Basic c2FtcGxlOmRhdGE=' } : null,
      };
    }
    case 'azure-boards': {
      const credentials = { token: secret(env, tracker.tokenEnv, 'tracker.tokenEnv') };
      // Every call goes through the tenant's guarded fetch where there is one.
      const signer = makeNoteSigner(tracker.noteSigning, env);
      const through = { ...(outbound ? { fetch: outbound.fetch } : {}), ...(signer ? { signer } : {}) };
      return {
        tracker: new AzureBoardsTracker(tracker, credentials, through),
        // Azure Boards has no release object here: a release is the state a work item reaches (docs/azure-boards.md).
        releases: null,
        releaseRecords: null,
        trackerWriter: tracker.writes.enabled
          ? new AzureBoardsTrackerWriter(tracker, credentials, through)
          : null,
        // Moving and authoring work are Jira only.
        trackerMoves: null,
        trackerAuthoring: null,
        configuredAccount: null,
      };
    }
    case 'jira-server': {
      const credentials = { token: secret(env, tracker.tokenEnv, 'tracker.tokenEnv') };
      // Every call goes through the tenant's guarded fetch where there is one.
      const signer = makeNoteSigner(tracker.noteSigning, env);
      const through = { ...(outbound ? { fetch: outbound.fetch } : {}), ...(signer ? { signer } : {}) };
      return {
        tracker: new JiraServerTracker(tracker, credentials, through),
        // Releases here are Jira Cloud's versions API; a release is the status an issue reaches (docs/jira-server.md).
        releases: null,
        releaseRecords: null,
        trackerWriter: tracker.writes.enabled
          ? new JiraServerTrackerWriter(tracker, credentials, through)
          : null,
        // Moving and authoring work are Jira Cloud only.
        trackerMoves: null,
        trackerAuthoring: null,
        configuredAccount: null,
      };
    }
    case 'jira': {
      const credentials = {
        email: secret(env, tracker.auth.emailEnv, 'tracker.auth.emailEnv'),
        token: secret(env, tracker.auth.tokenEnv, 'tracker.auth.tokenEnv'),
      };
      // With controls, every call to the site goes through the tenant's guarded fetch; without, the global one, as before.
      const signer = makeNoteSigner(tracker.noteSigning, env);
      const through = { ...(outbound ? { fetch: outbound.fetch } : {}), ...(signer ? { signer } : {}) };
      const reader = new JiraTracker(tracker, credentials, through);
      // One act on a slice at a time: a move and the writing of a note hold the same stories.
      const locks = new StoryLocks();
      return {
        tracker: reader,
        // The same site and the same account as the reader, and it only reads.
        releases: release
          ? new JiraReleases(tracker, credentials, { darkLabel: release.darkLabel, ...through })
          : null,
        releaseRecords: release ? new JiraReleaseRecords(tracker, credentials, through) : null,
        // With stories shown together, the writer learns which story a slice is kept on from the
        // reader's grouping, as moves do, and from nowhere else.
        trackerWriter: tracker.writes.enabled
          ? new JiraTrackerWriter(tracker, credentials, {
              ...through,
              ...(tracker.platformStories
                ? {
                    stories: {
                      groupings: (keys, options) => reader.storyGroupings(keys, options),
                      notes: (key) => reader.sliceNotes(key),
                      wrote: () => reader.forgetNotes(),
                      locks,
                    },
                  }
                : {}),
            })
          : null,
        // Given the reader's word on rank, the site's own names and ids as the reader reads
        // them, and which stories a slice is shown from, and nothing else: no credential is
        // passed to it.
        trackerMoves: moves
          ? new JiraMoves(tracker, {
              ...through,
              rank: () => reader.rankSource(),
              names: () => reader.names(),
              groupings: (keys, options) => reader.storyGroupings(keys, options),
              locks,
              ...(moves.oauth
                ? {
                    oauth: new AtlassianOAuthClient({
                      ...through,
                      clientId: moves.oauth.clientId,
                      ...(moves.oauth.cloudId ? { cloudId: moves.oauth.cloudId } : {}),
                      siteUrl: tracker.baseUrl,
                      clientSecret: secret(
                        env,
                        moves.oauth.clientSecretEnv,
                        'tracker.moves.oauth.clientSecretEnv',
                      ),
                      redirectUri:
                        moves.oauth.redirectUri ?? `${config.server.publicUrl}/api/connection/oauth/callback`,
                      extraScopes: moves.oauth.extraScopes,
                    }),
                  }
                : {}),
            })
          : null,
        // Given only the site's own names, as the reader reads them: no credential is passed to it.
        trackerAuthoring: moves
          ? jiraAuthoringOf(tracker, { ...through, names: () => reader.names() })
          : null,
        configuredAccount: moves && own ? apiTokenCredential(credentials.email, credentials.token) : null,
      };
    }
  }
}

export function makeSourceControl(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): SourceControl | null {
  const sourceControl = config.sourceControl;
  switch (sourceControl.kind) {
    case 'none':
      return null;
    case 'memory':
      // With the release module on, the sample has the merges and the tags its release reads.
      return new InMemorySourceControl(sampleSourceControl({ release: config.modules.release === true }));
    case 'github':
      // A ready-made token keeps the wording every other secret has.
      if (sourceControl.tokenEnv !== undefined) {
        return new GitHubSourceControl(
          sourceControl,
          { token: secret(env, sourceControl.tokenEnv, 'sourceControl.tokenEnv') },
          outbound ? { fetch: outbound.fetch } : {},
        );
      }
      try {
        return new GitHubSourceControl(
          sourceControl,
          readGitHubCredentials(sourceControl, env),
          outbound ? { fetch: outbound.fetch } : {},
        );
      } catch (error) {
        // The adapter's message names the variable and never the key.
        if (error instanceof GitHubConfigError) {
          throw new ConfigError(`${error.message} (sourceControl.${error.setting})`);
        }
        throw error;
      }
    case 'gitlab':
      // The token is sent as PRIVATE-TOKEN, through the tenant's guarded fetch where there is one.
      return new GitLabSourceControl(
        sourceControl,
        { token: secret(env, sourceControl.tokenEnv, 'sourceControl.tokenEnv') },
        outbound ? { fetch: outbound.fetch } : {},
      );
    case 'bitbucket':
      // A token is sent as a bearer token; with a username it is an app password, sent as basic authentication.
      return new BitbucketSourceControl(
        sourceControl,
        {
          token: secret(env, sourceControl.tokenEnv, 'sourceControl.tokenEnv'),
          ...(sourceControl.usernameEnv === null
            ? {}
            : { username: secret(env, sourceControl.usernameEnv, 'sourceControl.usernameEnv') }),
        },
        outbound ? { fetch: outbound.fetch } : {},
      );
    case 'azure-repos':
      // The personal access token is sent as the password of basic authentication, through the tenant's guarded fetch.
      return new AzureReposSourceControl(
        sourceControl,
        { token: secret(env, sourceControl.tokenEnv, 'sourceControl.tokenEnv') },
        outbound ? { fetch: outbound.fetch } : {},
      );
  }
}

export function makeDocuments(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): Documents | null {
  const documents = config.documents;
  if (!documents) return null;
  return new ConfluenceDocuments(
    documents,
    {
      email: secret(env, documents.emailEnv, 'documents.emailEnv'),
      token: secret(env, documents.tokenEnv, 'documents.tokenEnv'),
    },
    outbound ? { fetch: outbound.fetch } : {},
  );
}

export function makeFlagService(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): FlagService | null {
  const flagService = config.flagService;
  if (!flagService) return null;
  // The token is sent in a header, through the tenant's guarded fetch, to the one address given.
  return new LaunchDarklyFlags(
    flagService,
    secret(env, flagService.tokenEnv, 'flagService.tokenEnv'),
    outbound ? { fetch: outbound.fetch } : {},
  );
}

export function makeAgent(
  config: RangefinderConfig,
  env: Env,
  setting = 'agent',
  outbound?: OutboundControls,
): AgentRuntime | null {
  const made = makeAgentRaw(config, env, setting, outbound);
  return made && outbound ? outbound.wrapAgent(made) : made;
}

function makeAgentRaw(
  config: RangefinderConfig,
  env: Env,
  setting: string,
  outbound?: OutboundControls,
): AgentRuntime | null {
  const agent = config.agent;
  switch (agent.kind) {
    case 'none':
      return null;
    case 'command':
      return new CommandAgent(agent, env);
    case 'api':
      try {
        return ApiAgent.fromEnv(agent, env, outbound ? { fetch: outbound.fetch } : {});
      } catch (error) {
        // Not thrown on: a missing key must not stop what needs no model. The adapter's words name
        // the variable and never the key.
        if (error instanceof ApiAgentConfigError) {
          return new UnconfiguredAgent(
            `the environment variable ${error.variable} (${setting}.apiKeyEnv) ${error.problem}`,
          );
        }
        throw error;
      }
  }
}

function makeCloudDispatch(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): AgentDispatch | null {
  const cloud = config.handoff?.cloud;
  if (cloud?.enabled !== true) return null;
  try {
    return CloudAgentsDispatch.fromEnv(cloud, env, outbound ? { fetch: outbound.fetch } : {});
  } catch (error) {
    // Not thrown on: a missing token must not stop what needs no cloud. The words name the
    // variable and never its value.
    if (error instanceof CloudAgentsConfigError) {
      return new UnconfiguredDispatch(
        `the environment variable ${error.variable} (handoff.cloud.tokenEnv) ${error.problem}`,
      );
    }
    throw error;
  }
}

function makeGithubUserAuth(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): GithubUserAuth | null {
  const source = config.sourceControl;
  if (source.kind !== 'github' || source.userAuth === undefined) return null;
  return new GithubUserAuthClient({
    clientId: source.userAuth.clientId,
    clientSecret: secret(env, source.userAuth.clientSecretEnv, 'sourceControl.userAuth.clientSecretEnv'),
    redirectUri: source.userAuth.redirectUri ?? `${config.server.publicUrl}/api/connection/github/callback`,
    ...(outbound ? { fetch: outbound.fetch } : {}),
  });
}

/**
 * The signer for a tracker's notes: null unless the file names keys and signing is on (the app may
 * turn it on and off). A key that is named and not there, or too short to be one, stops the build with
 * words that name the variable and never what it holds.
 */
export function makeNoteSigner(
  signing: NoteSigningConfig | undefined,
  env: Env,
  setting = 'tracker.noteSigning',
): NoteSigner | null {
  if (!signing?.enabled) return null;
  const read = (name: string, path: string): string => secret(env, name, `${setting}.${path}`);
  try {
    return new NoteSigner(
      { id: signing.keyId, secret: read(signing.keyEnv, 'keyEnv') },
      signing.previous.map((one, row) => ({
        id: one.id,
        secret: read(one.keyEnv, `previous.${row}.keyEnv`),
      })),
    );
  } catch (error) {
    if (error instanceof NoteKeyError) throw new ConfigError(`${error.message} (${setting})`);
    throw error;
  }
}

function secret(env: Env, name: string, setting: string): string {
  const value = env[name];
  if (!value) throw new ConfigError(`The environment variable ${name} (named by ${setting}) is not set.`);
  return value;
}

export function makeNotifier(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): Notifier | null {
  const options = outbound ? { fetch: outbound.fetch } : {};
  const notifier = config.notifier;
  if (notifier.kind === 'none') return null;
  try {
    return notifier.kind === 'teams'
      ? TeamsNotifier.fromEnv(notifier, env, options)
      : WebhookNotifier.fromEnv(notifier, env, options);
  } catch (error) {
    // The adapter's message names the variable and never the address, which is itself the secret.
    if (error instanceof WebhookConfigError || error instanceof TeamsConfigError) {
      throw new ConfigError(`${error.message} (notifier.urlEnv)`);
    }
    throw error;
  }
}

/**
 * Where alerts and measures are read from, or null where none is configured. Every request goes
 * through the tenant's guarded fetch where there is one. The queries are the config's, which the
 * app's `observability.queries` setting has already replaced where an admin set it.
 */
export function makeObservability(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): Observability | null {
  const observability = config.observability;
  if (!observability) return null;
  const options = outbound ? { fetch: outbound.fetch } : {};
  try {
    return observability.kind === 'grafana'
      ? GrafanaObservability.fromEnv(observability, env, options)
      : PrometheusObservability.fromEnv(observability, env, options);
  } catch (error) {
    // The adapter's message names the variable and never the token.
    if (error instanceof ObservabilityConfigError) {
      throw new ConfigError(`${error.message} (observability.${error.setting})`);
    }
    throw error;
  }
}

/**
 * Deployments read from the service the `deployments` section names, or null where it has none.
 * Read-only, and every request goes through the tenant's guarded fetch where there is one.
 */
export function makeDeployments(
  config: RangefinderConfig,
  env: Env,
  outbound?: OutboundControls,
): Deployments | null {
  const section = config.deployments;
  if (!section) return null;
  const options = outbound ? { fetch: outbound.fetch } : {};
  try {
    return section.kind === 'gitlab'
      ? GitLabDeployments.fromEnv(section, env, options)
      : GitHubDeployments.fromEnv(section, env, options);
  } catch (error) {
    // The adapter's message names the variable and never the token.
    if (error instanceof DeploymentsConfigError) {
      throw new ConfigError(`${error.message} (deployments.${error.setting})`);
    }
    throw error;
  }
}

function makeIdentity(
  config: RangefinderConfig,
  env: Env,
  tenant?: string,
  carryOverUntil?: number,
  outbound?: OutboundControls,
  platformSignIn?: { identity: Identity; signIn: SignIn | null },
  sessions?: SessionHooks,
): { identity: Identity; signIn: SignIn | null } {
  const identity = config.identity;
  // The sign-in key fetches (and the provider's token and user-info calls) use the tenant's guarded fetch.
  const through = outbound ? { fetch: outbound.fetch } : {};
  const keepGroups = groupsOfInterest(config);
  switch (identity.kind) {
    case 'local':
      return { identity: new LocalIdentity(identity.user), signIn: null };
    case 'platform':
      // Made by the deployment that serves sign-up (it holds the secret that signs the hand-off); a config file alone cannot have one.
      if (!platformSignIn) {
        throw new ConfigError(
          'identity.kind platform is for a tenant of a platform deployment that offers sign-up (signup in the platform file): a single config file cannot use it.',
        );
      }
      return platformSignIn;
    case 'trusted-proxy':
      // Why someone was not signed in goes to the log as a short fixed phrase; tokens never do.
      return {
        identity: new TrustedProxyIdentity(identity, {
          ...through,
          logger: { warn: (message) => tenantConsole.warn(message) },
        }),
        signIn: null,
      };
    case 'aws-alb':
      return {
        identity: new AwsAlbIdentity(identity, {
          ...through,
          logger: { warn: (message) => tenantConsole.warn(message) },
          keepGroups,
        }),
        signIn: null,
      };
    case 'oidc': {
      try {
        const flow = new OidcSignIn(
          identity,
          {
            clientSecret: secret(env, identity.clientSecretEnv, 'identity.clientSecretEnv'),
            sessionSecret: secret(env, identity.sessionSecretEnv, 'identity.sessionSecretEnv'),
            redirectUri: identity.redirectUri ?? `${config.server.publicUrl}/auth/callback`,
          },
          {
            ...through,
            logger: { warn: (message) => tenantConsole.warn(message) },
            keepGroups,
            ...(tenant ? { tenant } : {}),
            ...(carryOverUntil !== undefined ? { carryOverUntil } : {}),
            ...(sessions ? { sessions } : {}),
          },
        );
        return { identity: flow, signIn: flow };
      } catch (error) {
        if (error instanceof OidcConfigError) throw new ConfigError(error.message);
        throw error;
      }
    }
  }
}

/** The cookie name and key of the platform admin's sign-in are a tenant's of this name, so no tenant's cookie is one here. */
export const PLATFORM_COOKIE_TENANT = 'platform';

/**
 * How platform admins are signed in: the platform file's own identity and secrets, apart from every
 * tenant's. Its cookies are named for "platform", which no tenant may be called.
 */
export function makePlatformIdentity(
  admin: Pick<PlatformAdminConfig, 'identity'>,
  env: Env,
): { identity: Identity; signIn: SignIn | null } {
  const identity = admin.identity;
  switch (identity.kind) {
    case 'trusted-proxy':
      return {
        identity: new TrustedProxyIdentity(identity, {
          logger: { warn: (message) => tenantConsole.warn(message) },
        }),
        signIn: null,
      };
    case 'aws-alb':
      return {
        identity: new AwsAlbIdentity(identity, {
          logger: { warn: (message) => tenantConsole.warn(message) },
        }),
        signIn: null,
      };
    case 'oidc': {
      try {
        const flow = new OidcSignIn(
          identity,
          {
            clientSecret: secret(env, identity.clientSecretEnv, 'platform.identity.clientSecretEnv'),
            sessionSecret: secret(env, identity.sessionSecretEnv, 'platform.identity.sessionSecretEnv'),
            redirectUri: identity.redirectUri ?? '',
          },
          {
            logger: { warn: (message) => tenantConsole.warn(message) },
            tenant: PLATFORM_COOKIE_TENANT,
          },
        );
        return { identity: flow, signIn: flow };
      } catch (error) {
        if (error instanceof OidcConfigError) throw new ConfigError(error.message);
        throw error;
      }
    }
  }
}

/** The cookie name and key of the sign-up host's own sign-in: no tenant may be called this. */
export const SIGNUP_COOKIE_TENANT = 'signup';

/**
 * How people are signed in on the public sign-up host: the platform's identity, the same provider
 * and client. With OIDC the callback is the one registered for that host (`signup.redirectUri`, or
 * `<scheme>://<host>/auth/callback`), and its cookies are its own. With a proxy in front it is the
 * same assertion, read on this host.
 */
export function makeSignupIdentity(
  admin: Pick<PlatformAdminConfig, 'identity'>,
  signup: Pick<EnabledSignup, 'host' | 'scheme' | 'redirectUri'>,
  env: Env,
): { identity: Identity; signIn: SignIn | null } {
  const identity = admin.identity;
  if (identity.kind !== 'oidc') return makePlatformIdentity(admin, env);
  try {
    const flow = new OidcSignIn(
      identity,
      {
        clientSecret: secret(env, identity.clientSecretEnv, 'platform.identity.clientSecretEnv'),
        sessionSecret: secret(env, identity.sessionSecretEnv, 'platform.identity.sessionSecretEnv'),
        redirectUri: signup.redirectUri ?? `${signup.scheme}://${signup.host}/auth/callback`,
      },
      { logger: { warn: (message) => tenantConsole.warn(message) }, tenant: SIGNUP_COOKIE_TENANT },
    );
    return { identity: flow, signIn: flow };
  } catch (error) {
    if (error instanceof OidcConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

/**
 * The two halves of the hand-off that signs the people of a sign-up tenant in: the token maker for
 * the public host, and the sign-in of each tenant. Both hold the secret named by `signup.secretEnv`;
 * a tenant is never given the variable.
 */
export function makeSignupHandoff(
  signup: Pick<EnabledSignup, 'host' | 'scheme' | 'secretEnv'>,
  env: Env,
): {
  secret: string;
  handoff: PlatformHandoff;
  tenantSignIn(
    tenant: Tenant,
    members: () => { emails: readonly string[]; domains: readonly string[] },
    sessions?: () => SessionHooks | undefined,
  ): { identity: Identity; signIn: SignIn };
} {
  const key = secret(env, signup.secretEnv, 'signup.secretEnv');
  try {
    const handoff = new PlatformHandoff(key);
    return {
      secret: key,
      handoff,
      tenantSignIn: (tenant, members, sessions) => {
        const sessionHours =
          tenant.config.identity.kind === 'platform' ? tenant.config.identity.sessionHours : 8;
        const flow = new TenantPlatformSignIn({
          tenant: tenant.id,
          secret: key,
          signInUrl: `${signup.scheme}://${signup.host}/tenant-signin`,
          secure: signup.scheme === 'https',
          sessionHours,
          admins: () => tenant.config.admins,
          members,
          ...(sessions ? { sessions } : {}),
          logger: { warn: (message) => tenantConsole.warn(message) },
        });
        return { identity: flow, signIn: flow };
      },
    };
  } catch (error) {
    if (error instanceof PlatformSignInConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/** Refuses combinations that would let anyone on the network act as the local user. */
export function assertSafeToServe(config: RangefinderConfig): void {
  if (config.demo && config.tracker.kind !== 'memory') {
    throw new ConfigError(
      'Refusing to serve real tracker data in demo mode: demo switches safety checks off. Set demo to false.',
    );
  }
  if (config.identity.kind === 'local' && !config.demo && !LOOPBACK_HOSTS.has(config.server.host)) {
    throw new ConfigError(
      `Refusing to serve on ${config.server.host} with local identity: anyone who can reach it would act as ` +
        `${config.identity.user.name}. Bind to 127.0.0.1, or configure a real identity provider.`,
    );
  }
  // Handing work to an agent starts it on this machine, as whoever runs Rangefinder, in a worktree
  // of their checkouts: the same reasoning, said in the same way.
  if (config.handoff?.enabled === true) {
    const why: string[] = [];
    if (config.demo) {
      why.push(
        'demo is on, which switches safety checks off and answers to any host name. Set demo to false',
      );
    }
    if (config.identity.kind !== 'local') {
      why.push(
        'identity is not local, so every signed-in person could start an agent that runs as this deployment on its checkouts. Hand to agent is for one person on their own machine: set identity.kind to local',
      );
    }
    if (!LOOPBACK_HOSTS.has(config.server.host)) {
      why.push(
        `it would listen on ${config.server.host}, where other machines can reach it. Set server.host to 127.0.0.1`,
      );
    }
    if (why.length > 0) {
      throw new ConfigError(
        `Refusing to serve with handoff.enabled set: handing work to an agent starts your agent on this machine, as you, so it is only for your own machine. ${why
          .map((reason) => `${reason[0]?.toUpperCase()}${reason.slice(1)}.`)
          .join(' ')} Or set handoff.enabled to false.`,
      );
    }
  }
  // Handing work to the cloud starts nothing on this machine, so the loopback lock above is not
  // the one that fits it: what a person acts as is the organisation the token belongs to. What
  // keeps it safe is that the person who presses the button is signed in (a shared server has a
  // real identity, and local identity is already refused off loopback), and demo, which answers
  // to any host name and signs everyone in, is off.
  if (config.handoff?.cloud?.enabled === true && config.demo) {
    throw new ConfigError(
      'Refusing to serve with handoff.cloud.enabled set: demo is on, which switches safety checks off and answers to any host name, so anyone could spend the organisation’s cloud runs. Set demo to false. Or set handoff.cloud.enabled to false.',
    );
  }
  // Drafting starts an agent on this machine, as whoever runs Rangefinder, reading their checkouts.
  // That is only safe where the one person who can press the button is that same person: every
  // reason it is not is said, so a config is put right in one go.
  if (config.plan.draft !== undefined) {
    const why: string[] = [];
    if (config.demo) {
      why.push(
        'demo is on, which switches safety checks off and answers to any host name. Set demo to false',
      );
    }
    if (config.identity.kind !== 'local') {
      why.push(
        'identity is not local, so every signed-in person could start an agent that runs as this deployment and reads its files. Drafting is for one person on their own machine: set identity.kind to local',
      );
    }
    if (!LOOPBACK_HOSTS.has(config.server.host)) {
      why.push(
        `it would listen on ${config.server.host}, where other machines can reach it. Set server.host to 127.0.0.1`,
      );
    }
    if (why.length > 0) {
      throw new ConfigError(
        `Refusing to serve with plan.draft set: drafting a plan starts your agent on this machine, as you, so it is only for your own machine. ${why
          .map((reason) => `${reason[0]?.toUpperCase()}${reason.slice(1)}.`)
          .join(' ')} Or remove plan.draft, and the slice's page offers the context pack to copy instead.`,
      );
    }
  }
}
