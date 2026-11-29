import { fileURLToPath } from 'node:url';
import { RecordedFlags } from '@rangefinder-dev/adapter-flags-recorded';
import {
  JiraTracker,
  JiraTrackerConfigSchema,
  JiraTrackerWriter,
  StoryLocks,
} from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  GateLogResponseSchema,
  PlanPageResponseSchema,
  type ReleaseDecision,
  ReleasePackResponseSchema,
  SliceDetailResponseSchema,
  SliceProofResponseSchema,
  SpecifyPageResponseSchema,
} from '@rangefinder-dev/core';
import { SliceStoriesRefusedError, structuredNoteText } from '@rangefinder-dev/ports';
import { keepDecision, readDecisions, readEvidence, readGateAnswers } from '@rangefinder-dev/release';
import { withSpecifiedExamples } from '@rangefinder-dev/specify';
import { describe, expect, test } from 'vitest';
import { adfToExactText, textToAdf } from '../../adapter-jira/src/adf.js';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import {
  FAKE_ACCOUNT,
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { recordGate, recordGateLine } from './gate-log.js';

/*
 * The histories the two reviews of notes on grouped slices reproduced, end to end: the server,
 * the real Jira adapters and the stand-in for Jira. The rule they hold the change to: a slice is
 * its title. A record counts for the slice whose title key it records and for no other, so none
 * is attached to a slice it was not made for; none is written over by a slice it is not of; and
 * whatever is on a slice's stories and is not its own is said, by story.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const ana = { id: 'demo', name: 'Demo User', email: 'demo@example.com' };

const RELEASE_VERSION = {
  id: 'rel-2026-12',
  name: '2026.12',
  released: false,
  releaseDate: null,
  description: '',
};

const description = (given: string) => ({
  type: 'doc',
  version: 1,
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Intent.' }] },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: `Given ${given}\nWhen they look\nThen they see it` }],
    },
  ],
});
const story = (key: string, summary: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: 'Ready for Dev' },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: ['in-flight'],
    description: description(`a person on ${key}`),
    ...extra,
  },
});

function world(issues: JiraIssue[], options: { grouped?: boolean; release?: string[] } = {}) {
  const grouped = options.grouped !== false;
  const fake = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize: 100 });
  const jira = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(
      Object.entries(STAGE_TO_STATUS)
        .filter(([stage]) => !['proposed', 'being-sliced', 'sliced', 'committed', 'closed'].includes(stage))
        .map(([stage, status]) => [status, stage]),
    ),
    ...(grouped
      ? {
          platformStories: {
            platforms: {
              ios: { prefixes: ['[iOS]'] },
              android: { prefixes: ['[And]'] },
              web: { prefixes: ['[Web]'] },
            },
          },
          scope: { label: 'in-flight' },
        }
      : {}),
    writes: { enabled: true },
  });
  const clock = { at: Date.parse('2026-11-23T09:00:00.000Z') };
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const reader = new JiraTracker(jira, credentials, { fetch: fake.fetch, now: () => clock.at });
  const writer = new JiraTrackerWriter(jira, credentials, {
    fetch: fake.fetch,
    ...(grouped
      ? {
          stories: {
            groupings: (keys, asked) => reader.storyGroupings(keys, asked),
            notes: (key) => reader.sliceNotes(key),
            wrote: () => reader.forgetNotes(),
            locks: new StoryLocks(),
          },
        }
      : {}),
  });
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, plan: true, release: true, specify: true },
    release: { flagLevel: 'gradual' },
  });
  const composed = compose(config, {});
  const tracker = withSpecifiedExamples(reader);
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: writer,
    // The tickets carrying the one release, as the tracker's own list of them would say: each a
    // ticket of the slice type with its title as Jira has it, in or out of what is read.
    releases: options.release
      ? {
          darkLabel: 'dark',
          listVersions: async () => ({ versions: [RELEASE_VERSION], notes: [] }),
          listTickets: async (id: string) =>
            id === RELEASE_VERSION.id
              ? {
                  version: RELEASE_VERSION,
                  cut: false,
                  tickets: (options.release ?? []).map((key) => ({
                    key,
                    kind: 'slice' as const,
                    title: String((fake.issue(key) as JiraIssue).fields.summary),
                    stage: 'ready' as const,
                    url: null,
                    parentKey: null,
                    dark: false,
                    priority: null,
                    urgent: false,
                  })),
                }
              : null,
          darkAmong: async () => [],
        }
      : null,
    flags: new RecordedFlags(tracker, writer),
    clock: { now: () => new Date(clock.at) },
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  /** Time passes: what was read of the stories and of the notes is no longer held. */
  const later = () => {
    clock.at += 60_000;
    tracker.forget?.();
  };
  const get = async (path: string) => (await app.request(path)).json();
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { ...JSON_TYPE, ...headers },
      body: JSON.stringify(body),
    });
    const notice = res.headers.get('x-rangefinder-notice');
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
      notice: notice === null ? null : decodeURIComponent(notice),
    };
  };
  const ok = async (path: string, body: unknown) => {
    const answer = await post(path, body);
    expect(answer.status, `${path}: ${JSON.stringify(answer.body)}`).toBe(200);
    later();
    return answer.body;
  };
  const slice = async (key: string) => SliceDetailResponseSchema.parse(await get(`/api/slices/${key}`));
  const plan = async (key: string) => PlanPageResponseSchema.parse(await get(`/api/slices/${key}/plan`));
  const proof = async (key: string) => SliceProofResponseSchema.parse(await get(`/api/slices/${key}/proof`));
  const spec = async (key: string) =>
    SpecifyPageResponseSchema.parse(await get(`/api/slices/${key}/specify`));
  const gate = async (key: string) =>
    GateLogResponseSchema.parse(await get(`/api/slices/${key}/gate-log`)).entries.map((entry) => entry.what);
  /** A plan for the slice as it is now, told apart by its approach. */
  const planFor = async (key: string, approach: string) => {
    const now = await slice(key);
    return JSON.stringify({
      version: 1,
      sliceKey: now.slice.key,
      approach,
      examples: now.slice.examples.map((e) => ({ id: e.id, hash: e.hash })),
      tasks: [
        {
          id: 'T1',
          title: 'Do it',
          repo: 'insurer/ios-app',
          changes: 'Does it.',
          examples: now.slice.examples.map((e) => e.id),
          mergesDark: true,
          touches: ['ui'],
        },
      ],
      flag: { name: 'claims.x', description: 'Hides it' },
    });
  };
  /** What the plan page shows now: a save and an approval are made from it. */
  const shownPlan = async (key: string) => {
    const page = await plan(key);
    return { hash: page.plan?.hash ?? null, story: page.plan?.on ?? null };
  };
  const keepPlan = async (key: string, approach: string) =>
    PlanPageResponseSchema.parse(
      await ok(`/api/slices/${key}/plan`, {
        text: await planFor(key, approach),
        shown: await shownPlan(key),
      }),
    );
  /** Approves the plan the page shows. */
  const approve = async (key: string) => {
    const shown = await shownPlan(key);
    return ok(`/api/slices/${key}/plan/approve`, { hash: shown.hash, story: shown.story });
  };
  /** A person takes up what the page offers to take up. */
  const takeUp = async (key: string) => {
    const offered = (await slice(key)).noteTakeUp;
    if (!offered) throw new Error(`nothing is offered to take up on ${key}`);
    return ok(`/api/slices/${key}/notes/take-up`, { title: offered.title });
  };
  const specify = async (key: string, text: string) => {
    const { revision } = await spec(key);
    return ok(`/api/slices/${key}/specify`, {
      revision,
      operation: { type: 'add-out-of-scope', text, laterSlice: null },
    });
  };
  const evidence = async (key: string, environment: string) => {
    const now = await slice(key);
    return ok(`/api/slices/${key}/proof/evidence`, {
      exampleId: now.slice.examples[0]?.id,
      environment,
      result: 'passed',
      flag: 'on',
      note: `In ${environment}.`,
    });
  };
  const flag = (key: string, rung: string, note: string) =>
    ok(`/api/slices/${key}/proof/flag`, {
      rung,
      audience: rung === 'group' ? 'A pilot group' : null,
      note,
      rehearsed: rung === 'group' ? true : null,
      rehearsalNote: '',
      reason: 'Agreed.',
      // On for users with no expectation written is a gate: answered here, as a person would.
      ...(rung === 'group' ? { comment: 'Agreed.', gates: ['expectation-before-on'] } : {}),
    });
  const decide = async (key: string, reason: string) => {
    const decision: ReleaseDecision = {
      release: '2026.12',
      versionId: 'rel-2026-12',
      decision: 'do-not-release',
      reason,
      by: 'Demo User',
      email: `${reason.replace(/\W/g, '').toLowerCase()}@example.com`,
      at: new Date(clock.at).toISOString(),
      packHash: 'a'.repeat(64),
      tickets: [key],
    };
    await keepDecision({ tracker: deps.tracker, writer }, key, decision, ana);
    later();
  };
  /** Takes a story out of what is read, or puts it back. */
  const scope = (key: string, inScope: boolean) => {
    (fake.issue(key) as JiraIssue).fields.labels = inScope ? ['in-flight'] : [];
    later();
  };
  const retitle = (key: string, summary: string) => {
    (fake.issue(key) as JiraIssue).fields.summary = summary;
    later();
  };
  const stored = (key: string) => JSON.stringify(fake.comments(key));
  /** Each comment on a story as it is stored, to see that none was changed. */
  const each = (key: string) => fake.comments(key).map((comment) => JSON.stringify(comment));
  /** A note as the writer leaves one for a slice, placed by hand as the account. */
  const place = (
    key: string,
    marker: string,
    text: string,
    line: Record<string, unknown> | null,
    at?: string,
  ) =>
    fake.addComment(
      key,
      textToAdf(
        `${text}\n\n${line ? `rangefinder-stories: ${JSON.stringify(line)}\n` : ''}Recorded by Rangefinder on behalf of Priya Shah.\nrangefinder:${marker}`,
      ),
      FAKE_ACCOUNT,
      at,
    );
  /** Everything the slice's pages show, in a few words: to compare a slice before and after. */
  const shows = async (key: string) => {
    const [planPage, specPage, proofPage, log, decisions] = [
      await plan(key),
      await spec(key),
      await proof(key),
      await gate(key),
      await readDecisions(deps.tracker, key),
    ];
    return {
      plan: planPage.plan?.plan.approach ?? null,
      approved: planPage.plan?.approval?.current ?? false,
      outOfScope: specPage.specification?.outOfScope.map((item) => item.text) ?? null,
      evidence: proofPage.grid
        .flatMap((row) => row.cells.filter((cell) => cell.state !== 'none').map((cell) => cell.environment))
        .sort(),
      flag: proofPage.flag.steps.map((step) => step.rung),
      decisions: decisions.decisions.map((one) => one.reason).sort(),
      log: log.length,
    };
  };
  const NOTHING = {
    plan: null,
    approved: false,
    outOfScope: null,
    evidence: [],
    flag: [],
    decisions: [],
    log: 0,
  };
  /** One of every kind of record, made through the server under `key`, told apart by `tag`. */
  const records = async (key: string, tag: string) => {
    await keepPlan(key, `The plan of ${tag}.`);
    await approve(key);
    await specify(key, `Out of scope for ${tag}`);
    await evidence(key, 'production');
    await flag(key, 'off', `Dark for ${tag}.`);
    await decide(key, `Decision of ${tag}`);
  };
  const made = (tag: string, log: number) => ({
    plan: `The plan of ${tag}.`,
    approved: true,
    outOfScope: [`Out of scope for ${tag}`],
    evidence: ['production'],
    flag: ['off'],
    decisions: [`Decision of ${tag}`],
    log,
  });
  return {
    app,
    each,
    place,
    shows,
    NOTHING,
    records,
    made,
    approve,
    takeUp,
    shownPlan,
    get,
    fake,
    deps,
    writer,
    post,
    slice,
    plan,
    proof,
    spec,
    gate,
    keepPlan,
    specify,
    evidence,
    flag,
    decide,
    scope,
    retitle,
    stored,
    later,
    planFor,
  };
}

const cells = (page: Awaited<ReturnType<ReturnType<typeof world>['proof']>>) =>
  page.grid.flatMap((row) =>
    row.cells.filter((cell) => cell.state !== 'none').map((cell) => cell.environment),
  );

// TESTS

const A = () => [story('CLAIM-12', '[And] Status polling'), story('CLAIM-13', '[iOS] Status polling')];
const T = 'status polling';
const NONE_OF_ITS_OWN =
  'Nothing on this slice’s stories names any other story. If it was shown under another story before, earlier records may be on a story that is no longer in view.';
type World = ReturnType<typeof world>;
/** What `records` leaves, as `shows` tells it; the number of log lines is whatever it was. */
const recordsOf = (w: World, tag: string) => ({ ...w.made(tag, 0), log: expect.any(Number) });
/** Every comment that was on a story is still there, exactly as it was. */
const untouched = (w: World, key: string, before: string[]) => {
  const now = new Set(w.each(key));
  for (const one of before) expect(now.has(one), `${key}: ${one.slice(0, 200)}`).toBe(true);
};

