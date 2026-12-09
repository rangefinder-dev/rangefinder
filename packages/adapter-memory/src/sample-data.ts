import {
  type Defect,
  type Evidence,
  emptyEvidence,
  type Feature,
  FLAG_NOTE_MARKER,
  type FlagStep,
  type Incident,
  makeExample,
  PlanSchema,
  PROOF_NOTE_MARKER,
  planHash,
  type ReleaseRecord,
  type ReleaseVersion,
  type Slice,
  type SliceEvidence,
  type StageHistory,
  type Task,
  type ToilItem,
} from '@rangefinder-dev/core';
import { type BookAutomation, structuredNoteText } from '@rangefinder-dev/ports';
import type { MemoryNote } from './memory-store.js';
import { historyOf, sampleHistory } from './sample-history.js';

/** The releases a seeded tracker knows, which tickets carry each, and which carry the dark label. */
export interface ReleaseSeed {
  versions: ReleaseVersion[];
  /** The keys of the tickets carrying each release, by the release's id. */
  tickets: Record<string, string[]>;
  /** The tickets that carry the dark label: merged, and inactive. */
  dark: string[];
}

export interface TrackerSeed {
  features: Feature[];
  slices: Slice[];
  tasks: Task[];
  /** Absent, the tracker has no defects. */
  defects?: Defect[];
  /** Absent, the tracker recognises no incident. */
  incidents?: Incident[];
  /** Absent, the tracker recognises no toil item. */
  toil?: ToilItem[];
  /** Absent, the tracker has no releases. */
  releases?: ReleaseSeed;
  /**
   * Releases as issues of their own, with the slices linked to them. Absent, the tracker has
   * none, and says the issue type is not set.
   */
  releaseRecords?: ReleaseRecord[];
  /**
   * For tests: which of the book's three automations this pretend tracker has. One left out
   * cannot be read, as none can in the sample data.
   */
  automations?: Partial<Record<BookAutomation, 'present' | 'missing'>>;
  /** Notes already on tickets when the tracker starts, as Rangefinder's writer would have left them. */
  notes?: MemoryNote[];
  /**
   * When slices and defects entered each stage, for the flow measures. It may know of work the
   * lists above no longer hold (slices released long ago). Absent, only where each ticket stands
   * now is known.
   */
  history?: StageHistory[];
  /**
   * For a seed with a slice shown from several stories, one for each platform: the title
   * prefixes that mean each platform and the repos each platform has, as `tracker.platformStories`
   * says them for a real tracker. Absent, the tracker has no platforms.
   */
  platforms?: Record<string, { prefixes: string[]; repos: string[] }>;
  /**
   * The tasks that were created from a plan before the tracker started: for each, the plan's
   * task id it was created for. Approving that plan again then finds them and creates nothing.
   */
  taskRefs?: Array<{ sliceKey: string; ref: string; key: string }>;
}

/**
 * The day the sample was written as of. Every time in it is so long before this moment: that is
 * what makes one slice stale and another fresh, one release recent and another not.
 */
export const SAMPLE_TODAY = Date.parse('2026-11-23T00:00:00.000Z');

/**
 * The running example from "More Waste, Less Speed": an insurer launching home contents
 * insurance through a new mobile app. Invented, so a demo carries nothing from a real team.
 *
 * Given `today`, every slice's time is moved to be as long before it as it was written before
 * SAMPLE_TODAY, so that a demo shows the same stale and recently released work whatever the real
 * date is. Without it (or with a date that is none) the times are as written, for tests.
 *
 * Each slice carries a rank, written the way Jira writes its own, and the ranks do not follow the
 * keys: the order of commitment on the Upstream board is then plainly not the order of the keys.
 */
export function sampleData(
  today?: Date,
  options: {
    groupedSlice?: boolean;
    groupedNotes?: boolean | 'retitled';
    release?: boolean;
    /** The kept and approved plan of CLAIM-1, with its three tiers: where the plan module is on. */
    plan?: boolean;
  } = {},
): TrackerSeed {
  const seed = writtenSample();
  seed.history = sampleHistory(SAMPLE_TODAY);
  if (options.plan === true) addSamplePlan(seed);
  if (options.groupedSlice === true) addGroupedSlice(seed);
  const moved = today === undefined ? Number.NaN : today.getTime() - SAMPLE_TODAY;
  // After the times are known: what is recorded in a note carries its own times.
  if (options.release === true) addReleaseSample(seed, Number.isNaN(moved) ? 0 : moved);
  // With both: two of the slice's three stories go out with the next release, one of them dark,
  // so that a release shows such a slice as one item and says which of its stories it holds.
  if (options.release === true && options.groupedSlice === true && seed.releases) {
    seed.releases.tickets['rel-2026-12']?.push('CLAIM-30', 'CLAIM-31');
    seed.releases.dark.push('CLAIM-31');
  }
  // After the release sample, which writes the notes of its own slices.
  if (options.groupedSlice === true && options.groupedNotes !== undefined && options.groupedNotes !== false) {
    addGroupedNotes(seed, options.groupedNotes === 'retitled');
  }
  if (Number.isNaN(moved) || moved === 0) return seed;
  for (const dated of [...seed.slices, ...(seed.defects ?? []), ...(seed.incidents ?? [])]) {
    if (dated.updatedAt !== null) {
      dated.updatedAt = new Date(Date.parse(dated.updatedAt) + moved).toISOString();
    }
  }
  for (const incident of seed.incidents ?? []) {
    if (incident.closedAt !== null) {
      incident.closedAt = new Date(Date.parse(incident.closedAt) + moved).toISOString();
    }
    if (incident.openedAt != null) {
      incident.openedAt = new Date(Date.parse(incident.openedAt) + moved).toISOString();
    }
  }
  const later = (at: string): string => new Date(Date.parse(at) + moved).toISOString();
  for (const item of seed.history ?? []) {
    for (const step of item.transitions) step.at = later(step.at);
    for (const [stage, at] of Object.entries(item.firstEntered ?? {})) {
      if (item.firstEntered && at !== undefined)
        item.firstEntered[stage as keyof typeof item.firstEntered] = later(at);
    }
  }
  return seed;
}