describe('first review, 1: the lead leaves scope, work goes on under the next story, and the lead comes back', () => {
  test('nothing is lost, for every kind of note, and a write after it destroys nothing', async () => {
    const w = world(A());

    // Under CLAIM-12: a plan, approved; a specification; evidence; a flag step; a decision.
    const first = await w.keepPlan('CLAIM-12', 'The first plan.');
    await w.approve('CLAIM-12');
    await w.specify('CLAIM-12', 'Kept under 12');
    await w.evidence('CLAIM-12', 'test');
    await w.flag('CLAIM-12', 'off', 'Merged dark.');
    await w.decide('CLAIM-12', 'First decision');
    const under12 = await w.gate('CLAIM-12');
    expect(under12.length).toBeGreaterThanOrEqual(4);
    const whole = await w.shows('CLAIM-12');

    // CLAIM-12 leaves scope. The slice is CLAIM-13, and everything is still there: the pointer
    // on CLAIM-13 says where, and the page says the story is still read.
    w.scope('CLAIM-12', false);
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-13');
    expect(await w.shows('CLAIM-13')).toEqual(whole);
    expect((await w.slice('CLAIM-13')).storyNotes).toContain(
      'CLAIM-12 is no longer shown as part of this slice; its notes are still read.',
    );
    await w.keepPlan('CLAIM-13', 'The second plan.');
    await w.specify('CLAIM-13', 'Kept under 13');
    await w.evidence('CLAIM-13', 'pre-production');
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    await w.decide('CLAIM-13', 'Second decision');
    const under13 = await w.gate('CLAIM-13');
    for (const line of under12) expect(under13).toContain(line);

    // CLAIM-12 comes back, and leads again.
    w.scope('CLAIM-12', true);
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-12');
    expect(await w.gate('CLAIM-12')).toEqual(under13);
    const proof = await w.proof('CLAIM-12');
    expect(proof.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers']);
    expect(cells(proof).sort()).toEqual(['pre-production', 'test']);
    const decisions = (await readDecisions(w.deps.tracker, 'CLAIM-12')).decisions.map((d) => d.reason);
    expect(decisions.sort()).toEqual(['First decision', 'Second decision']);

    // The plan shown is the newest, and the approved one is said, not silently superseded.
    const plan = await w.plan('CLAIM-12');
    expect(plan.plan?.plan.approach).toBe('The second plan.');
    expect(plan.notices.join(' ')).toMatch(
      /An approved plan exists on CLAIM-12.*the plan shown is newer and is not approved/,
    );

    // A write of every kind, now. Nothing that either story held is lost.
    await w.flag('CLAIM-12', 'group', 'A pilot group.');
    await w.decide('CLAIM-12', 'Third decision');
    await w.keepPlan('CLAIM-12', 'The third plan.');
    await w.specify('CLAIM-12', 'Kept after the return');
    const after = await w.proof('CLAIM-12');
    expect(after.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers', 'group']);
    expect((await readDecisions(w.deps.tracker, 'CLAIM-13')).decisions.map((d) => d.reason).sort()).toEqual([
      'First decision',
      'Second decision',
      'Third decision',
    ]);
    const logAfter = await w.gate('CLAIM-12');
    for (const line of under13) expect(logAfter).toContain(line);
    // The first plan and its approval are where they were, word for word: the third plan took
    // the place of the second, which is the one it was written from.
    expect(w.stored('CLAIM-12')).toContain('The first plan.');
    expect(w.stored('CLAIM-12')).toContain(`Plan ${first.plan?.hash} approved`);
    expect(w.stored('CLAIM-13')).toContain('The third plan.');
    expect(w.stored('CLAIM-13')).not.toContain('The second plan.');
    expect((await w.spec('CLAIM-12')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 12',
      'Kept under 13',
      'Kept after the return',
    ]);
  });

  test('with no specification, evidence recorded under each key survives a write under the other, and ids that no longer match are said', async () => {
    const w = world(A());
    const ENVS = ['test', 'pre-production', 'production'];
    const held = async (key: string) =>
      (
        (await readEvidence(w.deps.tracker, key, ENVS, new Date('2027-01-01T00:00:00Z'))).evidence?.entries ??
        []
      )
        .map((entry) => `${entry.exampleId} in ${entry.environment}`)
        .sort();
    await w.evidence('CLAIM-12', 'test');
    await w.evidence('CLAIM-12', 'production');
    w.scope('CLAIM-12', false);
    // Alone and with no specification, CLAIM-13's examples are its own description's, and so are their ids.
    await w.evidence('CLAIM-13', 'pre-production');
    await w.evidence('CLAIM-13', 'production');
    w.scope('CLAIM-12', true);
    const all = [
      'CLAIM-12-E1 in production',
      'CLAIM-12-E1 in test',
      'CLAIM-13-E1 in pre-production',
      'CLAIM-13-E1 in production',
    ];
    expect(await held('CLAIM-12')).toEqual(all);
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).toMatch(
      /Tests tagged CLAIM-13-E1 no longer match: this slice’s examples are now CLAIM-12-E1/,
    );
    expect(cells(await w.proof('CLAIM-12')).sort()).toEqual(['production', 'test']);
    // A write under the returned lead goes on CLAIM-12 as the union; CLAIM-13's notes are as they were.
    const before13 = w.each('CLAIM-13');
    await w.evidence('CLAIM-12', 'pre-production');
    expect(await held('CLAIM-13')).toEqual([...all, 'CLAIM-12-E1 in pre-production'].sort());
    untouched(w, 'CLAIM-13', before13);
    expect(w.stored('CLAIM-12')).toContain('CLAIM-13-E1');
  });
});

describe('first review, 2: a story with records of its own is given a platform and so joins another slice', () => {
  const start = () =>
    world([...A(), story('CLAIM-30', 'Upload a photo'), story('CLAIM-3', 'Export a claim')]);

  for (const [mover, lead] of [
    ['CLAIM-30', 'CLAIM-12'],
    ['CLAIM-3', 'CLAIM-3'],
  ] as const) {
    test(`${mover === lead ? 'as the lead' : 'as a member'}: none of its records is the slice’s, the page says they are there, a write goes beside them, and none is destroyed`, async () => {
      const w = start();
      await w.records(mover, 'the story');
      const before = w.each(mover);
      w.retitle(mover, '[Web] Status polling');

      const detail = await w.slice('CLAIM-13');
      expect(detail.slice.key).toBe(lead);
      expect(await w.shows(lead)).toEqual(w.NOTHING);
      // Its examples are the lead's description's: the story's own specification feeds nothing.
      expect(detail.slice.examples.map((example) => example.id)).toEqual([`${lead}-E1`]);
      expect(detail.storyNotes?.join(' ')).toMatch(
        new RegExp(
          `${mover} holds .*a plan.* made when ${mover} was a slice of its own, with no platform in its title: not this slice’s\\.`,
        ),
      );

      // Work on the slice goes on beside them, on the same story where that is the lead.
      await w.records(lead, 'the slice');
      expect(await w.shows('CLAIM-13')).toEqual(recordsOf(w, 'the slice'));
      untouched(w, mover, before);
      expect(w.stored(mover)).toContain('The plan of the story.');
    });
  }
});

describe('first review, 3: a specification that names a story the slice no longer has', () => {
  test('it is the slice’s, is never called unreadable, and an edit keeps all of it', async () => {
    const w = world([story('CLAIM-4', '[Web] Status polling', { labels: [] }), ...A()]);
    await w.specify('CLAIM-12', 'Kept under 12');
    // A story with a lower number comes into scope and leads; the specification is edited.
    w.scope('CLAIM-4', true);
    expect((await w.slice('CLAIM-12')).slice.key).toBe('CLAIM-4');
    await w.specify('CLAIM-4', 'Kept under 4');
    // Then CLAIM-12, the key the specification names, leaves scope.
    w.scope('CLAIM-12', false);

    const page = await w.spec('CLAIM-4');
    expect(page.specification?.sliceKey).toBe('CLAIM-12');
    expect(page.specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 12',
      'Kept under 4',
    ]);
    expect((await w.slice('CLAIM-4')).storyNotes).toContain(
      'CLAIM-12 is no longer shown as part of this slice; its notes are still read.',
    );
    await w.specify('CLAIM-4', 'Kept after 12 left');
    expect((await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 12',
      'Kept under 4',
      'Kept after 12 left',
    ]);
  });

  test('a note from before notes said their slice, on the lead of a slice of several, is not counted, is said to be there, and is never written over', async () => {
    const w = world(A());
    await w.specify('CLAIM-12', 'Kept under 12');
    // As a version before this one left it: on the lead, naming another ticket, with no line of stories.
    const comment = w.fake
      .comments('CLAIM-12')
      .find((one) => JSON.stringify(one.body).includes('specification-v1'));
    if (!comment) throw new Error('no specification note');
    comment.body = textToAdf(
      adfToExactText(comment.body)
        .split('\n')
        .filter((line) => !line.startsWith('rangefinder-stories: '))
        .join('\n')
        .replace('"sliceKey":"CLAIM-12"', '"sliceKey":"CLAIM-99"'),
    );
    const before = w.each('CLAIM-12').filter((one) => one.includes('specification-v1'));
    expect(before).toHaveLength(1);
    w.later();
    expect((await w.spec('CLAIM-12')).specification).toBeNull();
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).toMatch(
      /CLAIM-12 holds .*a specification.* written before notes said which slice they were for/,
    );
    await w.specify('CLAIM-12', 'The slice’s own');
    untouched(w, 'CLAIM-12', before);
    expect((await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'The slice’s own',
    ]);
  });
});

describe('second review, C1: a story of another slice is retitled into this one', () => {
  for (const mover of ['CLAIM-30', 'CLAIM-3'] as const) {
    for (const leadIn of [true, false]) {
      const leads = mover === 'CLAIM-3';
      test(`${leads ? 'as the lead' : 'as a member'}, the old lead ${leadIn ? 'in' : 'out of'} scope: it brings nothing made under its old title, and both slices keep exactly their own`, async () => {
        const w = world([
          ...A(),
          story(mover, '[iOS] Upload a photo'),
          story('CLAIM-31', '[And] Upload a photo'),
        ]);
        await w.records('CLAIM-12', 'status polling');
        await w.records(mover, 'upload a photo');
        const mine = await w.shows('CLAIM-13');
        const theirs = await w.shows('CLAIM-31');
        expect(mine).toEqual(recordsOf(w, 'status polling'));
        expect(theirs).toEqual(recordsOf(w, 'upload a photo'));
        const [before12, beforeMover] = [w.each('CLAIM-12'), w.each(mover)];

        if (!leadIn) w.scope('CLAIM-12', false);
        w.retitle(mover, '[Web] Status polling');
        const lead = leads ? mover : leadIn ? 'CLAIM-12' : 'CLAIM-13';
        const detail = await w.slice('CLAIM-13');
        expect(detail.slice.key).toBe(lead);
        expect(detail.slice.grouped?.from).toContain(mover);
        expect(await w.shows(lead)).toEqual(mine);
        expect(detail.storyNotes?.join(' ')).toMatch(
          new RegExp(`${mover} holds .*a plan.* made under the title ‘upload a photo’: not this slice’s\\.`),
        );
        // Not to be taken up together: this slice has records of its own.
        expect(detail.noteTakeUp).toBeUndefined();
        // The slice it left still has them: the pointer on its other story says where.
        expect((await w.slice('CLAIM-31')).slice.key).toBe('CLAIM-31');
        expect(await w.shows('CLAIM-31')).toEqual(theirs);

        // A write of every kind for this slice: nothing of the other's is touched or joined.
        await w.flag(lead, 'testers', 'On for testers.');
        await w.decide(lead, 'A second decision');
        await w.evidence(lead, 'test');
        await w.keepPlan(lead, 'A second plan.');
        await w.specify(lead, 'More out of scope');
        untouched(w, mover, beforeMover);
        untouched(
          w,
          'CLAIM-12',
          before12.filter((one) => /plan-approval|slice-pointer/.test(one)),
        );
        expect(await w.shows('CLAIM-31')).toEqual(theirs);
        expect(await w.shows('CLAIM-13')).toMatchObject({
          plan: 'A second plan.',
          outOfScope: ['Out of scope for status polling', 'More out of scope'],
          evidence: ['production', 'test'],
          flag: ['off', 'testers'],
          decisions: ['A second decision', 'Decision of status polling'],
        });
      });
    }
  }
});

describe('second review, C2: a member is retitled away, records there, and is retitled back', () => {
  test('what it recorded under the other title does not count; what it recorded under this title does', async () => {
    const w = world(A());
    await w.records('CLAIM-12', 'status polling');
    // While the lead is out of scope a flag step is recorded on CLAIM-13, under this title.
    w.scope('CLAIM-12', false);
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    w.scope('CLAIM-12', true);
    const mine = await w.shows('CLAIM-12');
    expect(mine.flag).toEqual(['off', 'testers']);

    w.retitle('CLAIM-13', '[iOS] Export claims');
    // Away: it is a slice of its own under the other title, with nothing; this slice still reads what it holds of it.
    expect(await w.shows('CLAIM-13')).toEqual(w.NOTHING);
    expect(await w.shows('CLAIM-12')).toEqual(mine);
    await w.records('CLAIM-13', 'export claims');
    expect(await w.shows('CLAIM-12')).toEqual(mine);
    const away = w.each('CLAIM-13');

    w.retitle('CLAIM-13', '[iOS] Status polling');
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-12');
    expect(await w.shows('CLAIM-13')).toEqual(mine);
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).toMatch(
      /CLAIM-13 holds .*a plan.* made under the title ‘export claims’: not this slice’s\./,
    );
    await w.flag('CLAIM-12', 'group', 'A pilot group.');
    await w.decide('CLAIM-12', 'Back again');
    untouched(w, 'CLAIM-13', away);
    expect((await w.shows('CLAIM-13')).flag).toEqual(['off', 'testers', 'group']);
  });
});