/**
 * One more slice, of the kind a tracker that shows one story per platform as one slice gives: it
 * is shown from three stories, each of them a task of it, and stands where the least advanced
 * stands. Only added when asked for, so that a demo can show such a slice being moved; the
 * sample is otherwise exactly what it was.
 */
function addGroupedSlice(seed: TrackerSeed): void {
  const title = 'See a claim change status as it happens';
  seed.slices.push({
    key: 'CLAIM-30',
    title,
    featureKey: 'CLAIM',
    stage: 'planning',
    intent: 'A policy holder watching a claim sees its status change without reloading, on every platform.',
    intentBlocks: [],
    examples: [
      makeExample(
        'CLAIM-30-E1',
        'a policy holder with a claim open on their screen',
        'the claim is approved',
        'the screen says so within a minute, without being reloaded',
      ),
    ],
    owningTeam: 'claims',
    updatedAt: '2026-11-20T02:00:00.000Z',
    blockers: [],
    url: null,
    rank: '0|i0002f:',
    grouped: { from: ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'] },
  });
  // Which repos are whose: a task of the slice's plan goes under the story of the platform that
  // has its repo. The claims service is no platform's, so a task for it has to be placed by hand.
  seed.platforms = {
    ios: { prefixes: ['[iOS]'], repos: ['insurer/ios-app'] },
    android: { prefixes: ['[And]'], repos: ['insurer/android-app'] },
    web: { prefixes: ['[Web]'], repos: ['insurer/web-app'] },
  };
  const story = { sliceKey: 'CLAIM-30', blockers: [], url: null };
  const ios = { platform: 'ios', repo: 'insurer/ios-app' };
  const android = { platform: 'android', repo: 'insurer/android-app' };
  seed.tasks.push(
    { ...story, ...ios, key: 'CLAIM-30', title: `[iOS] ${title}`, stage: 'ready' },
    { ...story, ...android, key: 'CLAIM-31', title: `[And] ${title}`, stage: 'ready' },
    // Ahead of the others: a move of the slice forward to a stage it has passed leaves it as it is.
    {
      ...story,
      key: 'CLAIM-32',
      title: `[Web] ${title}`,
      stage: 'in-review',
      repo: 'insurer/web-app',
      platform: 'web',
    },
    // Real sub-tasks, each under the story of the platform that has its repo.
    {
      ...story,
      ...ios,
      key: 'CLAIM-33',
      title: 'Redraw the claim screen',
      stage: 'ready',
      under: 'CLAIM-30',
    },
    {
      ...story,
      ...android,
      key: 'CLAIM-34',
      title: 'Redraw the claim screen',
      stage: 'backlog',
      under: 'CLAIM-31',
    },
  );
  // The slice as shown stands where its least advanced story stands; it started when the first did.
  const ago = (days: number): string => new Date(SAMPLE_TODAY - days * 24 * 60 * 60 * 1000).toISOString();
  seed.history?.push({
    ...historyOf(
      'CLAIM-30',
      'slice',
      'claims',
      [
        ['proposed', 14],
        ['committed', 9],
        ['planning', 4],
      ],
      SAMPLE_TODAY,
    ),
    firstEntered: {
      proposed: ago(14),
      committed: ago(9),
      planning: ago(5),
      'in-build': ago(3),
    },
  });
}

/**
 * Notes on the slice shown from several stories, as they stand after its stories have changed:
 * so that a demo shows what its page says then. Only added when asked for.
 *
 * The slice was first shown under CLAIM-29, a story that has since left scope: evidence recorded
 * then is on CLAIM-29 and is still read, because the flag record on CLAIM-30 names it. And two
 * of its stories hold a plan: an older one on CLAIM-30, which was approved, and a newer one on
 * CLAIM-31, which was not.
 */
/** The title the sample slice's stories had before a typo in it was put right. */
const TITLE_BEFORE = 'see a claim chnage status as it happens';

function addGroupedNotes(seed: TrackerSeed, retitled = false): void {
  const slice = seed.slices.find((one) => one.key === 'CLAIM-30');
  const example = slice?.examples[0];
  if (!slice || !example) return;
  const now = ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'];
  const then = ['CLAIM-29', ...now];
  const by = (name: string) => `Recorded by Rangefinder on behalf of ${name}.`;
  const plan = (approach: string, more: Array<{ id: string; title: string; repo: string }> = []) => {
    const made = PlanSchema.parse({
      version: 1,
      sliceKey: 'CLAIM-30',
      approach,
      examples: [{ id: example.id, hash: example.hash }],
      tasks: [
        {
          id: 'T1',
          title: 'Subscribe to status changes',
          repo: 'insurer/ios-app',
          changes: 'Listens for the change and redraws the claim.',
          examples: [example.id],
          mergesDark: true,
          touches: ['ui'],
        },
        ...more.map((task) => ({
          ...task,
          changes: 'Listens for the change and redraws the claim.',
          examples: [example.id],
          mergesDark: true,
          touches: ['ui'],
        })),
      ],
      flag: { name: 'claims.live-status', description: 'Hides live status until release.' },
    });
    return { text: JSON.stringify(made), hash: planHash(made) };
  };
  const older = plan('Poll the claim every thirty seconds on each platform.');
  // The plan shown: a task for each of two platforms, and one for a repo that is no platform's,
  // so that the page shows a task that has to be placed by hand or left.
  const newer = plan('One subscription on each platform, with polling as the fallback.', [
    { id: 'T2', title: 'Subscribe to status changes on Android', repo: 'insurer/android-app' },
    { id: 'T3', title: 'Publish a claim\u2019s status changes', repo: 'insurer/claims-service' },
  ]);
  // When each was written, a day apart: the order of the notes, and what a page says of when.
  const written = { n: Date.parse('2026-11-10T09:00:00.000Z') - 86_400_000 };
  const note = (
    sliceKey: string,
    marker: string,
    text: string,
    name: string,
    stories: { under: string; members: string[] },
  ): MemoryNote => {
    written.n += 86_400_000;
    return {
      sliceKey,
      marker,
      text,
      attribution: by(name),
      written: written.n,
      stories: {
        // `retitled`: every note was made before the typo in the title was put right.
        title: retitled ? TITLE_BEFORE : 'see a claim change status as it happens',
        ...stories,
        // And none of the stories has left: there is nothing but the title between them and the slice.
        ...(retitled ? { under: 'CLAIM-30', members: now } : {}),
      },
    };
  };
  seed.notes = [
    ...(seed.notes ?? []),
    note(
      'CLAIM-29',
      `${PROOF_NOTE_MARKER}:test`,
      structuredNoteText(`Proof for CLAIM-29 in test: results for 1 example.`, {
        version: 2,
        sliceKey: 'CLAIM-29',
        environment: 'test',
        entries: [
          {
            exampleId: example.id,
            exampleHash: example.hash,
            result: 'passed',
            kind: 'person',
            environment: 'test',
            flag: 'on',
            at: '2026-11-10T09:30:00.000Z',
            by: 'Priya Shah',
            note: 'Checked on the test build.',
          },
        ],
        system: [],
        history: [],
        runs: [],
      }),
      'Priya Shah',
      { under: 'CLAIM-29', members: then },
    ),
    note(
      'CLAIM-30',
      FLAG_NOTE_MARKER,
      structuredNoteText('Flag for CLAIM-29: recorded as off by Priya Shah on 2026-11-11.', {
        version: 1,
        sliceKey: 'CLAIM-29',
        steps: [
          {
            rung: 'off',
            audience: null,
            note: 'Merged dark on every platform.',
            rehearsed: null,
            rehearsalNote: '',
            advice: [],
            reason: null,
            at: '2026-11-11T10:00:00.000Z',
            by: 'Priya Shah',
          },
        ],
        dropped: 0,
      }),
      'Priya Shah',
      { under: 'CLAIM-29', members: then },
    ),
    note('CLAIM-30', 'plan', older.text, 'Ana Lima', { under: 'CLAIM-30', members: now }),
    note(
      'CLAIM-30',
      'plan-approval',
      `Plan ${older.hash} approved by Ana Lima on 2026-11-18.\nIf the plan changes, this approval no longer covers it.`,
      'Ana Lima',
      { under: 'CLAIM-30', members: now },
    ),
    note('CLAIM-31', 'plan', newer.text, 'Sam Okoro', { under: 'CLAIM-30', members: now }),
  ];
  if (retitled) {
    // The story that left is not part of that sample: its evidence is told as CLAIM-30's.
    for (const one of seed.notes) if (one.sliceKey === 'CLAIM-29') one.sliceKey = 'CLAIM-30';
    return;
  }
  // A story that was another slice's before it was given this title: its plan is not this slice's.
  const other = plan('Export every claim of the last year as one file.');
  seed.notes.push({
    sliceKey: 'CLAIM-32',
    marker: 'plan',
    text: other.text,
    attribution: by('Sam Okoro'),
    written: Date.parse('2026-10-20T09:00:00.000Z'),
    stories: { title: 'export claims', under: 'CLAIM-32', members: ['CLAIM-32'] },
  });
}

/**
 * The book's example of proof and release, added only when asked for (the release module's demo),
 * so the sample is otherwise exactly what it was.
 *
 * The first claims slice was built as four tasks that went to production dark on different
 * schedules: the data change and the endpoint with release 2026.10, the two apps with 2026.11.
 * Its flag was then switched on in steps: for testers, then for a pilot group. Release 2026.11
 * holds the three groups whoever assembles a release looks for: the claims slice, proved and
 * ready; work that is dark and safe to ship; and one slice that is neither, because its example
 * was reworded after it was proved.
 */
function addReleaseSample(seed: TrackerSeed, moved: number): void {
  const at = (iso: string): string => new Date(Date.parse(iso) + moved).toISOString();
  const day = (iso: string): string => at(`${iso}T12:00:00.000Z`).slice(0, 10);
  const slice = (key: string): Slice => {
    const found = seed.slices.find((one) => one.key === key);
    if (!found) throw new Error(`the sample has no slice ${key}`);
    return found;
  };

  // The claims slice is further along here: built, deployed dark, and being switched on.
  slice('CLAIM-1').stage = 'deployed';
  const told = seed.history?.findIndex((one) => one.key === 'CLAIM-1') ?? -1;
  if (seed.history && told >= 0) {
    // Its history goes with it. Written as of the sample's own day: the caller moves every time together.
    seed.history[told] = historyOf(
      'CLAIM-1',
      'slice',
      'claims',
      [
        ['proposed', 60],
        ['being-sliced', 55],
        ['committed', 48],
        ['planning', 30],
        ['in-build', 21],
        ['in-testing', 8],
        ['proved', 5],
        ['deployed', 3],
      ],
      SAMPLE_TODAY,
    );
  }
  for (const task of seed.tasks.filter((one) => one.sliceKey === 'CLAIM-1')) {
    task.stage = task.key === 'CLAIM-11' || task.key === 'CLAIM-12' ? 'released' : 'proved';
    task.blockers = [];
  }

  seed.releases = {
    versions: [
      {
        id: 'rel-2026-11',
        name: '2026.11',
        released: false,
        releaseDate: day('2026-11-28'),
        description: 'The pilot release.\ncompare: insurer/claims-service v2026.10...v2026.11',
      },
      { id: 'rel-2026-12', name: '2026.12', released: false, releaseDate: null, description: '' },
      { id: 'rel-2026-10', name: '2026.10', released: true, releaseDate: day('2026-11-02'), description: '' },
      { id: 'rel-2026-06', name: '2026.06', released: true, releaseDate: day('2026-06-15'), description: '' },
    ],
    tickets: {
      'rel-2026-11': [
        'CLAIM-1',
        'CLAIM-13',
        'CLAIM-14',
        'QUOTE-3',
        'QUOTE-31',
        'QUOTE-32',
        'CLAIM-6',
        'QUOTE-4',
        'QUOTE-41',
        'QUOTE-71',
        'CLAIM-72',
      ],
      'rel-2026-12': ['QUOTE-5', 'QUOTE-51', 'QUOTE-52'],
      'rel-2026-10': ['CLAIM-11', 'CLAIM-12', 'QUOTE-6', 'QUOTE-61'],
      'rel-2026-06': ['QUOTE-1', 'QUOTE-11'],
    },
    dark: ['CLAIM-11', 'CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'QUOTE-3', 'QUOTE-31', 'QUOTE-32', 'CLAIM-6'],
  };

  // The release these slices go out with: its own issue, holding two slices (CLAIM-1 went out in
  // two deployments, 2026.10 and 2026.11). Its state is the tracker's; its flag is recorded below.
  seed.releaseRecords = [
    {
      key: 'REL-1',
      name: 'Claims pilot',
      url: null,
      outcome:
        'Policy holders in the pilot can claim for one lost or damaged item with a photo of the receipt, and see where their claim is.',
      owner: 'Priya Nair',
      neededBy: day('2026-12-15'),
      sliceKeys: ['CLAIM-1', 'CLAIM-2'],
      status: 'In progress',
      done: false,
    },
  ];

  const note = (
    sliceKey: string,
    marker: string,
    words: string,
    value: Record<string, unknown>,
    by: string,
  ) => ({
    sliceKey,
    marker,
    text: structuredNoteText(words, value),
    attribution: `Recorded by Rangefinder on behalf of ${by}.`,
  });
  const step = (fields: Pick<FlagStep, 'rung' | 'at' | 'by' | 'note'> & Partial<FlagStep>): FlagStep => ({
    audience: null,
    rehearsed: null,
    rehearsalNote: '',
    advice: [],
    reason: null,
    ...fields,
  });
  const run = (
    example: { id: string; hash: string },
    environment: string,
    when: string,
    fields: Partial<Evidence> = {},
  ): Evidence => ({
    exampleId: example.id,
    exampleHash: example.hash,
    result: 'passed',
    kind: 'automated',
    environment,
    flag: 'on',
    at: at(when),
    commit: '5f3a9c1',
    tests: 2,
    ...fields,
  });
  const person = (
    example: { id: string; hash: string },
    when: string,
    by: string,
    words: string,
    fields: Partial<Evidence> = {},
  ): Evidence => ({
    exampleId: example.id,
    exampleHash: example.hash,
    result: 'passed',
    kind: 'person',
    environment: 'production',
    flag: 'on',
    at: at(when),
    by,
    note: words,
    ...fields,
  });

  const claim = slice('CLAIM-1');
  const [claim1, claim2] = claim.examples;
  if (!claim1 || !claim2) throw new Error('the sample claims slice has lost its examples');
  const claimProof: SliceEvidence = {
    ...emptyEvidence('CLAIM-1'),
    entries: [
      run(claim1, 'test', '2026-11-05T09:10:00.000Z'),
      run(claim2, 'test', '2026-11-05T09:10:00.000Z'),
      run(claim1, 'pre-production', '2026-11-07T14:30:00.000Z'),
      run(claim2, 'pre-production', '2026-11-07T14:30:00.000Z'),
      person(
        claim1,
        '2026-11-11T10:05:00.000Z',
        'Priya Nair',
        'Claimed for a kettle with a clear receipt; it reached the claims queue in under a minute.',
      ),
      person(
        claim2,
        '2026-11-11T10:20:00.000Z',
        'Priya Nair',
        'A blurred receipt was refused and I was asked to take it again. Nothing reached the queue.',
      ),
    ],
    system: [
      {
        environment: 'pre-production',
        flag: 'off',
        result: 'passed',
        kind: 'automated',
        at: at('2026-11-07T15:10:00.000Z'),
        commit: '5f3a9c1',
        tests: 416,
        failed: 0,
        skipped: 3,
      },
    ],
    runs: [
      {
        at: at('2026-11-07T14:30:00.000Z'),
        environment: 'pre-production',
        flag: 'on',
        commit: '5f3a9c1',
        tests: 418,
        tagged: 4,
        untagged: 414,
        failedUntagged: 0,
        skipped: 2,
        wholeSuite: true,
        unknown: [],
        oldWording: [],
      },
    ],
  };

  const discount = slice('QUOTE-4');
  const discount1 = discount.examples[0];
  if (!discount1) throw new Error('the sample discount slice has lost its example');
  // Evidence complete in production against the wording it had then; the example has been reworded since.
  const earlier = makeExample(discount1.id, discount1.given, discount1.when, 'the price is reduced');
  const discountProof: SliceEvidence = {
    ...emptyEvidence('QUOTE-4'),
    entries: [
      run(discount1, 'test', '2026-11-18T08:00:00.000Z', { commit: '9be2d07', tests: 1 }),
      person(
        earlier,
        '2026-11-12T16:40:00.000Z',
        'Priya Nair',
        'Code PILOT10 took ten per cent off at checkout.',
      ),
    ],
  };

  // Trust in the evidence, shown: a run that passed and has failed since, and a run and a person
  // who disagree. Neither is proved, whatever passed before.
  const saved = slice('QUOTE-5');
  const saved1 = saved.examples[0];
  if (!saved1) throw new Error('the sample saved-quote slice has lost its example');
  const savedProof: SliceEvidence = {
    ...emptyEvidence('QUOTE-5'),
    entries: [
      run(saved1, 'test', '2026-11-19T07:00:00.000Z', { commit: '3d81f20', tests: 1 }),
      run(saved1, 'pre-production', '2026-11-21T07:00:00.000Z', {
        commit: 'a4c09e7',
        tests: 1,
        result: 'failed',
        passedAt: at('2026-11-19T07:30:00.000Z'),
      }),
      run(saved1, 'production', '2026-11-21T08:00:00.000Z', {
        commit: 'a4c09e7',
        tests: 1,
        result: 'failed',
      }),
      person(
        saved1,
        '2026-11-21T11:15:00.000Z',
        'Priya Nair',
        'Saved a quote and found it again the next morning, on the phone I saved it from.',
      ),
    ],
  };

  const proofNotes = (evidence: SliceEvidence, by: string): MemoryNote[] => {
    const environments = [...new Set(evidence.entries.map((entry) => entry.environment))];
    return environments.map((environment) => {
      const of = <T extends { environment: string }>(list: T[]): T[] =>
        list.filter((one) => one.environment === environment);
      return note(
        evidence.sliceKey,
        `${PROOF_NOTE_MARKER}:${environment}`,
        `Proof for ${evidence.sliceKey} in ${environment}.`,
        {
          version: 2,
          sliceKey: evidence.sliceKey,
          environment,
          entries: of(evidence.entries),
          system: of(evidence.system),
          history: [],
          runs: of(evidence.runs),
        },
        by,
      );
    });
  };
  const flagNote = (sliceKey: string, steps: FlagStep[]): MemoryNote =>
    note(
      sliceKey,
      FLAG_NOTE_MARKER,
      `Flag for ${sliceKey}.`,
      { version: 1, sliceKey, steps, dropped: 0 },
      'Tom Okafor',
    );

  seed.notes = [
    ...(seed.notes ?? []),
    ...proofNotes(claimProof, 'Priya Nair'),
    ...proofNotes(discountProof, 'Priya Nair'),
    ...proofNotes(savedProof, 'Priya Nair'),
    flagNote('CLAIM-1', [
      step({
        rung: 'off',
        at: at('2026-11-03T08:00:00.000Z'),
        by: 'Tom Okafor',
        note: 'Deployed dark with release 2026.10.',
      }),
      step({
        rung: 'testers',
        at: at('2026-11-10T09:00:00.000Z'),
        by: 'Tom Okafor',
        note: 'On for the test team in production.',
      }),
      step({
        rung: 'group',
        audience: 'Pilot: 200 policy holders in the north-west',
        at: at('2026-11-17T09:30:00.000Z'),
        by: 'Tom Okafor',
        note: 'The claims team is watching the queue.',
        rehearsed: true,
        rehearsalNote: 'Turned off in pre-production on 14 November; claims already in the queue were kept.',
      }),
    ]),
    flagNote('QUOTE-3', [
      step({
        rung: 'off',
        at: at('2026-11-19T08:00:00.000Z'),
        by: 'Tom Okafor',
        note: 'Both apps are in the stores with the breakdown screen switched off.',
      }),
    ]),
    // The photo slice is still being built: its endpoint went out dark, with the flag off.
    flagNote('CLAIM-3', [
      step({
        rung: 'off',
        at: at('2026-11-20T08:00:00.000Z'),
        by: 'Tom Okafor',
        note: 'The attach-a-photo endpoint is deployed and switched off.',
      }),
    ]),
  ];
}

/** The tier each task of the sample slice CLAIM-1 was created with: one high, one medium, two low. */
const SAMPLE_TASK_TIERS = {
  'CLAIM-11': 'high',
  'CLAIM-12': 'medium',
  'CLAIM-13': 'low',
  'CLAIM-14': 'low',
} as const;

/** Who was named to review the sample plan's high and medium tasks, as its approval keeps them. */
export const SAMPLE_REVIEWERS = { T1: 'Tom Okafor (tom-okafor)', T2: 'Priya Nair (priya-nair)' } as const;

/**
 * The plan of the sample slice CLAIM-1, kept and approved, as the notes Rangefinder would have
 * left: all three risk tiers, a task that changes stored data with its way back, and a
 * high-tier task with a named reviewer. Its four tasks are the slice's four tasks, each of which
 * carries its tier.
 */
function addSamplePlan(seed: TrackerSeed): void {
  const slice = seed.slices.find((s) => s.key === 'CLAIM-1');
  if (!slice || slice.examples.length === 0) return;
  const ids = slice.examples.map((example) => example.id);
  const task = (id: string, title: string, repo: string, more: Record<string, unknown>) => ({
    id,
    title,
    repo,
    examples: ids,
    mergesDark: true,
    ...more,
  });
  const plan = PlanSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-1',
    approach:
      'A claims table, one endpoint that records a claim and queues it, and the claim form on each app. Everything merges dark behind one flag.',
    examples: slice.examples.map((example) => ({ id: example.id, hash: example.hash })),
    tasks: [
      task('T1', 'Data change: claims table', 'insurer/claims-service', {
        changes: 'Adds the claims table. Nothing reads or writes it yet.',
        touches: ['data'],
        risk: 'high',
        riskReason: 'A new table in the claims database: a mistake here is in every later task.',
        storedData: {
          changes: true,
          what: 'A new claims table.',
          rollback: 'Drop the table: nothing reads or writes it until the endpoint is released.',
        },
        files: ['migrations'],
        verify: 'The migration runs forward and back on a copy of production.',
        manualDeployStep: 'Run the migration before the service is deployed.',
      }),
      task('T2', 'Backend change: submit claim endpoint', 'insurer/claims-service', {
        changes: 'POST /claims records a claim and puts it on the claims team queue.',
        touches: ['contract'],
        risk: 'medium',
        riskReason: 'A new endpoint both apps will call.',
        storedData: { changes: false },
        files: ['src/claims/submit.ts', 'src/routes.ts'],
        verify: 'The contract test, and both examples run against staging.',
      }),
      task('T3', 'iOS change: claim form and photo', 'insurer/ios-app', {
        changes: 'The claim form, with a photo of the receipt.',
        touches: ['ui'],
        risk: 'low',
        riskReason: 'A screen behind the flag, using the photo picker the app already has.',
        storedData: { changes: false },
        verify: 'The form tests, and a tester on a device.',
      }),
      task('T4', 'Android change: claim form and photo', 'insurer/android-app', {
        changes: 'The claim form, with a photo of the receipt.',
        touches: ['ui'],
        risk: 'low',
        riskReason: 'A screen behind the flag, using the photo picker the app already has.',
        storedData: { changes: false },
        verify: 'The form tests, and a tester on a device.',
      }),
    ],
    interfaces: [
      {
        name: 'Submit claim endpoint',
        between: ['T2', 'T3', 'T4'],
        description: 'POST /claims takes the claim and a photo reference and returns the claim id.',
      },
    ],
    flag: { name: 'claims.submit', description: 'Hides the claim form until the slice is released.' },
  });
  const hash = planHash(plan);
  const created = { T1: 'CLAIM-11', T2: 'CLAIM-12', T3: 'CLAIM-13', T4: 'CLAIM-14' } as const;
  const by = 'Recorded by Rangefinder on behalf of Ana Lima.';
  seed.notes = [
    ...(seed.notes ?? []),
    { sliceKey: 'CLAIM-1', marker: 'plan', text: JSON.stringify(plan), attribution: by },
    {
      sliceKey: 'CLAIM-1',
      marker: 'plan-approval',
      text: [
        `Plan ${hash} approved by Ana Lima on 2026-11-12.`,
        'If the plan changes, this approval no longer covers it.',
        '',
        'Tasks:',
        ...Object.entries(created).map(([ref, key]) => `  ${key} (${ref})`),
        'Reviewers:',
        `  T1 (high): ${SAMPLE_REVIEWERS.T1}`,
        `  T2 (medium): ${SAMPLE_REVIEWERS.T2}`,
      ].join('\n'),
      attribution: by,
    },
  ];
  seed.taskRefs = Object.entries(created).map(([ref, key]) => ({ sliceKey: 'CLAIM-1', ref, key }));
  // The four tasks carry the tier they were created with from this plan, and only with it: with
  // no plan to show, no task says it is high risk with nobody recorded to review it.
  for (const [key, risk] of Object.entries(SAMPLE_TASK_TIERS)) {
    const made = seed.tasks.find((held) => held.key === key);
    if (made) made.risk = risk;
  }
}

function writtenSample(): TrackerSeed {
  const features: Feature[] = [
    { key: 'QUOTE', title: 'Get a quote and buy', url: null },
    { key: 'CLAIM', title: 'Make a claim', url: null },
    { key: 'RENEW', title: 'Renew a policy', url: null },
    // Asked for and not begun: every slice of it is still proposed. The roadmap's Later.
    { key: 'END', title: 'Cancel a policy', url: null, stage: 'proposed' },
    // Selected, and a bare noun: nobody has named a first slice. The roadmap points it out.
    { key: 'MONTHLY', title: 'Pay monthly', url: null, stage: 'being-sliced' },
    // Sliced: its slices are named and in order, none promised. The Upstream board's card for it
    // stays in Sliced and lists them; the roadmap's Later lists them too.
    { key: 'ADDON', title: 'Add extra cover to a policy', url: null, stage: 'sliced' },
  ];

  const slices: Slice[] = [
    {
      key: 'QUOTE-1',
      title: 'Quote and buy for one address, paid by card',
      featureKey: 'QUOTE',
      stage: 'released',
      intent: 'A customer can get a price for contents cover at one address and buy it by card.',
      // The sample is plain sentences: with no blocks, a page shows the intent text as it is.
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-1-E1',
          'a customer with a valid address and a contents value',
          'they ask for a quote',
          'they see a price and can buy the policy by card',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-02T03:10:00.000Z',
      blockers: [],
      url: null,
      rank: '0|hzzzzb:',
      grouped: null,
    },
    {
      key: 'CLAIM-1',
      title: 'Claim for one item with a photo of the receipt',
      featureKey: 'CLAIM',
      stage: 'in-build',
      intent:
        'A policy holder can claim for a single lost or damaged item by photographing the receipt. ' +
        'The claims team assesses it by hand and pays through the existing process. Needed by pilot start.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-1-E1',
          'a policy holder with an active policy',
          'they submit a claim for one item with a photo of the receipt',
          'the claim is recorded and appears in the claims team queue',
        ),
        makeExample(
          'CLAIM-1-E2',
          'a policy holder submitting a claim',
          'the photo cannot be read',
          'they are asked to take it again and nothing is submitted',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-20T22:45:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0001j:',
      grouped: null,
    },
    {
      key: 'CLAIM-2',
      title: 'See the status of a claim, with automatic approval of small claims',
      featureKey: 'CLAIM',
      stage: 'planning',
      intent: 'A policy holder can see where their claim is. Small claims are approved without a person.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-2-E1',
          'a policy holder with a submitted claim',
          'they open the claim',
          'they see whether it is received, being assessed, approved or paid',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-19T01:20:00.000Z',
      // Automatic approval needs the claims history, and that is still an open question in OPS-7.
      blockers: [{ key: 'OPS-7', title: 'Look into the old claims system export', url: null }],
      url: null,
      rank: '0|i00027:',
      grouped: null,
    },
    {
      key: 'QUOTE-2',
      title: 'Quote and buy with a monthly payment option',
      featureKey: 'QUOTE',
      stage: 'planning',
      intent: 'A customer can choose to pay monthly instead of once a year.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-2-E1',
          'a customer with a quote',
          'they choose to pay monthly',
          'they see the monthly amount and the first payment date before buying',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-18T05:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00029:',
      grouped: null,
    },
    {
      key: 'OPS-7',
      title: 'Look into the old claims system export',
      featureKey: null,
      stage: 'backlog',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: null,
      updatedAt: '2026-11-10T00:30:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002f:',
      grouped: null,
    },
    {
      key: 'CLAIM-3',
      title: 'Add more photos to a claim after submitting it',
      featureKey: 'CLAIM',
      stage: 'in-testing',
      intent: 'A policy holder can add photos to a claim they have already submitted, until it is assessed.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-3-E1',
          'a policy holder with a submitted claim that is not yet assessed',
          'they add a photo',
          'the photo appears on the claim in the claims team queue',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-21T04:15:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0001b:',
      grouped: null,
    },
    {
      key: 'CLAIM-4',
      title: 'Confirm a submitted claim by email',
      featureKey: 'CLAIM',
      stage: 'in-testing',
      intent: 'A policy holder gets an email with their claim reference as soon as the claim is recorded.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-4-E1',
          'a policy holder who has just submitted a claim',
          'the claim is recorded',
          'they receive an email with the claim reference',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-22T01:05:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0000v:',
      grouped: null,
    },
    {
      key: 'CLAIM-5',
      title: 'Withdraw a claim before it is assessed',
      featureKey: 'CLAIM',
      stage: 'in-testing',
      intent:
        'A policy holder can withdraw a claim they made by mistake, as long as nobody has started assessing it.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-5-E1',
          'a policy holder with a submitted claim that is not yet assessed',
          'they withdraw it',
          'the claim leaves the claims team queue and is marked withdrawn',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-21T23:40:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00013:',
      grouped: null,
    },
    {
      key: 'QUOTE-3',
      title: 'See what the price is made up of before buying',
      featureKey: 'QUOTE',
      stage: 'proved',
      intent: 'A customer can see how the price of their quote breaks down before they decide to buy.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-3-E1',
          'a customer with a quote',
          'they open the price',
          'they see the cover, the excess and the tax that make it up',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-22T06:30:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0000n:',
      grouped: null,
    },
    {
      key: 'QUOTE-4',
      title: 'Apply a discount code when buying',
      featureKey: 'QUOTE',
      stage: 'proved',
      intent: 'A customer can enter a discount code before paying and see the lower price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-4-E1',
          'a customer with a quote and a valid discount code',
          'they enter the code',
          'they see the reduced price before buying',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-21T02:20:00.000Z',
      // Built and tested, but the terms a customer agrees to are not yet signed off.
      blockers: [{ key: 'LEGAL-4', title: 'Agree the wording of the discount terms', url: null }],
      url: null,
      rank: '0|i0000f:',
      grouped: null,
    },
    {
      key: 'QUOTE-5',
      title: 'Save a quote and come back to it',
      featureKey: 'QUOTE',
      // Every part is in production, dark, and waiting to be switched on with the rest of the next release.
      stage: 'deployed',
      intent: 'A customer can save a quote and return to it within thirty days at the same price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-5-E1',
          'a customer with a saved quote less than thirty days old',
          'they open it again',
          'they see the same price and can buy the policy',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-21T05:10:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00007:',
      grouped: null,
    },
    {
      key: 'QUOTE-6',
      title: 'Email a copy of the policy after buying',
      featureKey: 'QUOTE',
      // Released six days before SAMPLE_TODAY: still recent, where QUOTE-1 is three weeks out and
      // past the default fourteen days.
      stage: 'released',
      intent: 'A customer who buys a policy is sent a copy of it by email straight away.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-6-E1',
          'a customer who has just bought a policy',
          'the payment is taken',
          'they are sent the policy document by email',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-17T04:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|hzzzzj:',
      grouped: null,
    },
    {
      key: 'RENEW-1',
      title: 'Remind a customer by email thirty days before renewal',
      featureKey: 'RENEW',
      stage: 'planning',
      intent:
        'A customer is told by email, thirty days ahead, that their policy is about to renew and at what price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'RENEW-1-E1',
          'a customer whose policy renews in thirty days',
          'the daily reminder run happens',
          'they receive an email with the renewal date and price',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-20T03:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0001z:',
      grouped: null,
    },
    {
      key: 'RENEW-2',
      title: 'Renew at the same price with one tap',
      featureKey: 'RENEW',
      stage: 'backlog',
      intent:
        'A customer whose price has not changed can renew from the reminder without filling anything in.',
      intentBlocks: [],
      examples: [
        makeExample(
          'RENEW-2-E1',
          'a customer with a renewal reminder and an unchanged price',
          'they choose to renew',
          'the policy is renewed and they see the new end date',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-09T05:45:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002n:',
      grouped: null,
    },
    // The book's upstream stages, one slice at each, so the Upstream board shows all six columns.
    {
      key: 'CLAIM-20',
      title: 'Upload photos of the damage with a claim',
      featureKey: 'CLAIM',
      // Sliced, sized and funded, and not yet ready for the team to start.
      stage: 'committed',
      intent: 'A policy holder can add photos of what was damaged when they make a claim.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-20-E1',
          'a policy holder making a claim',
          'they add two photos',
          'the photos are kept with the claim and the assessor can see them',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-16T02:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002b:',
      grouped: null,
    },
    // Work the boards recognise beside a slice, one of each: a spike and enabling work. Neither
    // is held to the ready conditions, and neither is on the roadmap.
    {
      key: 'CLAIM-15',
      title: 'Find out whether the photo store can hold a claim\u2019s photos for seven years',
      featureKey: 'CLAIM',
      stage: 'committed',
      intent: 'A time-boxed question: two days to learn what keeping photos for seven years would cost.',
      intentBlocks: [],
      examples: [],
      owningTeam: 'claims',
      updatedAt: '2026-11-17T02:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002d:',
      grouped: null,
      kind: 'spike',
    },
    {
      key: 'CLAIM-16',
      title: 'Move the claim emails onto the shared email service',
      featureKey: 'CLAIM',
      stage: 'proposed',
      intent: 'No customer sees a difference. Later claims slices need the shared service to send from.',
      intentBlocks: [],
      examples: [],
      owningTeam: 'claims',
      updatedAt: '2026-11-10T03:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002x:',
      grouped: null,
      kind: 'enabling',
    },
    {
      key: 'RENEW-3',
      title: 'Tell a customer why their renewal price changed',
      featureKey: 'RENEW',
      // The shaping conversation is under way: no examples and no estimate yet.
      stage: 'being-sliced',
      intent: 'A customer whose price has gone up or down is told the main reason in plain words.',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-12T04:30:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002r:',
      grouped: null,
    },
    {
      key: 'RENEW-4',
      title: 'Renew two policies at once',
      featureKey: 'RENEW',
      // Asked for, and nothing has been promised.
      stage: 'proposed',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-05T01:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002v:',
      grouped: null,
    },
    {
      key: 'ADDON-1',
      title: 'Add one extra cover to a policy at renewal',
      featureKey: 'ADDON',
      stage: 'sliced',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-10T01:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00037:',
      grouped: null,
    },
    {
      key: 'ADDON-2',
      title: 'Add extra cover part way through the year, priced by the days left',
      featureKey: 'ADDON',
      stage: 'sliced',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-10T01:05:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0003b:',
      grouped: null,
    },
    {
      key: 'END-1',
      title: 'Cancel a policy online, with the refund shown first',
      featureKey: 'END',
      stage: 'proposed',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-09T01:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002z:',
      grouped: null,
    },
    {
      key: 'END-2',
      title: 'Cancel within the cooling-off period for a full refund',
      featureKey: 'END',
      stage: 'proposed',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-09T01:05:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00033:',
      grouped: null,
    },
    {
      key: 'QUOTE-7',
      title: 'Show the price before asking for an email address',
      featureKey: 'QUOTE',
      // Released, and since reviewed against what was expected, ten days before SAMPLE_TODAY.
      stage: 'closed',
      intent: 'A customer sees their price without first giving an email address.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-7-E1',
          'a customer who has answered the questions',
          'they ask for the price',
          'they see it without being asked for an email address',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-13T03:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|hzzzzf:',
      grouped: null,
    },
  ];

  const tasks: Task[] = [
    {
      key: 'CLAIM-11',
      sliceKey: 'CLAIM-1',
      title: 'Data change: claims table',
      stage: 'proved',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-12',
      sliceKey: 'CLAIM-1',
      title: 'Backend change: submit claim endpoint',
      stage: 'in-testing',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-13',
      sliceKey: 'CLAIM-1',
      title: 'iOS change: claim form and photo',
      stage: 'in-review',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-14',
      sliceKey: 'CLAIM-1',
      title: 'Android change: claim form and photo',
      stage: 'in-build',
      repo: 'insurer/android-app',
      // Waiting on another team's ticket, in a project this team does not own.
      blockers: [{ key: 'PLAT-88', title: 'Android signing certificate for the pilot build', url: null }],
      url: null,
    },
    {
      key: 'QUOTE-11',
      sliceKey: 'QUOTE-1',
      title: 'Quote and payment',
      stage: 'released',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-6',
      sliceKey: 'CLAIM-3',
      title: 'Backend change: attach a photo to a claim',
      stage: 'proved',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-7',
      sliceKey: 'CLAIM-3',
      title: 'iOS change: add a photo from the claim screen',
      stage: 'in-review',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-8',
      sliceKey: 'CLAIM-4',
      title: 'Backend change: send the confirmation email',
      stage: 'in-testing',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-9',
      sliceKey: 'CLAIM-4',
      title: 'Email wording and layout for the confirmation',
      stage: 'proved',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-10',
      sliceKey: 'CLAIM-5',
      title: 'iOS change: withdraw button on the claim screen',
      stage: 'handover',
      repo: 'insurer/ios-app',
      // Handed over, but there is nothing to test it on yet.
      blockers: [{ key: 'TEST-12', title: 'Test devices for the pilot', url: null }],
      url: null,
    },
    {
      key: 'QUOTE-31',
      sliceKey: 'QUOTE-3',
      title: 'iOS change: price breakdown screen',
      stage: 'proved',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-32',
      sliceKey: 'QUOTE-3',
      title: 'Android change: price breakdown screen',
      stage: 'proved',
      repo: 'insurer/android-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-41',
      sliceKey: 'QUOTE-4',
      title: 'iOS change: discount code field at checkout',
      stage: 'proved',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-51',
      sliceKey: 'QUOTE-5',
      title: 'Backend change: keep a quote for thirty days',
      stage: 'deployed',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-52',
      sliceKey: 'QUOTE-5',
      title: 'iOS change: saved quotes screen',
      stage: 'deployed',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-61',
      sliceKey: 'QUOTE-6',
      title: 'Backend change: send the policy email',
      stage: 'released',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
  ];

  // The Team board's rows by kind of work: one to fix first, one that can wait its turn, and one
  // raised deployed with no team, which is the defect that must not vanish. The last two
  // are the Release board's: one found deployed and fixed, back with the release owner,
  // and one that waits to go out.
  const defects: Defect[] = [
    {
      key: 'CLAIM-70',
      title: 'Receipt photo upload fails on a slow connection',
      stage: 'in-build',
      url: null,
      priority: 'Highest',
      urgent: true,
      owningTeam: 'claims',
      updatedAt: '2026-11-22T04:20:00.000Z',
      blockers: [],
      featureKey: 'CLAIM',
      // Raised against the pilot release and not yet fixed: the Release board's open release defect.
      releases: ['2026.11'],
    },
    {
      key: 'CLAIM-71',
      title: 'Claim status shows the wrong date after midnight',
      stage: 'ready',
      url: null,
      priority: 'Medium',
      urgent: false,
      owningTeam: null,
      updatedAt: '2026-11-21T01:00:00.000Z',
      blockers: [],
      featureKey: null,
    },
    {
      key: 'QUOTE-70',
      title: 'Quote total is rounded down, not to the nearest cent',
      stage: 'ready',
      url: null,
      priority: 'Low',
      urgent: false,
      owningTeam: 'sales',
      updatedAt: '2026-11-17T23:30:00.000Z',
      blockers: [{ key: 'LEGAL-4', title: 'Agree the wording of the discount terms', url: null }],
      featureKey: 'QUOTE',
    },
    {
      key: 'CLAIM-72',
      title: 'Claim confirmation email is sent twice',
      stage: 'deployed',
      url: null,
      priority: 'High',
      urgent: true,
      owningTeam: 'claims',
      updatedAt: '2026-11-22T09:10:00.000Z',
      blockers: [],
      featureKey: 'CLAIM',
    },
    {
      key: 'QUOTE-71',
      title: 'Postcode with a trailing space is refused',
      stage: 'proved',
      url: null,
      priority: 'Medium',
      urgent: false,
      owningTeam: 'sales',
      updatedAt: '2026-11-20T02:45:00.000Z',
      blockers: [],
      featureKey: 'QUOTE',
    },
  ];

  // Operate: one incident still open, one closed that left something behind (its note is added
  // where the sample's notes are), and one closed with nothing recorded. And two toil items.
  const incidents: Incident[] = [
    {
      key: 'OPS-1',
      title: 'Claims intake queue is backing up',
      url: null,
      stage: 'in-build',
      openedAt: '2026-11-22T19:40:00.000Z',
      open: true,
      closedAt: null,
      owningTeam: 'claims',
      updatedAt: '2026-11-22T21:00:00.000Z',
    },
    {
      key: 'OPS-2',
      title: 'Receipt photos failed to upload for forty minutes',
      url: null,
      stage: 'closed',
      open: false,
      openedAt: '2026-11-17T23:10:00.000Z',
      closedAt: '2026-11-18T03:00:00.000Z',
      owningTeam: 'claims',
      updatedAt: '2026-11-18T03:00:00.000Z',
    },
    {
      key: 'OPS-3',
      title: 'Quote page timed out during the nightly import',
      url: null,
      stage: 'closed',
      open: false,
      openedAt: '2026-11-12T20:05:00.000Z',
      closedAt: '2026-11-12T22:30:00.000Z',
      owningTeam: 'sales',
      updatedAt: '2026-11-12T22:30:00.000Z',
    },
  ];
  const toil: ToilItem[] = [
    { key: 'TOIL-1', title: 'Restart the claims queue worker by hand', url: null, owningTeam: 'claims' },
    {
      key: 'TOIL-2',
      title: 'Re-run the nightly quote import after it stalls',
      url: null,
      owningTeam: 'sales',
    },
  ];

  return { features, slices, tasks, defects, incidents, toil };
}