describe('second review, I1 and I2: the slice’s own notes keep counting however its stories come and go', () => {
  test('I1: the lead leaves, returns, and leaves a second time', async () => {
    const w = world(A());
    await w.records('CLAIM-12', 'status polling');
    w.scope('CLAIM-12', false);
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    await w.decide('CLAIM-13', 'While 12 was away');
    w.scope('CLAIM-12', true);
    await w.flag('CLAIM-12', 'group', 'A pilot group.');
    await w.decide('CLAIM-12', 'After 12 came back');
    await w.evidence('CLAIM-12', 'test');
    const whole = await w.shows('CLAIM-12');
    expect(whole).toMatchObject({
      ...recordsOf(w, 'status polling'),
      evidence: ['production', 'test'],
      flag: ['off', 'testers', 'group'],
      decisions: ['After 12 came back', 'Decision of status polling', 'While 12 was away'],
    });

    w.scope('CLAIM-12', false);
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-13');
    expect(await w.shows('CLAIM-13')).toEqual(whole);
    // And a write while it is away the second time loses nothing either.
    await w.decide('CLAIM-13', 'Away again');
    w.scope('CLAIM-12', true);
    expect(await w.shows('CLAIM-12')).toMatchObject({
      ...whole,
      decisions: [...whole.decisions, 'Away again'].sort(),
      log: expect.any(Number),
    });
  });

  for (const joiner of ['CLAIM-4', 'CLAIM-14'] as const) {
    test(`I2: the lead leaves while another story joins (${joiner === 'CLAIM-4' ? 'and leads' : 'as a member'})`, async () => {
      const w = world([...A(), story(joiner, '[Web] Status polling', { labels: [] })]);
      await w.records('CLAIM-12', 'status polling');
      const whole = await w.shows('CLAIM-12');
      // Both at once: nothing was read in between.
      (w.fake.issue('CLAIM-12') as JiraIssue).fields.labels = [];
      w.scope(joiner, true);
      const lead = joiner === 'CLAIM-4' ? 'CLAIM-4' : 'CLAIM-13';
      const detail = await w.slice(joiner);
      expect(detail.slice.key).toBe(lead);
      expect(detail.slice.grouped?.from).toEqual([lead, lead === 'CLAIM-4' ? 'CLAIM-13' : 'CLAIM-14']);
      expect(await w.shows(lead)).toEqual(whole);
      expect(detail.storyNotes).toContain(
        'CLAIM-12 is no longer shown as part of this slice; its notes are still read.',
      );
      await w.flag(lead, 'testers', 'On for testers.');
      await w.decide(lead, 'Under the new stories');
      // Then the story that held the pointer leaves too: the new story has its own by now.
      w.scope('CLAIM-13', false);
      expect(await w.shows(joiner)).toMatchObject({
        ...whole,
        flag: ['off', 'testers'],
        decisions: ['Decision of status polling', 'Under the new stories'],
        log: expect.any(Number),
      });
    });
  }
});

describe('second review, I3: records do not cross from one title to another', () => {
  test('both stories are given another title: the slice under the new title has nothing, silently; a person may take the notes up', async () => {
    const w = world(A());
    await w.records('CLAIM-12', 'status polling');
    const whole = await w.shows('CLAIM-12');
    const before = [w.each('CLAIM-12'), w.each('CLAIM-13')];
    w.retitle('CLAIM-12', '[And] Live status');
    w.retitle('CLAIM-13', '[iOS] Live status');
    expect(await w.shows('CLAIM-12')).toEqual(w.NOTHING);
    // Work under the new title goes beside what is there.
    await w.records('CLAIM-12', 'live status');
    expect(await w.shows('CLAIM-13')).toEqual(recordsOf(w, 'live status'));
    untouched(w, 'CLAIM-12', before[0] ?? []);
    untouched(w, 'CLAIM-13', before[1] ?? []);
    // Nobody carries the old title: its notes are offered to be copied, and are not this slice's until someone does.
    expect((await w.slice('CLAIM-12')).noteTakeUp?.title).toBe('status polling');
    // Given the old title back, they are the slice's again, exactly.
    w.retitle('CLAIM-12', '[And] Status polling');
    w.retitle('CLAIM-13', '[iOS] Status polling');
    expect(await w.shows('CLAIM-12')).toEqual(whole);
  });

  for (const other of ['CLAIM-30', 'CLAIM-3'] as const) {
    test(`two slices are merged under one title (${other === 'CLAIM-3' ? 'the other slice’s story leads' : 'this slice’s story leads'}): each one’s records stay apart`, async () => {
      const w = world([
        ...A(),
        story(other, '[iOS] Upload a photo'),
        story('CLAIM-31', '[And] Upload a photo'),
      ]);
      await w.records('CLAIM-12', 'status polling');
      await w.records(other, 'upload a photo');
      const mine = await w.shows('CLAIM-12');
      const before = [w.each(other), w.each('CLAIM-31')];
      w.retitle(other, '[Web] Status polling');
      w.retitle('CLAIM-31', '[And] Status polling');
      const lead = other === 'CLAIM-3' ? 'CLAIM-3' : 'CLAIM-12';
      const detail = await w.slice('CLAIM-31');
      expect(detail.slice.key).toBe(lead);
      expect(await w.shows(lead)).toEqual(mine);
      // Nobody carries the other title any more: its notes are nobody's, and are offered to be
      // copied, as a person's act. Until someone does, nothing of them is this slice's.
      expect(detail.noteTakeUp?.title).toBe('upload a photo');
      await w.flag(lead, 'testers', 'On for testers.');
      await w.decide(lead, 'After the merge');
      await w.evidence(lead, 'test');
      untouched(w, other, before[0] ?? []);
      untouched(w, 'CLAIM-31', before[1] ?? []);
      expect(await w.shows('CLAIM-13')).toMatchObject({
        ...mine,
        evidence: ['production', 'test'],
        flag: ['off', 'testers'],
        decisions: ['After the merge', 'Decision of status polling'],
        log: expect.any(Number),
      });
    });
  }
});

describe('a title edited across all the slice’s stories', () => {
  test('nothing counts until a person takes the notes up; one act then gives the slice back all of them, each where it was, word for word, and it is logged', async () => {
    const w = world([story('CLAIM-12', '[And] Status poling'), story('CLAIM-13', '[iOS] Status poling')]);
    await w.records('CLAIM-12', 'status polling');
    w.scope('CLAIM-12', false);
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    await w.decide('CLAIM-13', 'On the other story');
    w.scope('CLAIM-12', true);
    const whole = await w.shows('CLAIM-12');
    const words = (key: string) =>
      w.fake
        .comments(key)
        .map((comment) =>
          adfToExactText(comment.body)
            .split('\n')
            .filter((line) => !line.startsWith('rangefinder-stories: ') && !line.startsWith('Recorded by '))
            .join('\n'),
        )
        .sort();
    const before = [words('CLAIM-12'), words('CLAIM-13')];

    // The typo is put right on both stories.
    w.retitle('CLAIM-12', '[And] Status polling');
    w.retitle('CLAIM-13', '[iOS] Status polling');
    expect(await w.shows('CLAIM-12')).toEqual(w.NOTHING);
    const page = await w.slice('CLAIM-12');
    expect(page.noteTakeUp).toMatchObject({
      title: 'status poling',
      label: 'Take up the notes made under the title ‘status poling’',
    });
    expect(page.storyNotes?.join(' ')).toMatch(
      /This slice’s stories hold notes made under the title ‘status poling’ that have not been taken up\. Taking them up copies them for this slice and leaves the originals where they are\./,
    );
    expect(page.storyNotes?.join(' ')).toMatch(
      /CLAIM-12 holds .*a plan.*made under the title ‘status poling’/,
    );
    expect(page.storyNotes?.join(' ')).toMatch(/CLAIM-13 holds .*made under the title ‘status poling’/);

    // Another title than the one offered takes up nothing.
    const wrong = await w.post('/api/slices/CLAIM-12/notes/take-up', { title: 'upload a photo' });
    expect(wrong.status).toBe(409);
    expect(await w.shows('CLAIM-12')).toEqual(w.NOTHING);

    const originals = [w.each('CLAIM-12'), w.each('CLAIM-13')];
    await w.takeUp('CLAIM-12');
    // Everything but the approval, which is never carried: the plan needs approving again.
    expect(await w.shows('CLAIM-13')).toEqual({ ...whole, approved: false, log: whole.log + 1 });
    // Every original is where it was, exactly as it was; the slice's are copies beside them.
    untouched(w, 'CLAIM-12', originals[0] ?? []);
    untouched(w, 'CLAIM-13', originals[1] ?? []);
    expect(words('CLAIM-12').length).toBeGreaterThan((before[0] ?? []).length);
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).not.toMatch(/not this slice’s/);
    // And the slice goes on from there.
    await w.flag('CLAIM-12', 'group', 'A pilot group.');
    expect((await w.shows('CLAIM-12')).flag).toEqual(['off', 'testers', 'group']);
  });
});

describe('a lead that left before any pointer existed', () => {
  test('the page says earlier records may be on a story no longer in view; they are the slice’s again when the story is', async () => {
    const w = world(A());
    const line = { title: T, under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'] };
    w.place('CLAIM-12', 'gate-log', '2026-11-20 09:05  Priya Shah: Plan approved', line);
    w.place('CLAIM-12', 'plan-approval', 'Plan abc approved by Priya Shah.', line);
    w.scope('CLAIM-12', false);
    const page = await w.slice('CLAIM-13');
    expect(page.slice.key).toBe('CLAIM-13');
    expect(page.storyNotes).toContain(NONE_OF_ITS_OWN);
    expect(await w.gate('CLAIM-13')).toEqual([]);
    // A write does not end it: CLAIM-13 is still alone, and nothing names an earlier story.
    await w.flag('CLAIM-13', 'off', 'Dark.');
    expect((await w.slice('CLAIM-13')).storyNotes).toContain(NONE_OF_ITS_OWN);
    w.scope('CLAIM-12', true);
    expect(await w.gate('CLAIM-12')).toContain('Plan approved');
    // And from then on CLAIM-13 says where: the next time the lead leaves, nothing goes out of view.
    await w.decide('CLAIM-12', 'With both in view');
    w.scope('CLAIM-12', false);
    expect(await w.gate('CLAIM-13')).toContain('Plan approved');
    expect((await w.slice('CLAIM-13')).storyNotes).toContain(
      'CLAIM-12 is no longer shown as part of this slice; its notes are still read.',
    );
  });
});

describe('second review, C3: a plan save, and an approval, carry the plan the page showed', () => {
  const CHANGED =
    'The plan this was made from is no longer this slice’s plan: another plan was kept, or chosen, since the page was read. Nothing was written. Read the plan again and repeat it there.';

  test('two people read the same plan; the second to save is refused in fixed words, and nothing is written', async () => {
    const w = world(A());
    await w.keepPlan('CLAIM-12', 'The plan both read.');
    const both = await w.shownPlan('CLAIM-12');
    // The first saves from what they read.
    const hers = await w.post('/api/slices/CLAIM-12/plan', {
      text: await w.planFor('CLAIM-12', 'Hers.'),
      shown: both,
    });
    expect(hers.status).toBe(200);
    w.later();
    const before = [w.stored('CLAIM-12'), w.stored('CLAIM-13')];
    // The second saves from the same reading, and then tries to approve what they read.
    const his = await w.post('/api/slices/CLAIM-12/plan', {
      text: await w.planFor('CLAIM-12', 'His.'),
      shown: both,
    });
    expect(his).toMatchObject({ status: 409, body: { error: 'plan_changed', reason: CHANGED } });
    const approval = await w.post('/api/slices/CLAIM-12/plan/approve', both);
    expect(approval.status).toBe(409);
    expect(approval.body.error).toBe('plan_changed');
    // A save that does not say what it was made from is refused the same way.
    const blind = await w.post('/api/slices/CLAIM-12/plan', { text: await w.planFor('CLAIM-12', 'Blind.') });
    expect(blind).toMatchObject({ status: 409, body: { error: 'plan_changed', reason: CHANGED } });
    expect([w.stored('CLAIM-12'), w.stored('CLAIM-13')]).toEqual(before);
    expect((await w.plan('CLAIM-12')).plan?.plan.approach).toBe('Hers.');
  });

  test('an approved plan the writer never read (its story came back into view) is not written over', async () => {
    const w = world(A());
    await w.keepPlan('CLAIM-12', 'Approved, on the lead.');
    await w.approve('CLAIM-12');
    // The pointer is taken off CLAIM-13, as a slice written to before pointers would be; the lead leaves.
    const comments = w.fake.comments('CLAIM-13');
    comments.splice(0, comments.length);
    w.scope('CLAIM-12', false);
    const read = await w.shownPlan('CLAIM-13');
    expect(read).toEqual({ hash: null, story: null });
    // The lead returns while the page is open.
    w.scope('CLAIM-12', true);
    const before = w.stored('CLAIM-12');
    const save = await w.post('/api/slices/CLAIM-12/plan', {
      text: await w.planFor('CLAIM-12', 'Written without reading it.'),
      shown: read,
    });
    expect(save).toMatchObject({ status: 409, body: { error: 'plan_changed', reason: CHANGED } });
    expect(w.stored('CLAIM-12')).toBe(before);
    expect(w.fake.comments('CLAIM-13')).toEqual([]);
    const page = await w.plan('CLAIM-12');
    expect(page.plan?.plan.approach).toBe('Approved, on the lead.');
    expect(page.plan?.approval.current).toBe(true);
  });

  test('another person chooses a different plan while the page is open: a save and an approval from the page are refused', async () => {
    const w = world(A());
    await w.keepPlan('CLAIM-12', 'The older plan.');
    await w.approve('CLAIM-12');
    w.scope('CLAIM-12', false);
    // With the lead away the plan is replaced by a new one on CLAIM-13? No: the plan is CLAIM-12's
    // and CLAIM-12 is not to be written; a new plan goes on CLAIM-13.
    await w.keepPlan('CLAIM-13', 'The newer plan.');
    w.scope('CLAIM-12', true);
    const read = await w.shownPlan('CLAIM-12');
    expect(read.story).toBe('CLAIM-13');
    // Someone else chooses the older one.
    const older = (await w.slice('CLAIM-12')).noteChoices?.find((choice) => choice.story === 'CLAIM-12');
    expect(older).toBeDefined();
    expect(
      (await w.post('/api/slices/CLAIM-12/notes/keep', { kind: 'plan', story: 'CLAIM-12', id: older?.id }))
        .status,
    ).toBe(200);
    w.later();
    const before = [w.stored('CLAIM-12'), w.stored('CLAIM-13')];
    const save = await w.post('/api/slices/CLAIM-12/plan', {
      text: await w.planFor('CLAIM-12', 'From the newer plan.'),
      shown: read,
    });
    expect(save).toMatchObject({ status: 409, body: { error: 'plan_changed', reason: CHANGED } });
    const approval = await w.post('/api/slices/CLAIM-12/plan/approve', read);
    expect(approval).toMatchObject({ status: 409, body: { error: 'plan_changed' } });
    expect([w.stored('CLAIM-12'), w.stored('CLAIM-13')]).toEqual(before);
  });
});

describe('second review, I6: an approval is of one plan, beside it, by its hash', () => {
  test('approving one plan never writes over the approval of another, and choosing the older plan shows its own approval', async () => {
    const w = world(A());
    // With a specification, so that the examples and their ids are the same under either story.
    await w.specify('CLAIM-12', 'Out of scope');
    const older = await w.keepPlan('CLAIM-12', 'The older plan.');
    await w.approve('CLAIM-12');
    w.scope('CLAIM-12', false);
    const newer = await w.keepPlan('CLAIM-13', 'The newer plan.');
    w.scope('CLAIM-12', true);
    expect((await w.plan('CLAIM-12')).plan?.approval.current).toBe(false);
    const olderApproval = w.each('CLAIM-12').filter((one) => one.includes('rangefinder:plan-approval'));
    expect(olderApproval).toHaveLength(1);

    await w.approve('CLAIM-12');
    // Beside the plan it approves, on CLAIM-13; the other's is as it was.
    expect(w.stored('CLAIM-13')).toContain(`Plan ${newer.plan?.hash} approved`);
    untouched(w, 'CLAIM-12', olderApproval);
    expect(w.stored('CLAIM-12')).toContain(`Plan ${older.plan?.hash} approved`);
    expect((await w.plan('CLAIM-12')).plan).toMatchObject({
      hash: newer.plan?.hash,
      approval: { current: true },
    });

    const choose = async (story: string) => {
      const choice = (await w.slice('CLAIM-12')).noteChoices?.find((one) => one.story === story);
      const done = await w.post('/api/slices/CLAIM-12/notes/keep', { kind: 'plan', story, id: choice?.id });
      expect(done.status).toBe(200);
      w.later();
    };
    await choose('CLAIM-12');
    expect((await w.plan('CLAIM-12')).plan).toMatchObject({
      hash: older.plan?.hash,
      approval: { current: true },
    });
    await choose('CLAIM-13');
    expect((await w.plan('CLAIM-12')).plan).toMatchObject({
      hash: newer.plan?.hash,
      approval: { current: true },
    });
    // Two approvals, one beside each plan, and neither was ever written over.
    expect(w.stored('CLAIM-12').match(/rangefinder:plan-approval/g)).toHaveLength(1);
    expect(w.stored('CLAIM-13').match(/rangefinder:plan-approval/g)).toHaveLength(1);
  });
});

describe('second review, I5: a gate-log line that could not be written is never silent', () => {
  test('the act stands, the answer carries a notice, and it is logged server-side', async () => {
    const w = world(A());
    await w.flag('CLAIM-12', 'off', 'Dark.');
    const logged: unknown[] = [];
    const app = createApp(w.deps, { logError: (error) => logged.push(error), releasePack: { keptMs: 0 } });
    w.fake.failWhen((call) => call.method !== 'GET' && call.body.includes('rangefinder:gate-log'), 503);
    const res = await app.request('/api/slices/CLAIM-12/proof/flag', {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({
        rung: 'testers',
        audience: null,
        note: 'On for testers.',
        rehearsed: null,
        rehearsalNote: '',
        reason: 'Agreed.',
      }),
    });
    expect(res.status).toBe(200);
    expect(decodeURIComponent(res.headers.get('x-rangefinder-notice') ?? '')).toBe(
      'Recorded; its gate-log line could not be written: the tracker could not be reached or refused the write.',
    );
    expect(logged.map(String).join(' ')).toMatch(
      /gate log: Recorded; its gate-log line could not be written/,
    );
    w.later();
    expect((await w.proof('CLAIM-12')).flag.steps.map((step) => step.rung)).toEqual(['off', 'testers']);
    expect((await w.gate('CLAIM-12')).join(' ')).not.toMatch(/testers/);
  });

  test('a slice held by a move says so in the notice, with the refusal’s own words', async () => {
    const w = world(A());
    await w.flag('CLAIM-12', 'off', 'Dark.');
    const refusing = {
      ...w.deps,
      trackerWriter: {
        ...w.writer,
        createTasks: w.writer.createTasks.bind(w.writer),
        upsertNote: async (key: string, note: Parameters<typeof w.writer.upsertNote>[1]) => {
          if (note.marker === 'gate-log') throw new SliceStoriesRefusedError('slice_busy', { slice: key });
          return w.writer.upsertNote(key, note);
        },
      },
    } as Deps;
    const outcome = await recordGateLine(refusing, 'CLAIM-12', 'An act', ana);
    expect(outcome.written).toBe(false);
    expect(outcome).toEqual({
      written: false,
      why: 'This slice is being moved or written to by another request just now. Nothing was written. Try again shortly.',
    });
  });

  for (const grouped of [true, false]) {
    test(`six acts on one slice at once keep six lines (stories shown as one slice: ${grouped ? 'on' : 'off'})`, async () => {
      const w = world(A(), { grouped });
      await Promise.all(
        [1, 2, 3, 4, 5, 6].map((n) =>
          recordGate(w.deps, 'CLAIM-12', `Act ${n}`, { ...ana, name: `Person ${n}` }),
        ),
      );
      w.later();
      expect((await w.gate('CLAIM-12')).sort()).toEqual([
        'Act 1',
        'Act 2',
        'Act 3',
        'Act 4',
        'Act 5',
        'Act 6',
      ]);
    });
  }
});

describe('lists read from several stories', () => {
  test('the same line in the same minute on two stories is two entries, and both are kept by a write', async () => {
    const w = world(A());
    const line = { title: T, under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'] };
    w.place('CLAIM-12', 'gate-log', '2026-11-20 09:05  Priya Shah: Evidence recorded', line);
    w.place('CLAIM-13', 'gate-log', '2026-11-20 09:05  Priya Shah: Evidence recorded', line);
    expect(await w.gate('CLAIM-12')).toEqual(['Evidence recorded', 'Evidence recorded']);
    await w.flag('CLAIM-12', 'off', 'Dark.');
    expect((await w.gate('CLAIM-13')).filter((what) => what === 'Evidence recorded')).toHaveLength(2);
    // Read again and again, an entry written with its id on one story and again on another is one.
    await w.flag('CLAIM-12', 'testers', 'On for testers.');
    w.scope('CLAIM-12', false);
    await w.flag('CLAIM-13', 'group', 'A pilot group.');
    w.scope('CLAIM-12', true);
    const log = await w.gate('CLAIM-12');
    expect(log.filter((what) => what === 'Evidence recorded')).toHaveLength(2);
    expect(new Set(log).size).toBe(log.length - 1);
  });

  test('a damaged note on one story does not hide the others: the good entries are read, the damaged note is named with its story, and a write goes to the lead’s own note', async () => {
    const w = world(A());
    await w.flag('CLAIM-12', 'off', 'Dark.');
    await w.evidence('CLAIM-12', 'test');
    await w.evidence('CLAIM-12', 'production');
    await w.decide('CLAIM-12', 'On the lead');
    w.scope('CLAIM-12', false);
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    await w.evidence('CLAIM-13', 'pre-production');
    await w.evidence('CLAIM-13', 'production');
    await w.decide('CLAIM-13', 'On the other story');
    w.scope('CLAIM-12', true);
    // Someone types over the data of each of CLAIM-13's notes.
    for (const comment of w.fake.comments('CLAIM-13')) {
      const body = adfToExactText(comment.body);
      if (!/rangefinder:(flag|proof:production|proof:pre-production|release-decision)$/.test(body)) continue;
      comment.body = textToAdf(body.replace(/^\{.*\}$/m, '{"typed":"over"'));
    }
    const damaged = w.each('CLAIM-13');
    w.later();
    const proof = await w.proof('CLAIM-12');
    expect(proof.flag.steps.map((step) => step.rung)).toEqual(['off']);
    // In pre-production the only note is the damaged one: that environment is not known, and says so.
    expect(cells(proof).sort()).toEqual(['production', 'test']);
    expect(proof.notes.join(' ')).toMatch(/pre-production.*could not read|could not read.*pre-production/);
    const decisions = await readDecisions(w.deps.tracker, 'CLAIM-12');
    expect(decisions.decisions.map((one) => one.reason)).toEqual(['On the lead']);
    expect(decisions.damaged?.map((one) => one.on)).toEqual(['CLAIM-13']);
    // The proof page names each damaged note with its story, beside what it does show.
    expect(proof.notes.join(' ')).toMatch(
      /A proof note for production on CLAIM-13 could not be read.*only what this slice’s other notes hold for production is shown/,
    );
    expect(proof.notes.join(' ')).toMatch(
      /A record of the flag on CLAIM-13 could not be read.*only the steps in this slice’s other records of the flag are shown/,
    );
    const said = ((await w.slice('CLAIM-12')).storyNotes ?? []).join(' ');
    expect(said).toContain(
      'CLAIM-13 holds evidence in production, the record of its flag and release decisions that cannot be read (written by a newer version, or damaged). What this slice’s other notes of the same kind hold is read and used; nothing is written over that note. Repair it or remove it on CLAIM-13.',
    );

    await w.flag('CLAIM-12', 'testers', 'On for testers, again.');
    await w.evidence('CLAIM-12', 'production');
    await w.decide('CLAIM-12', 'After the damage');
    untouched(w, 'CLAIM-13', damaged);
    const after = await w.proof('CLAIM-13');
    expect(after.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers']);
    expect(cells(after).sort()).toEqual(['production', 'test']);
    expect(
      (await readDecisions(w.deps.tracker, 'CLAIM-12')).decisions.map((one) => one.reason).sort(),
    ).toEqual(['After the damage', 'On the lead']);
  });
});

describe('example ids', () => {
  test('with a specification the ids stay put after the lead leaves, and an edit does not start a second specification under new ids', async () => {
    const w = world(A());
    await w.specify('CLAIM-12', 'Kept under 12');
    await w.evidence('CLAIM-12', 'test');
    const ids = (await w.slice('CLAIM-12')).slice.examples.map((example) => example.id);
    expect(ids).toEqual(['CLAIM-12-E1']);
    w.scope('CLAIM-12', false);
    expect((await w.slice('CLAIM-13')).slice.examples.map((example) => example.id)).toEqual(ids);
    expect(cells(await w.proof('CLAIM-13'))).toEqual(['test']);
    await w.specify('CLAIM-13', 'Kept under 13');
    const page = await w.spec('CLAIM-13');
    expect(page.specification?.sliceKey).toBe('CLAIM-12');
    expect(page.specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 12',
      'Kept under 13',
    ]);
    expect((await w.slice('CLAIM-13')).slice.examples.map((example) => example.id)).toEqual(ids);
    // Evidence recorded now is for the same ids, and joins what was there.
    await w.evidence('CLAIM-13', 'production');
    w.scope('CLAIM-12', true);
    expect((await w.slice('CLAIM-12')).slice.examples.map((example) => example.id)).toEqual(ids);
    expect(cells(await w.proof('CLAIM-12')).sort()).toEqual(['production', 'test']);
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).not.toMatch(/no longer match/);
  });
});

describe('what it costs the tracker', () => {
  const listings = (w: World) =>
    w.fake.calls.filter((call) => call.method === 'GET' && call.path.includes('/comment')).length;
  const scans = (w: World) =>
    w.fake.calls.filter((call) =>
      String((call.body as { jql?: string } | undefined)?.jql).endsWith('ORDER BY key DESC'),
    ).length;
  const writes = (calls: World['fake']['calls']) =>
    calls.filter(
      (call) => (call.method === 'POST' && call.path.endsWith('/comment')) || call.method === 'PUT',
    ).length;

  test('a slice’s page lists each story’s comments once for everything on it', async () => {
    const w = world(A());
    await w.keepPlan('CLAIM-12', 'A plan.');
    await w.evidence('CLAIM-12', 'test');
    w.later();
    const [before, scanned, calls] = [listings(w), scans(w), w.fake.calls.length];
    // Everything the page asks for, as the browser asks: at once.
    await Promise.all([
      w.slice('CLAIM-12'),
      w.plan('CLAIM-12'),
      w.proof('CLAIM-12'),
      w.spec('CLAIM-12'),
      w.gate('CLAIM-12'),
    ]);
    expect({
      listings: listings(w) - before,
      scans: scans(w) - scanned,
      requests: w.fake.calls.length - calls,
    }).toEqual({ listings: 2, scans: 1, requests: 17 });
  });

  test('the first write on a two-story slice writes the note and one pointer; every later write writes the note alone', async () => {
    const w = world(A());
    const cost = async (work: () => Promise<unknown>) => {
      w.later();
      const [calls, at] = [w.fake.calls.length, listings(w)];
      await work();
      const made = w.fake.calls.slice(calls);
      return { writes: writes(made), listings: listings(w) - at, requests: made.length };
    };
    const note = (text: string) => ({ actor: ana, marker: 'plan', text });
    // The writer alone. The first note: the story's title, the stories, each story's comments,
    // the note, and the pointer on the other story (and, once, who the account is and the fields).
    expect(await cost(() => w.writer.upsertNote('CLAIM-12', note('First.')))).toEqual({
      writes: 2,
      listings: 2,
      requests: 8,
    });
    // Every later one: the same reading and one write. The pointer is there and is left alone.
    expect(await cost(() => w.writer.upsertNote('CLAIM-12', note('Second.')))).toEqual({
      writes: 1,
      listings: 2,
      requests: 5,
    });
    // Through the server: evidence, with its reading back and its line in the gate log.
    const evidence = {
      exampleId: 'CLAIM-12-E1',
      environment: 'production',
      result: 'passed',
      flag: 'on',
      note: '',
    };
    expect(await cost(() => w.post('/api/slices/CLAIM-12/proof/evidence', evidence))).toEqual({
      writes: 2,
      listings: 14,
      requests: 23,
    });
  });
});

describe('second review, I4: a release with a platform story that is out of scope', () => {
  const stories = () => [
    ...A(),
    story('CLAIM-30', '[iOS] Upload a photo'),
    story('CLAIM-31', '[And] Upload a photo'),
    // Never in view, and never written to: nothing says which slice it is a story of.
    story('CLAIM-40', '[iOS] Never in view', { labels: [] }),
  ];
  const pack = async (w: World) =>
    ReleasePackResponseSchema.parse(await w.get(`/api/releases/${RELEASE_VERSION.id}`));
  const decide = async (w: World) =>
    w.post(`/api/releases/${RELEASE_VERSION.id}/decision`, {
      decision: 'release',
      reason: 'Go.',
      packHash: (await pack(w)).hash,
      // Specify is on here and no slice has health signals: the gate is answered, as it asks.
      comment: 'Health signals are written next week.',
      gates: ['health-signals-before-release'],
    });

  test('the story is listed inside its slice’s item, once; the decision is written on that slice', async () => {
    const w = world(stories(), { release: ['CLAIM-12', 'CLAIM-13', 'CLAIM-30'] });
    await w.flag('CLAIM-12', 'off', 'Dark.');
    w.scope('CLAIM-12', false);
    const page = await pack(w);
    expect(page.items.map((item) => item.key)).toEqual(['CLAIM-13', 'CLAIM-30']);
    const item = page.items.find((one) => one.key === 'CLAIM-13');
    expect(item?.stories?.map((one) => [one.key, one.inRelease, one.left ?? false])).toEqual([
      ['CLAIM-13', true, false],
      ['CLAIM-12', true, true],
    ]);
    expect(item?.reason).toMatch(
      /CLAIM-12 carries this release and is no longer shown as part of this slice \(out of scope, or in a status that is left out\): it is counted here, with its slice\./,
    );
    // What was recorded when it led is read: the flag is known to be off.
    expect(item?.rung).toBe('off');
    expect(page.canDecide).toBe(true);
    expect(page.leftOut).toBeUndefined();
    const done = await decide(w);
    expect(done.status).toBe(200);
    w.later();
    expect((await readDecisions(w.deps.tracker, 'CLAIM-13')).decisions).toHaveLength(1);
    expect((await readDecisions(w.deps.tracker, 'CLAIM-30')).decisions).toHaveLength(1);
    expect((await pack(w)).decisions[0]).toMatchObject({ slices: 2, of: 2, current: true });
  });

  test('a story no slice can be read for is named, with why, and left out; the rest of the release is decided, and the count says so', async () => {
    const w = world(stories(), { release: ['CLAIM-12', 'CLAIM-13', 'CLAIM-30', 'CLAIM-40'] });
    const page = await pack(w);
    expect(page.items.map((item) => [item.key, item.group])).toEqual([
      ['CLAIM-12', expect.any(String)],
      ['CLAIM-30', expect.any(String)],
      ['CLAIM-40', 'attention'],
    ]);
    const why =
      'It is not among the stories that are read (outside tracker.scope, or in a status that is left out) and no note says which slice it is a story of, so there is no story a decision for it can be kept on.';
    expect(page.leftOut).toEqual([{ key: 'CLAIM-40', why }]);
    expect(page.canDecide).toBe(true);
    expect(page.whyNot).toBeNull();
    expect(page.notes.join(' ')).toMatch(
      /A decision is written on 2 slices of this release and not on CLAIM-40: /,
    );
    const done = await decide(w);
    expect(done.status).toBe(200);
    expect((done.body as { leftOut?: unknown }).leftOut).toEqual([{ key: 'CLAIM-40', why }]);
    w.later();
    for (const key of ['CLAIM-12', 'CLAIM-30']) {
      expect((await readDecisions(w.deps.tracker, key)).decisions).toHaveLength(1);
    }
    expect(w.fake.comments('CLAIM-40')).toEqual([]);
    expect((await pack(w)).decisions[0]).toMatchObject({ slices: 2, of: 2, current: true });
  });

  test('with no slice that can hold it the decision is refused, under a name that says so', async () => {
    const w = world(stories(), { release: ['CLAIM-40'] });
    const page = await pack(w);
    expect(page.canDecide).toBe(false);
    expect(page.whyNot).toMatch(/^No slice of this release can hold a decision: CLAIM-40 /);
    const refused = await decide(w);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('decision_has_no_slice');
    expect(String(refused.body.reason)).toMatch(/CLAIM-40/);
  });
});

describe('a write carries what the page showed of the slice', () => {
  const header = (shown: unknown) => ({
    'x-rangefinder-slice-shown': encodeURIComponent(JSON.stringify(shown)),
  });
  const step = {
    rung: 'off',
    audience: null,
    note: 'Dark.',
    rehearsed: null,
    rehearsalNote: '',
    reason: 'Agreed.',
  };

  test('a story joined, a story left, or the title edited since the page was read: nothing is written, and the answer says what the slice is now', async () => {
    const w = world([...A(), story('CLAIM-14', '[Web] Status polling', { labels: [] })]);
    const read = (await w.slice('CLAIM-12')).sliceShown;
    expect(read).toEqual({ title: T, members: ['CLAIM-12', 'CLAIM-13'] });
    const tried = async (now: unknown) => {
      const refused = await w.post('/api/slices/CLAIM-12/proof/flag', step, header(read));
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({
        error: 'grouping_changed',
        reason:
          'The stories of this slice, or its title, changed after this page was read: nothing was written. Read the page again and repeat what you did.',
        now,
      });
      for (const key of ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']) expect(w.fake.comments(key)).toEqual([]);
    };
    w.scope('CLAIM-14', true);
    await tried({ title: T, members: ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'] });
    w.scope('CLAIM-14', false);
    w.scope('CLAIM-13', false);
    await tried({ title: T, members: ['CLAIM-12'] });
    w.scope('CLAIM-13', true);
    w.retitle('CLAIM-12', '[And] Status pooling');
    w.retitle('CLAIM-13', '[iOS] Status pooling');
    await tried({ title: 'status pooling', members: ['CLAIM-12', 'CLAIM-13'] });
    // As the page showed it, it is written.
    w.retitle('CLAIM-12', '[And] Status polling');
    w.retitle('CLAIM-13', '[iOS] Status polling');
    expect((await w.post('/api/slices/CLAIM-12/proof/flag', step, header(read))).status).toBe(200);
  });

  test('with stories not shown as one slice nothing is compared and nothing more is read', async () => {
    const w = world(A(), { grouped: false });
    expect((await w.slice('CLAIM-12')).sliceShown).toBeUndefined();
    w.later();
    const plain = await w.post('/api/slices/CLAIM-12/proof/flag', step);
    w.later();
    const before = w.fake.calls.length;
    const sent = await w.post(
      '/api/slices/CLAIM-13/proof/flag',
      step,
      header({ title: 'x', members: ['CLAIM-9'] }),
    );
    expect([plain.status, sent.status]).toEqual([200, 200]);
    const withHeader = w.fake.calls.length - before;
    w.later();
    const again = w.fake.calls.length;
    await w.post('/api/slices/CLAIM-13/proof/flag', { ...step, rung: 'testers', note: 'On.' });
    // The same act with and without the header costs the tracker the same.
    expect(withHeader).toBe(w.fake.calls.length - again);
  });
});

describe('third review: taking up is a copy, never a move', () => {
  const typo = () =>
    world([story('CLAIM-12', '[And] Status poling'), story('CLAIM-13', '[iOS] Status poling')]);
  const fix = (w: World) => {
    w.retitle('CLAIM-12', '[And] Status polling');
    w.retitle('CLAIM-13', '[iOS] Status polling');
  };
  const OLD = { title: 'status poling', under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'] };
  const takeUpPost = (w: World, title: string | null) =>
    w.post('/api/slices/CLAIM-12/notes/take-up', { title });

  test('every original stays byte for byte; the slice gets copies; an approval is not carried; a second taking up adds nothing', async () => {
    const w = typo();
    await w.records('CLAIM-12', 'status polling');
    const whole = await w.shows('CLAIM-12');
    fix(w);
    const before = [w.each('CLAIM-12'), w.each('CLAIM-13')];
    const offer = (await w.slice('CLAIM-12')).noteTakeUp;
    expect(offer?.title).toBe('status poling');
    // What will be copied is shown: kinds, stories, who made them and when; and that it is a copy.
    expect(offer?.says).toMatch(/copies/);
    expect(offer?.items.join('\n')).toMatch(/a plan on CLAIM-12, by Demo User on \d{4}-\d{2}-\d{2}$/m);
    expect(offer?.items.join('\n')).toMatch(/the approval of its plan on CLAIM-12.*not copied/);

    const done = await takeUpPost(w, 'status poling');
    expect(done.status).toBe(200);
    w.later();
    untouched(w, 'CLAIM-12', before[0] ?? []);
    untouched(w, 'CLAIM-13', before[1] ?? []);
    expect(await w.shows('CLAIM-13')).toEqual({ ...whole, approved: false, log: whole.log + 1 });
    const plan = await w.plan('CLAIM-12');
    expect(plan.notices.join(' ')).toMatch(
      /This plan was taken up by Demo User on \d{4}-\d{2}-\d{2} from CLAIM-12, where it was approved by Demo User.*This copy is not approved: it needs its own approval\./,
    );
    expect((await w.gate('CLAIM-12'))[0]).toMatch(
      /^Notes made under the title ‘status poling’ taken up as copies: \d+ copied, 1 not copied \(an approval is never carried\)$/,
    );
    // Nothing is left to take up, and asking again writes nothing.
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
    const stored = [w.stored('CLAIM-12'), w.stored('CLAIM-13')];
    const again = await takeUpPost(w, 'status poling');
    expect(again).toMatchObject({ status: 409, body: { error: 'nothing_to_take_up' } });
    expect([w.stored('CLAIM-12'), w.stored('CLAIM-13')]).toEqual(stored);
  });

  test('the offer stays after ordinary writes, and what is taken up joins what the slice has made since', async () => {
    const w = typo();
    await w.flag('CLAIM-12', 'off', 'Dark.');
    await w.decide('CLAIM-12', 'Before the fix');
    fix(w);
    await w.flag('CLAIM-12', 'off', 'Dark, recorded again after the fix.');
    await w.decide('CLAIM-12', 'After the fix');
    expect((await w.slice('CLAIM-12')).noteTakeUp?.title).toBe('status poling');
    expect((await takeUpPost(w, 'status poling')).status).toBe(200);
    w.later();
    const shown = await w.shows('CLAIM-12');
    expect(shown.decisions).toEqual(['After the fix', 'Before the fix']);
    expect(shown.flag).toEqual(['off', 'off']);
    // And a write after it keeps all of it.
    await w.flag('CLAIM-12', 'testers', 'On.');
    expect((await w.shows('CLAIM-13')).flag).toEqual(['off', 'off', 'testers']);
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
  });

  test('while a story in scope still carries the old title nothing can be taken up or chosen: those are another slice’s records', async () => {
    const w = world([
      ...A(),
      story('CLAIM-30', '[iOS] Upload a photo'),
      story('CLAIM-31', '[And] Upload a photo'),
    ]);
    await w.records('CLAIM-30', 'upload a photo');
    const theirs = await w.shows('CLAIM-31');
    w.retitle('CLAIM-30', '[Web] Status polling');
    const page = await w.slice('CLAIM-12');
    expect(page.noteTakeUp).toBeUndefined();
    expect(page.noteChoices).toBeUndefined();
    expect(page.storyNotes?.join(' ')).toMatch(
      /CLAIM-31 still carries that title: these are that slice’s records, and nothing of them can be taken up here\./,
    );
    const stored = ['CLAIM-12', 'CLAIM-13', 'CLAIM-30', 'CLAIM-31'].map((key) => w.stored(key));
    const refused = await takeUpPost(w, 'upload a photo');
    expect(refused).toMatchObject({ status: 409, body: { error: 'title_still_used' } });
    expect(String(refused.body.reason)).toMatch(/CLAIM-31/);
    const apart = await w.deps.tracker.notesApart?.('CLAIM-12');
    const plan = apart?.notCounted.find((note) => note.marker === 'plan');
    const chosen = await w.post('/api/slices/CLAIM-12/notes/keep', {
      kind: 'plan',
      story: 'CLAIM-30',
      id: plan?.id,
    });
    expect(chosen).toMatchObject({ status: 409, body: { error: 'title_still_used' } });
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-30', 'CLAIM-31'].map((key) => w.stored(key))).toEqual(stored);
    expect(await w.shows('CLAIM-31')).toEqual(theirs);
    // Once no story carries that title any more they are nobody's, and are offered.
    w.retitle('CLAIM-31', '[And] Something else entirely');
    expect((await w.slice('CLAIM-12')).noteTakeUp?.title).toBe('upload a photo');
  });

  test('taking up never changes which plan is the slice’s: a plan the slice made after the title changed stays, unapproved; the old approved one is a choice, and arrives unapproved', async () => {
    const w = typo();
    await w.specify('CLAIM-12', 'Out of scope');
    const older = await w.keepPlan('CLAIM-12', 'The old plan, approved.');
    await w.approve('CLAIM-12');
    fix(w);
    await w.specify('CLAIM-12', 'Out of scope, again');
    await w.keepPlan('CLAIM-12', 'The plan made after the fix.');
    expect((await takeUpPost(w, 'status poling')).status).toBe(200);
    w.later();
    const after = await w.plan('CLAIM-12');
    expect(after.plan?.plan.approach).toBe('The plan made after the fix.');
    expect(after.plan?.approval?.current ?? false).toBe(false);
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
    // The old one is still where it was, and can be chosen: a copy, not approved, saying the original was.
    const choice = (await w.slice('CLAIM-12')).noteChoices?.find((one) => one.kind === 'plan');
    expect(choice?.label).toBe('Use the plan on CLAIM-12 made under the title ‘status poling’');
    const original = w.each('CLAIM-12').filter((one) => one.includes('The old plan, approved.'));
    const chosen = await w.post('/api/slices/CLAIM-12/notes/keep', {
      kind: 'plan',
      story: 'CLAIM-12',
      id: choice?.id,
    });
    expect(chosen.status).toBe(200);
    w.later();
    untouched(w, 'CLAIM-12', original);
    const then = await w.plan('CLAIM-12');
    expect(then.plan?.hash).toBe(older.plan?.hash);
    expect(then.plan?.approval?.current ?? false).toBe(false);
    expect(then.notices.join(' ')).toMatch(/where it was approved by Demo User.*needs its own approval/);
  });

  test('who made a note is not rewritten: a copy is by whoever made the original, at the time they made it, and says who took it up', async () => {
    const w = world(A());
    w.place(
      'CLAIM-12',
      'plan',
      await w.planFor('CLAIM-12', 'Priya’s plan.'),
      OLD,
      '2026-11-01T10:00:00.000Z',
    );
    w.place(
      'CLAIM-13',
      'gate-log',
      '2026-11-01 10:00  Priya Shah: Plan submitted',
      OLD,
      '2026-11-01T10:00:00.000Z',
    );
    expect((await takeUpPost(w, 'status poling')).status).toBe(200);
    w.later();
    expect((await w.plan('CLAIM-12')).plan?.submittedBy).toBe('Priya Shah');
    const note = await w.deps.tracker.getNote('CLAIM-12', 'plan');
    expect(note?.stories).toMatchObject({
      at: '2026-11-01T10:00:00.000Z',
      recorded: { taken: { by: 'Demo User' }, at: Date.parse('2026-11-01T10:00:00.000Z') },
    });
    expect(await w.gate('CLAIM-12')).toContain('Plan submitted');
    // Choosing between two of the slice's own plans rewrites one where it is, and keeps who made it.
    w.place(
      'CLAIM-13',
      'plan',
      await w.planFor('CLAIM-12', 'Sam’s plan.'),
      { ...OLD, title: T },
      '2026-11-02T10:00:00.000Z',
    );
    w.later();
    expect((await w.plan('CLAIM-12')).plan?.plan.approach).toBe('Sam’s plan.');
    const mine = (await w.slice('CLAIM-12')).noteChoices?.find((one) => one.story === 'CLAIM-12');
    await w.post('/api/slices/CLAIM-12/notes/keep', { kind: 'plan', story: 'CLAIM-12', id: mine?.id });
    w.later();
    const chosen = await w.plan('CLAIM-12');
    expect(chosen.plan?.plan.approach).toBe('Priya’s plan.');
    expect(chosen.plan?.submittedBy).toBe('Priya Shah');
  });

  test('notes from before grouping are taken up the same way, once, and do not come and go with scope', async () => {
    const w = world(A());
    w.place(
      'CLAIM-13',
      'gate-log',
      '2026-10-01 09:00  Priya Shah: Plan approved',
      null,
      '2026-10-01T09:00:00.000Z',
    );
    w.place(
      'CLAIM-13',
      'plan',
      await w.planFor('CLAIM-12', 'From before.'),
      null,
      '2026-10-01T09:00:00.000Z',
    );
    // With a note under the title on the slice, the old ones do not count even while CLAIM-13 is alone.
    await w.flag('CLAIM-12', 'off', 'Dark.');
    w.scope('CLAIM-12', false);
    expect((await w.plan('CLAIM-13')).plan).toBeNull();
    w.scope('CLAIM-12', true);
    const page = await w.slice('CLAIM-12');
    expect(page.storyNotes?.join(' ')).toMatch(
      /CLAIM-13 holds .*written before notes said which slice they were for/,
    );
    expect(page.noteTakeUp).toMatchObject({
      title: null,
      label: 'Take up the notes written before stories were shown as one slice',
    });
    const before = w.each('CLAIM-13');
    expect((await takeUpPost(w, null)).status).toBe(200);
    w.later();
    untouched(w, 'CLAIM-13', before);
    expect((await w.plan('CLAIM-12')).plan?.plan.approach).toBe('From before.');
    expect(await w.gate('CLAIM-12')).toContain('Plan approved');
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
  });

  test('a taking up that fails part way is logged with what was and was not copied, and can be finished', async () => {
    const w = typo();
    await w.flag('CLAIM-12', 'off', 'Dark.');
    await w.decide('CLAIM-12', 'Before the fix');
    await w.evidence('CLAIM-12', 'test');
    fix(w);
    w.fake.failWhen(
      (call) => call.method === 'POST' && call.body.includes('rangefinder:release-decision'),
      503,
    );
    const failed = await takeUpPost(w, 'status poling');
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('taken_up_in_part');
    w.later();
    expect((await w.gate('CLAIM-12'))[0]).toMatch(
      /^Notes made under the title ‘status poling’ taken up as copies: \d+ copied, 1 not copied \(the tracker could not be written to: take them up again\)$/,
    );
    expect((await w.slice('CLAIM-12')).noteTakeUp?.title).toBe('status poling');
    expect((await takeUpPost(w, 'status poling')).status).toBe(200);
    w.later();
    const shown = await w.shows('CLAIM-12');
    expect(shown).toMatchObject({ decisions: ['Before the fix'], flag: ['off'], evidence: ['test'] });
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
  });
});

describe('third review: a damaged note on the lead is never written over, and the slice’s own is kept beside it', () => {
  const LINE = { title: T, under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'] };
  const DAMAGED = 'Typed over by hand.\n{"typed":"over"';
  const count = (w: World, key: string, marker: string) =>
    w.each(key).filter((one) => one.includes(`rangefinder:${marker}"`)).length;
  type Kind = {
    marker: string;
    act: (w: World, n: number) => Promise<unknown>;
    read: (w: World) => Promise<unknown>;
    after: [unknown, unknown];
  };
  const kinds: Record<string, Kind> = {
    'the record of the flag': {
      marker: 'flag',
      act: (w, n) => w.flag('CLAIM-12', n === 1 ? 'off' : 'testers', 'A step.'),
      read: async (w) => (await w.proof('CLAIM-13')).flag.steps.map((step) => step.rung),
      after: [['off'], ['off', 'testers']],
    },
    'evidence in an environment': {
      marker: 'proof:test',
      act: (w) => w.evidence('CLAIM-12', 'test'),
      read: async (w) => cells(await w.proof('CLAIM-13')),
      after: [['test'], ['test']],
    },
    'release decisions': {
      marker: 'release-decision',
      act: (w, n) => w.decide('CLAIM-12', `Decision ${n}`),
      read: async (w) =>
        (await readDecisions(w.deps.tracker, 'CLAIM-13')).decisions.map((one) => one.reason).sort(),
      after: [['Decision 1'], ['Decision 1', 'Decision 2']],
    },
    'the plan': {
      marker: 'plan',
      act: (w, n) => w.keepPlan('CLAIM-12', `Plan ${n}.`),
      read: async (w) => (await w.plan('CLAIM-13')).plan?.plan.approach ?? null,
      after: ['Plan 1.', 'Plan 2.'],
    },
    'the specification': {
      marker: 'specification-v1',
      act: (w, n) => w.specify('CLAIM-12', `Out of scope ${n}`),
      read: async (w) =>
        (await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.text) ?? null,
      after: [['Out of scope 1'], ['Out of scope 1', 'Out of scope 2']],
    },
    'why this position': {
      marker: 'position-why',
      act: async (w, n) => {
        const answer = await w.post('/api/slices/CLAIM-12/position-why', { why: `Why ${n}` });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) =>
        ((await w.get('/api/slices/CLAIM-13/position-why')) as { positionWhy: { why: string } | null })
          .positionWhy?.why ?? null,
      after: ['Why 1', 'Why 2'],
    },
    'the expectation': {
      marker: 'learn-expectation',
      act: async (w, n) => {
        const answer = await w.post('/api/slices/CLAIM-12/learn/expectation', {
          lines: [{ expect: `Expect ${n}` }],
          reviewOn: '2030-01-10',
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) =>
        (
          (await w.get('/api/slices/CLAIM-13/learn')) as {
            expectation: { lines: Array<{ expect: string }> } | null;
          }
        ).expectation?.lines[0]?.expect ?? null,
      after: ['Expect 1', 'Expect 2'],
    },
    'the Learn decision': {
      marker: 'learn-decision',
      act: async (w, n) => {
        const answer = await w.post('/api/slices/CLAIM-12/learn/decision', {
          decision: 'continue',
          why: `Decision ${n}`,
          seen: [],
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) =>
        (
          (await w.get('/api/slices/CLAIM-13/learn')) as {
            decision: { current: { why: string } | null };
          }
        ).decision.current?.why ?? null,
      after: ['Decision 1', 'Decision 2'],
    },
    'the shape': {
      marker: 'shape',
      act: async (w, n) => {
        const answer = await w.post('/api/slices/CLAIM-12/shape', {
          type: 'set-name',
          role: 'designer',
          name: `Name ${n}`,
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) =>
        ((await w.get('/api/slices/CLAIM-13/shape')) as { shape: { designer?: string } | null }).shape
          ?.designer ?? null,
      after: ['Name 1', 'Name 2'],
    },
    'the slice card': {
      marker: 'slice-card',
      act: async (w, n) => {
        const answer = await w.post('/api/slices/CLAIM-12/card', {
          tier: 'must-have',
          tierWhy: `Tier ${n}`,
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) =>
        ((await w.get('/api/slices/CLAIM-13/card')) as { card: { tierWhy?: string } | null }).card?.tierWhy ??
        null,
      after: ['Tier 1', 'Tier 2'],
    },
    'a why on a line of the specification': {
      marker: 'specification-v1',
      act: async (w, n) => {
        const { revision } = await w.spec('CLAIM-12');
        const operation =
          n === 1
            ? { type: 'add-out-of-scope', text: 'Refunds', laterSlice: null, why: 'Why 1' }
            : { type: 'set-why', on: 'out-of-scope', id: 'O1', why: 'Why 2' };
        const answer = await w.post('/api/slices/CLAIM-12/specify', { revision, operation });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        w.later();
      },
      read: async (w) => (await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.why) ?? null,
      after: [['Why 1'], ['Why 2']],
    },
  };
  for (const [name, kind] of Object.entries(kinds)) {
    test(`${name}: recorded twice with a damaged note there, there are two comments of the kind and never more, the damaged one as it was, and what was recorded is read back`, async () => {
      const w = world(A());
      w.place('CLAIM-12', kind.marker, DAMAGED, LINE, '2026-11-01T00:00:00.000Z');
      const damaged = w.each('CLAIM-12');
      const before = w.fake.calls.length;
      await kind.act(w, 1);
      expect(await kind.read(w)).toEqual(kind.after[0]);
      expect(count(w, 'CLAIM-12', kind.marker)).toBe(2);
      // One act is a handful of requests, not a storm of retries.
      expect(w.fake.calls.length - before).toBeLessThan(80);
      await kind.act(w, 2);
      expect(await kind.read(w)).toEqual(kind.after[1]);
      expect(count(w, 'CLAIM-12', kind.marker)).toBe(2);
      untouched(w, 'CLAIM-12', damaged);
      // And the page names the damaged note with its story.
      const said = [
        ...((await w.slice('CLAIM-12')).storyNotes ?? []),
        ...(await w.proof('CLAIM-12')).notes,
        ...(await w.plan('CLAIM-12')).notices,
        ...(await w.spec('CLAIM-12')).notices,
      ].join(' ');
      expect(said).toMatch(/CLAIM-12 .*(cannot|could not) be read/);
    });
  }

  test('an approval: a damaged approval of the same plan is not written over by approving it', async () => {
    const w = world(A());
    await w.specify('CLAIM-12', 'Out of scope');
    const kept = await w.keepPlan('CLAIM-12', 'The plan.');
    w.place('CLAIM-12', 'plan-approval', 'Typed over by hand.', { ...LINE, part: kept.plan?.hash });
    const damaged = w.each('CLAIM-12').filter((one) => one.includes('Typed over by hand.'));
    await w.approve('CLAIM-12');
    untouched(w, 'CLAIM-12', damaged);
    expect((await w.plan('CLAIM-13')).plan?.approval?.current).toBe(true);
    expect(count(w, 'CLAIM-12', 'plan-approval')).toBe(2);
  });

  test('the gate log: lines that are not entries are kept in it; a pointer that cannot be read is left, and a good one put beside it', async () => {
    const w = world(A());
    w.place('CLAIM-12', 'gate-log', 'Somebody’s own remark, not an entry.', LINE);
    w.place('CLAIM-13', 'slice-pointer', 'A pointer whose line was typed over.', null);
    const pointer = w.each('CLAIM-13');
    await w.flag('CLAIM-12', 'off', 'Dark.');
    expect(w.stored('CLAIM-12')).toContain('Somebody’s own remark, not an entry.');
    expect((await w.gate('CLAIM-12')).length).toBe(1);
    untouched(w, 'CLAIM-13', pointer);
    expect(count(w, 'CLAIM-13', 'slice-pointer')).toBe(2);
    await w.flag('CLAIM-12', 'testers', 'On.');
    expect(count(w, 'CLAIM-13', 'slice-pointer')).toBe(2);
  });
});

describe('third review, I5: a release knows a slice of stories by its title', () => {
  test('a decision is still current after the lead leaves scope: the pack is the same pack', async () => {
    const w = world(
      [...A(), story('CLAIM-30', '[iOS] Upload a photo'), story('CLAIM-31', '[And] Upload a photo')],
      {
        release: ['CLAIM-12', 'CLAIM-13', 'CLAIM-30'],
      },
    );
    await w.flag('CLAIM-12', 'off', 'Dark.');
    const pack = async () =>
      ReleasePackResponseSchema.parse(await w.get(`/api/releases/${RELEASE_VERSION.id}`));
    const before = await pack();
    const done = await w.post(`/api/releases/${RELEASE_VERSION.id}/decision`, {
      decision: 'release',
      reason: 'Go.',
      packHash: before.hash,
      // Specify is on here and no slice has health signals: the gate is answered, as it asks.
      comment: 'Health signals are written next week.',
      gates: ['health-signals-before-release'],
    });
    expect(done.status).toBe(200);
    w.later();
    expect((await pack()).decisions[0]).toMatchObject({ current: true, slices: 2, of: 2 });
    w.scope('CLAIM-12', false);
    const after = await pack();
    expect(after.items.map((item) => item.key)).toEqual(['CLAIM-13', 'CLAIM-30']);
    expect(after.hash).toBe(before.hash);
    expect(after.decisions[0]).toMatchObject({ current: true, samePack: true, slices: 2, of: 2 });
  });
});

describe('third review: what the page says of stories it cannot be sure of', () => {
  test('a story named by the slice’s notes that is not there, or cannot be read just now, is said; the page still shows what could be read', async () => {
    const w = world(A());
    await w.flag('CLAIM-12', 'off', 'Dark.');
    w.place('CLAIM-13', 'slice-pointer', 'A pointer.', {
      title: T,
      under: 'CLAIM-12',
      members: ['CLAIM-12', 'CLAIM-13', 'CLAIM-99'],
    });
    w.later();
    expect((await w.slice('CLAIM-12')).storyNotes).toContain(
      'CLAIM-99 is named as part of this slice and could not be read: not found.',
    );
    w.scope('CLAIM-12', false);
    w.fake.failWhen((call) => call.method === 'GET' && call.path.includes('/issue/CLAIM-12/comment'), 500);
    const page = await w.slice('CLAIM-13');
    expect(page.storyNotes).toContain(
      'CLAIM-12 is named as part of this slice and could not be read just now: the tracker refused or failed. What it holds is not shown, and this slice’s lists (its gate log, evidence, flag steps and decisions) are not written until it can be read.',
    );
    w.later();
    expect((await w.proof('CLAIM-13')).flag.steps.map((step) => step.rung)).toEqual(['off']);
  });

  test('a title used again for new work: the story that was finished is named, and what to do', async () => {
    const w = world([
      story('CLAIM-12', '[And] Status polling', {
        status: { name: STAGE_TO_STATUS.released },
        updated: '2026-03-01T10:00:00.000+1100',
      }),
      story('CLAIM-13', '[iOS] Status polling'),
    ]);
    expect((await w.slice('CLAIM-13')).storyNotes).toContain(
      'CLAIM-12 has the same title and was finished on 2026-02-28: its records are being read as this slice’s. If this is new work, give it a different title.',
    );
  });
});

describe('what the boards cost with Specify on', () => {
  test('the Team board reads each slice’s specification: one listing of comments for each story of each slice it shows; the other boards read no notes', async () => {
    const w = world([
      ...A(),
      story('CLAIM-30', '[iOS] Upload a photo'),
      story('CLAIM-31', '[And] Upload a photo'),
      story('CLAIM-40', 'A plain story'),
    ]);
    await w.specify('CLAIM-12', 'x');
    const listings: Record<string, number> = {};
    for (const path of ['/api/slices', '/api/board', '/api/upstream', '/api/release']) {
      w.later();
      const before = w.fake.calls.length;
      expect((await w.app.request(path)).status).toBe(200);
      listings[path] = w.fake.calls.slice(before).filter((call) => call.path.includes('/comment')).length;
    }
    // Two slices of two stories and one story on its own: five stories, five listings.
    expect(listings).toEqual({ '/api/slices': 0, '/api/board': 5, '/api/upstream': 0, '/api/release': 0 });
  });
});

describe('fourth pass', () => {
  test('C1: a damaged history note of the specification is named before any write, never written over, and a change is refused once in plain words', async () => {
    const w = world(A());
    const op = async (operation: Record<string, unknown>) => {
      const { revision } = await w.spec('CLAIM-12');
      const answer = await w.post('/api/slices/CLAIM-12/specify', { revision, operation });
      w.later();
      return answer;
    };
    for (let i = 0; i < 25; i += 1) {
      const text = `Out of scope ${i}: ${'a long line that takes room on the ticket '.repeat(7)}`;
      expect((await op({ type: 'add-out-of-scope', text, laterSlice: null })).status).toBe(200);
    }
    for (let i = 0; i < 21; i += 1) {
      const what = `Decision ${i}: ${'because of something that takes room '.repeat(14)}`;
      expect((await op({ type: 'add-decision', what, why: 'It was agreed.' })).status).toBe(200);
    }
    const log = w.fake
      .comments('CLAIM-12')
      .find((one) => JSON.stringify(one.body).includes('specification-log-v1'));
    if (!log) throw new Error('the specification did not split into two notes');
    expect((await w.spec('CLAIM-12')).specification?.decisions).toHaveLength(21);
    const lines = adfToExactText(log.body).split('\n');
    log.body = textToAdf(
      ['Typed over by hand.', '{"version":99,"newer":true}', '', ...lines.slice(-3)].join('\n'),
    );
    const damaged = JSON.stringify(log);
    w.later();
    const NAMED =
      'CLAIM-12 holds the decision log of this specification, and it could not be read (it is damaged, or was written by a newer version). It is left as it is. The decisions and sessions it held are not shown, and the specification cannot be changed until that comment is repaired or removed on CLAIM-12 in the tracker.';
    expect((await w.spec('CLAIM-12')).notices).toContain(NAMED);
    const refused = await op({ type: 'add-decision', what: 'One more.', why: '' });
    expect(refused.status).toBe(409);
    expect(String(refused.body.reason)).toBe(NAMED);
    expect(JSON.stringify(w.fake.comments('CLAIM-12').find((one) => one.id === log.id))).toBe(damaged);
    expect(w.stored('CLAIM-12').match(/rangefinder:specification-log-v1/g)).toHaveLength(1);
    expect((await w.spec('CLAIM-12')).notices).toContain(NAMED);
  });

  const legacy = async () => {
    const w = world([story('CLAIM-12', '[And] Status polling')]);
    w.place(
      'CLAIM-12',
      'plan',
      await w.planFor('CLAIM-12', 'From before grouping.'),
      null,
      '2026-10-01T09:00:00.000Z',
    );
    w.later();
    const hash = (await w.plan('CLAIM-12')).plan?.hash;
    w.place(
      'CLAIM-12',
      'plan-approval',
      `Plan ${hash} approved by Priya Shah on 2026-10-02.`,
      null,
      '2026-10-02T09:00:00.000Z',
    );
    w.place(
      'CLAIM-12',
      'gate-log',
      '2026-10-02 09:00  Priya Shah: Plan approved',
      null,
      '2026-10-02T09:00:00.000Z',
    );
    w.later();
    return { w, hash, before: w.each('CLAIM-12') };
  };
  const approvedBy = async (w: World) => {
    const page = await w.plan('CLAIM-12');
    return [
      page.plan?.plan.approach ?? null,
      page.plan?.approval?.current ?? false,
      page.plan?.approval?.by ?? null,
    ];
  };

  test('I2: recording a flag step does not lose an approved plan from before grouping, and no line of the gate log disappears', async () => {
    const { w, before } = await legacy();
    expect(await approvedBy(w)).toEqual(['From before grouping.', true, 'Priya Shah']);
    await w.flag('CLAIM-12', 'off', 'Dark.');
    expect(await approvedBy(w)).toEqual(['From before grouping.', true, 'Priya Shah']);
    const log = await w.gate('CLAIM-12');
    expect(log).toContain('Plan approved');
    expect(log.length).toBe(2);
    untouched(w, 'CLAIM-12', before);
    // The old log is carried in the new one and marked so: it is not offered to be taken up.
    expect((await w.slice('CLAIM-12')).noteTakeUp).toBeUndefined();
  });

  test('I2: approving a plan from before grouping leaves it shown as approved by the person who approved', async () => {
    const { w, before } = await legacy();
    await w.approve('CLAIM-12');
    expect(await approvedBy(w)).toEqual(['From before grouping.', true, 'Demo User']);
    untouched(w, 'CLAIM-12', before);
  });

  test('I2: a new plan kept in place of one from before grouping says so in its own answer; the earlier one stays and can be taken up', async () => {
    const { w, before } = await legacy();
    const saved = await w.post('/api/slices/CLAIM-12/plan', {
      text: await w.planFor('CLAIM-12', 'A new plan.'),
      shown: await w.shownPlan('CLAIM-12'),
    });
    expect(saved.status).toBe(200);
    expect(saved.notice).toBe(
      'The plan this slice had was written before notes said which slice they were for. It is no longer the one used, and neither is its approval: both are left as they are on CLAIM-12, are named on the slice’s page, and the plan can be taken up there.',
    );
    w.later();
    expect(await approvedBy(w)).toEqual(['A new plan.', false, null]);
    untouched(w, 'CLAIM-12', before);
    expect((await w.slice('CLAIM-12')).noteChoices?.map((one) => one.label)).toEqual([
      'Use the plan on CLAIM-12 written before stories were shown as one slice',
    ]);
  });

  test('I2: a note from before grouping on a story counts while that story is alone, and is an offer once a sibling is in scope', async () => {
    const w = world([
      story('CLAIM-12', '[And] Status polling', { labels: [] }),
      story('CLAIM-13', '[iOS] Status polling'),
    ]);
    w.place('CLAIM-13', 'plan', await w.planFor('CLAIM-13', 'From before grouping.'), null);
    w.later();
    expect((await w.plan('CLAIM-13')).plan?.plan.approach).toBe('From before grouping.');
    w.scope('CLAIM-12', true);
    expect((await w.plan('CLAIM-12')).plan).toBeNull();
    const page = await w.slice('CLAIM-12');
    expect(page.storyNotes?.join(' ')).toMatch(
      /CLAIM-13 holds a plan written before notes said which slice they were for/,
    );
    expect(page.noteTakeUp?.title).toBeNull();
  });

  test('minor: choosing one of the slice’s own plans is said as chosen, not as a copy taken up', async () => {
    const w = world(A());
    await w.specify('CLAIM-12', 'Out of scope');
    await w.keepPlan('CLAIM-12', 'The older plan.');
    w.scope('CLAIM-12', false);
    await w.keepPlan('CLAIM-13', 'The newer plan.');
    w.scope('CLAIM-12', true);
    const older = (await w.slice('CLAIM-12')).noteChoices?.find((one) => one.story === 'CLAIM-12');
    await w.post('/api/slices/CLAIM-12/notes/keep', { kind: 'plan', story: 'CLAIM-12', id: older?.id });
    w.later();
    const notices = (await w.plan('CLAIM-12')).notices.join(' ');
    expect(notices).toMatch(/This plan was chosen as the slice’s plan by Demo User on \d{4}-\d{2}-\d{2}\./);
    expect(notices).not.toMatch(/taken up|copy/);
  });

  test('minor: of two takings up at once, the one that wrote nothing says there was nothing to take up', async () => {
    const w = world([story('CLAIM-12', '[And] Status poling'), story('CLAIM-13', '[iOS] Status poling')]);
    await w.flag('CLAIM-12', 'off', 'Dark.');
    w.retitle('CLAIM-12', '[And] Status polling');
    w.retitle('CLAIM-13', '[iOS] Status polling');
    const both = await Promise.all([
      w.post('/api/slices/CLAIM-12/notes/take-up', { title: 'status poling' }),
      w.post('/api/slices/CLAIM-12/notes/take-up', { title: 'status poling' }),
    ]);
    expect(both.map((one) => one.status).sort()).toEqual([200, 409]);
    expect(both.find((one) => one.status === 409)?.body.error).toBe('nothing_to_take_up');
    w.later();
    expect((await w.proof('CLAIM-12')).flag.steps).toHaveLength(1);
  });

  test('I1: a taking up is refused at the write when a story in scope carries the old title again', async () => {
    const w = world([...A(), story('CLAIM-31', '[And] Something else')]);
    w.place('CLAIM-13', 'gate-log', '2026-11-01 10:00  Priya Shah: Old line', {
      title: 'upload a photo',
      under: 'CLAIM-13',
      members: ['CLAIM-13'],
    });
    w.later();
    expect((await w.slice('CLAIM-12')).noteTakeUp?.title).toBe('upload a photo');
    // Between the server's reading and the write, a story is given that title.
    const write = w.writer.upsertNote.bind(w.writer);
    let hooked = false;
    w.writer.upsertNote = async (key, note) => {
      if (!hooked && note.copy) {
        hooked = true;
        w.retitle('CLAIM-31', '[And] Upload a photo');
      }
      return write(key, note);
    };
    const stored = w.stored('CLAIM-12');
    const refused = await w.post('/api/slices/CLAIM-12/notes/take-up', { title: 'upload a photo' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('title_still_used');
    expect(String(refused.body.reason)).toMatch(/CLAIM-31/);
    expect(w.stored('CLAIM-12').replace(/rangefinder:gate-log.*$/, '')).toContain(stored.slice(0, 20));
    expect(w.stored('CLAIM-12')).not.toContain('Old line');
  });
});

describe('leftovers of the fourth pass: a specification from before grouping, and one that cannot be read', () => {
  /** The specification note on a story, as it is stored. */
  const specNote = (w: World, key: string) => {
    const found = w.fake
      .comments(key)
      .filter((one) => adfToExactText(one.body).trimEnd().endsWith('rangefinder:specification-v1'));
    if (found.length !== 1) throw new Error(`${found.length} specification notes on ${key}`);
    return found[0] as (typeof found)[number];
  };

  test('editing a whole specification from before grouping, on one platform story, says in its answer that a new one is kept beside it', async () => {
    const w = world([story('CLAIM-12', '[And] Status polling')]);
    await w.specify('CLAIM-12', 'Kept before grouping');
    // As a version before grouping left it: with no line saying which stories it is for.
    const comment = specNote(w, 'CLAIM-12');
    comment.body = textToAdf(
      adfToExactText(comment.body)
        .split('\n')
        .filter((line) => !line.startsWith('rangefinder-stories: '))
        .join('\n'),
    );
    w.later();
    const before = w.each('CLAIM-12').filter((one) => one.includes('specification-v1'));
    const page = await w.spec('CLAIM-12');
    // It is one note, not split in two, and it still counts while its story is alone.
    expect(page.specification?.outOfScope.map((item) => item.text)).toEqual(['Kept before grouping']);
    const answer = await w.post('/api/slices/CLAIM-12/specify', {
      revision: page.revision,
      operation: { type: 'add-out-of-scope', text: 'Added after', laterSlice: null },
    });
    expect(answer.status).toBe(200);
    expect(answer.notice).toBe(
      'The specification this slice had was written before notes said which slice they were for. What was just kept is a new note beside it, holding all of it and this change; the earlier one is left as it is on CLAIM-12, and is named on the slice’s page.',
    );
    w.later();
    untouched(w, 'CLAIM-12', before);
    expect((await w.spec('CLAIM-12')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept before grouping',
      'Added after',
    ]);
  });

  /** A slice whose specification holds two different examples under one id: none of it can be used. */
  const clashed = async () => {
    const w = world(A());
    const example = (title: string) => ({
      type: 'add-example',
      title,
      given: `Given ${title}`,
      when: 'When it is asked',
      then: 'Then it answers',
    });
    for (const title of ['one', 'two']) {
      const { revision } = await w.spec('CLAIM-12');
      await w.post('/api/slices/CLAIM-12/specify', { revision, operation: example(title) });
      w.later();
    }
    const comment = specNote(w, 'CLAIM-12');
    const text = adfToExactText(comment.body);
    const ids = [...text.matchAll(/"id":"(CLAIM-12-E\d+)"/g)].map((found) => found[1] as string);
    const [first, second] = [...new Set(ids)].slice(-2) as [string, string];
    comment.body = textToAdf(text.replaceAll(`"id":"${second}"`, `"id":"${first}"`));
    w.later();
    // The damaged note itself, as it is stored: nothing may change it.
    return { w, id: comment.id, before: [JSON.stringify(comment)] };
  };

  test('with a specification that cannot be read, the page says a new one is written beside it, and it is', async () => {
    const { w, before } = await clashed();
    const page = await w.spec('CLAIM-12');
    expect(page.specification).toBeNull();
    expect(page.notices).toEqual([
      "A comment on the ticket is marked as this slice's specification but does not read as one (it may have been edited by hand). It is not used, and the examples are the ones in the ticket's description. Starting a specification here writes a new one beside that comment, which is left as it is.",
    ]);
    expect(page.notices.join(' ')).not.toMatch(/replaces that comment/);
    await w.specify('CLAIM-12', 'Started again');
    untouched(w, 'CLAIM-12', before);
    expect(w.stored('CLAIM-12').match(/rangefinder:specification-v1/g)).toHaveLength(2);
    expect((await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Started again',
    ]);
  });

  test('the spared note that cannot be read is not offered as a choice, and choosing it by hand is refused with nothing written', async () => {
    const { w, id } = await clashed();
    await w.specify('CLAIM-12', 'Started again');
    const detail = await w.slice('CLAIM-12');
    // Nothing to choose between: one specification reads, and the other is named as damaged.
    expect(detail.noteChoices).toBeUndefined();
    expect(detail.storyNotes?.join(' ') ?? '').not.toMatch(/A person can choose/);
    expect(detail.storyNotes).toContain(
      'CLAIM-12 holds an older specification that cannot be read (it is damaged, or was written by a newer version). It is left as it is, is not used, and cannot be chosen.',
    );
    const before = w.each('CLAIM-12');
    const log = await w.gate('CLAIM-12');
    const refused = await w.post('/api/slices/CLAIM-12/notes/keep', {
      kind: 'specification',
      story: 'CLAIM-12',
      id,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({
      error: 'unreadable_note',
      reason:
        'The note chosen on CLAIM-12 cannot be read (it is damaged, or was written by a newer version), so it cannot be the slice’s. Nothing was written.',
    });
    w.later();
    expect(w.each('CLAIM-12')).toEqual(before);
    expect(await w.gate('CLAIM-12')).toEqual(log);
    expect((await w.spec('CLAIM-12')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Started again',
    ]);
  });
});

describe('fix pass 2: a second flag note beside the first is read with it, never hidden', () => {
  const LINE = { title: T, under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'] };

  test('head writes off and everyone; a note holding a later testers step is added beside it: all three are shown in time order, and the flag is on for testers', async () => {
    const w = world(A());
    await w.flag('CLAIM-12', 'off', 'Dark.');
    const on = await w.post('/api/slices/CLAIM-12/proof/flag', {
      rung: 'everyone',
      audience: null,
      note: '',
      rehearsed: true,
      rehearsalNote: '',
      reason: 'Agreed.',
      comment: 'Agreed.',
      gates: ['expectation-before-on'],
    });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    w.later();
    const before = await w.proof('CLAIM-12');
    expect(before.flag.steps.map((step) => step.rung)).toEqual(['off', 'everyone']);
    // As another version of Rangefinder leaves one: a flag record of its own, beside the first.
    const at = new Date(Date.parse(before.flag.steps.at(-1)?.at ?? '') + 60_000).toISOString();
    const record = {
      version: 1,
      sliceKey: 'CLAIM-12',
      steps: [
        {
          rung: 'testers',
          audience: null,
          at,
          by: 'Priya Shah',
          note: 'Back to testers.',
          rehearsed: null,
          rehearsalNote: '',
          advice: [],
          reason: null,
        },
      ],
      dropped: 0,
    };
    w.place(
      'CLAIM-12',
      'flag',
      structuredNoteText(
        `Flag for CLAIM-12: recorded as on for testers by Priya Shah on ${at.slice(0, 10)}.`,
        record,
      ),
      LINE,
      at,
    );
    // Past the two seconds a slice's notes are held for the readers of one page.
    w.later();
    const proof = await w.proof('CLAIM-12');
    expect(proof.flag.steps.map((step) => step.rung)).toEqual(['off', 'everyone', 'testers']);
    // The flag stands where its last step put it: on for testers.
    expect(proof.flag.steps.at(-1)).toMatchObject({ rung: 'testers', note: 'Back to testers.' });
    expect(proof.notes.join(' ')).not.toMatch(/could not be read/);
    // Read from the other story of the slice it is the same.
    expect((await w.proof('CLAIM-13')).flag.steps.map((step) => step.rung)).toEqual([
      'off',
      'everyone',
      'testers',
    ]);
  });

  test('the same for release decisions: a second decision note beside the first is read with it', async () => {
    const w = world(A());
    await w.decide('CLAIM-12', 'First');
    const second = {
      release: '2026.12',
      versionId: 'rel-2026-12',
      decision: 'release',
      reason: 'Second',
      by: 'Priya Shah',
      email: 'priya@example.com',
      at: '2026-11-24T10:00:00.000Z',
      packHash: 'b'.repeat(64),
      tickets: ['CLAIM-12'],
    };
    w.place(
      'CLAIM-12',
      'release-decision',
      structuredNoteText('Release decision for 2026.12: release, by Priya Shah on 2026-11-24.', {
        version: 1,
        sliceKey: 'CLAIM-12',
        decisions: [second],
      }),
      LINE,
      '2026-11-24T10:00:00.000Z',
    );
    w.later();
    const read = await readDecisions(w.deps.tracker, 'CLAIM-13');
    expect(read.unreadable).toBe(false);
    expect(read.decisions.map((one) => one.reason).sort()).toEqual(['First', 'Second']);
  });

  test('and for gate answers: two notes of them on the slice’s stories are read as one list, from either story', async () => {
    const w = world(A());
    const answer = (minute: string, comment: string) => ({
      act: { kind: 'flag-step', rung: 'everyone', at: `2026-11-24T10:${minute}:00.000Z` },
      gates: ['expectation-before-on'],
      slices: ['CLAIM-12'],
      comment,
      by: 'Priya Shah',
      email: 'priya@example.com',
      at: `2026-11-24T10:${minute}:00.000Z`,
    });
    const place = (on: string, minute: string, comment: string) =>
      w.place(
        on,
        'gate-answer',
        structuredNoteText('Gate answer.', {
          version: 1,
          sliceKey: 'CLAIM-12',
          answers: [answer(minute, comment)],
        }),
        LINE,
        `2026-11-24T10:${minute}:00.000Z`,
      );
    place('CLAIM-12', '05', 'Second.');
    place('CLAIM-13', '01', 'First.');
    w.later();
    const read = await readGateAnswers(w.deps.tracker, 'CLAIM-13');
    expect(read.unreadable).toBe(false);
    expect(read.answers.map((one) => one.comment)).toEqual(['First.', 'Second.']);
  });
});
