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
  SliceDetailResponseSchema,
  SliceProofResponseSchema,
  SpecifyPageResponseSchema,
} from '@rangefinder-dev/core';
import { keepDecision, readDecisions, readEvidence } from '@rangefinder-dev/release';
import { withSpecifiedExamples } from '@rangefinder-dev/specify';
import { describe, expect, test } from 'vitest';
import { adfToExactText, textToAdf } from '../../adapter-jira/src/adf.js';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, type JiraIssue, STAGE_TO_STATUS } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

/*
 * The three sequences the review of notes on grouped slices reproduced, end to end: the server,
 * the real Jira adapters and the stand-in for Jira. The rule they hold the change to: a record is
 * never destroyed, never attached to a slice it was not made for, and whatever cannot be read is
 * said, with the story named.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const ana = { id: 'demo', name: 'Demo User', email: 'demo@example.com' };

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

function world(issues: JiraIssue[]) {
  const fake = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize: 100 });
  const jira = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(
      Object.entries(STAGE_TO_STATUS)
        .filter(([stage]) => !['proposed', 'being-sliced', 'committed', 'closed'].includes(stage))
        .map(([stage, status]) => [status, stage]),
    ),
    platformStories: { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } },
    scope: { label: 'in-flight' },
    writes: { enabled: true },
  });
  const clock = { at: Date.parse('2026-11-23T09:00:00.000Z') };
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const reader = new JiraTracker(jira, credentials, { fetch: fake.fetch, now: () => clock.at });
  const writer = new JiraTrackerWriter(jira, credentials, {
    fetch: fake.fetch,
    stories: {
      groupings: (keys, asked) => reader.storyGroupings(keys, asked),
      notes: (key) => reader.sliceNotes(key),
      wrote: () => reader.forgetNotes(),
      locks: new StoryLocks(),
    },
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
    releases: null,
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
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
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
  const keepPlan = async (key: string, approach: string) =>
    PlanPageResponseSchema.parse(await ok(`/api/slices/${key}/plan`, { text: await planFor(key, approach) }));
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
  return {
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

describe('the lead leaves scope, work goes on under the next story, and the lead comes back', () => {
  test('nothing is lost, for every kind of note, and a write after it destroys nothing', async () => {
    const w = world([story('CLAIM-12', '[And] Status polling'), story('CLAIM-13', '[iOS] Status polling')]);

    // Under CLAIM-12: a plan, approved; a specification; evidence; a flag step; a decision.
    const first = await w.keepPlan('CLAIM-12', 'The first plan.');
    await w.post('/api/slices/CLAIM-12/plan/approve', { hash: first.plan?.hash });
    w.later();
    await w.specify('CLAIM-12', 'Kept under 12');
    await w.evidence('CLAIM-12', 'test');
    await w.flag('CLAIM-12', 'off', 'Merged dark.');
    await w.decide('CLAIM-12', 'First decision');
    const under12 = await w.gate('CLAIM-12');
    expect(under12.length).toBeGreaterThanOrEqual(4);

    // CLAIM-12 leaves scope. The slice is CLAIM-13, and work goes on.
    w.scope('CLAIM-12', false);
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-13');
    await w.keepPlan('CLAIM-13', 'The second plan.');
    await w.specify('CLAIM-13', 'Kept under 13');
    await w.evidence('CLAIM-13', 'pre-production');
    await w.flag('CLAIM-13', 'testers', 'On for testers.');
    await w.decide('CLAIM-13', 'Second decision');
    const under13 = await w.gate('CLAIM-13');

    // CLAIM-12 comes back, and leads again.
    w.scope('CLAIM-12', true);
    expect((await w.slice('CLAIM-13')).slice.key).toBe('CLAIM-12');

    // Lists are the union of what both stories hold.
    const log = await w.gate('CLAIM-12');
    for (const line of [...under12, ...under13]) expect(log).toContain(line);
    const proof = await w.proof('CLAIM-12');
    expect(proof.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers']);
    const decisions = (await readDecisions(w.deps.tracker, 'CLAIM-12')).decisions.map((d) => d.reason);
    expect(decisions.sort()).toEqual(['First decision', 'Second decision']);
    // Evidence in each environment is still there (the examples it names are said, whichever they were).
    const notes = (await w.slice('CLAIM-12')).storyNotes?.join(' ') ?? '';
    expect(notes).toMatch(/CLAIM-13/);

    // The plan shown is the newest, and the approved one is said, not silently superseded.
    const plan = await w.plan('CLAIM-12');
    expect(plan.plan?.plan.approach).toBe('The second plan.');
    expect(plan.notices.join(' ')).toMatch(
      /An approved plan exists on CLAIM-12.*the plan shown is newer and is not approved/,
    );

    // A write of every kind, now. Nothing that either story held is lost.
    const before12 = w.stored('CLAIM-12');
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
    for (const line of [...under12, ...under13]) expect(logAfter).toContain(line);
    // The first plan and its approval are where they were, word for word: the third plan took
    // the place of the second, which is the one it was written from.
    expect(w.stored('CLAIM-12')).toContain('The first plan.');
    expect(w.stored('CLAIM-12')).toContain(`Plan ${first.plan?.hash} approved`);
    expect(w.stored('CLAIM-13')).toContain('The third plan.');
    expect(w.stored('CLAIM-13')).not.toContain('The second plan.');
    // The specification kept under CLAIM-12 is still on CLAIM-12, whole.
    expect(w.stored('CLAIM-12')).toContain('Kept under 12');
    expect(before12).toContain('Kept under 12');
    expect((await w.spec('CLAIM-12')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 13',
      'Kept after the return',
    ]);
  });

  test('evidence recorded under each key survives a write under the other, and ids that no longer match are said', async () => {
    const w = world([story('CLAIM-12', '[And] Status polling'), story('CLAIM-13', '[iOS] Status polling')]);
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
    // Alone, CLAIM-13's examples are its own description's, and so are their ids.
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
    // What was recorded for ids the slice does not show now is kept, and the page says so in words.
    expect((await w.slice('CLAIM-12')).storyNotes?.join(' ')).toMatch(
      /Tests tagged CLAIM-13-E1 no longer match: this slice\u2019s examples are now CLAIM-12-E1/,
    );
    expect(cells(await w.proof('CLAIM-12')).sort()).toEqual(['production', 'test']);
    // A write under the returned lead goes on CLAIM-12 as the union; CLAIM-13's note is as it was.
    const before13 = w.stored('CLAIM-13');
    await w.evidence('CLAIM-12', 'pre-production');
    expect(await held('CLAIM-13')).toEqual([...all, 'CLAIM-12-E1 in pre-production'].sort());
    expect(w.stored('CLAIM-13')).toBe(before13);
    expect(w.stored('CLAIM-12')).toContain('CLAIM-13-E1');
  });
});

describe('a story with records of its own is retitled into another slice', () => {
  const start = () =>
    world([
      story('CLAIM-12', '[And] Status polling'),
      story('CLAIM-13', '[iOS] Status polling'),
      story('CLAIM-30', 'Upload a photo'),
      story('CLAIM-3', 'Export a claim'),
    ]);
  const records = async (w: ReturnType<typeof world>, key: string) => {
    const kept = await w.keepPlan(key, `The plan of ${key}.`);
    await w.post(`/api/slices/${key}/plan/approve`, { hash: kept.plan?.hash });
    w.later();
    await w.specify(key, `Out of scope for ${key}`);
    await w.evidence(key, 'production');
    await w.flag(key, 'off', `Dark for ${key}.`);
  };

  test('none of its records is taken as the other slice’s, the page says they are there, and none is destroyed', async () => {
    const w = start();
    await records(w, 'CLAIM-30');
    const before = w.stored('CLAIM-30');
    w.retitle('CLAIM-30', '[iOS] Status polling');

    const detail = await w.slice('CLAIM-12');
    expect(detail.slice.grouped?.from).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-30']);
    // Its examples are its own description's: the other story's specification feeds nothing.
    expect(detail.slice.examples.map((example) => example.id)).toEqual(['CLAIM-12-E1']);
    expect((await w.plan('CLAIM-12')).plan).toBeNull();
    expect((await w.spec('CLAIM-12')).specification).toBeNull();
    const proof = await w.proof('CLAIM-12');
    expect(cells(proof)).toEqual([]);
    expect(proof.flag.steps).toEqual([]);
    expect(await w.gate('CLAIM-12')).toEqual([]);
    expect(detail.storyNotes?.join(' ')).toMatch(/CLAIM-30 holds .* not made for this slice.*not counted/);

    // Work on the slice goes on the story it is shown under, and CLAIM-30's records are untouched.
    await w.keepPlan('CLAIM-12', 'The slice’s own plan.');
    await w.specify('CLAIM-12', 'The slice’s own');
    await w.evidence('CLAIM-12', 'test');
    await w.flag('CLAIM-12', 'off', 'Dark.');
    expect(w.stored('CLAIM-30')).toBe(before);
    expect((await w.plan('CLAIM-13')).plan?.plan.approach).toBe('The slice’s own plan.');
  });

  test('when the retitled story has the lowest number and so leads, its records are not written over', async () => {
    const w = start();
    await records(w, 'CLAIM-3');
    const before = w.stored('CLAIM-3');
    w.retitle('CLAIM-3', '[iOS] Status polling');

    expect((await w.slice('CLAIM-12')).slice.key).toBe('CLAIM-3');
    expect((await w.plan('CLAIM-3')).plan).toBeNull();
    expect((await w.spec('CLAIM-3')).specification).toBeNull();
    expect(cells(await w.proof('CLAIM-3'))).toEqual([]);

    const refused = await w.post('/api/slices/CLAIM-3/plan', {
      text: await w.planFor('CLAIM-3', 'A new plan.'),
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('note_in_the_way');
    expect(String(refused.body.reason)).toMatch(/CLAIM-3 already holds/);
    const { revision } = await w.spec('CLAIM-3');
    const spec = await w.post('/api/slices/CLAIM-3/specify', {
      revision,
      operation: { type: 'add-out-of-scope', text: 'x', laterSlice: null },
    });
    expect(spec.status).toBe(409);
    expect(w.stored('CLAIM-3')).toBe(before);
  });
});

describe('a specification that names a story the slice no longer has', () => {
  test('it is the slice’s, is never called unreadable, and an edit keeps all of it', async () => {
    const w = world([
      story('CLAIM-4', '[iOS] Status polling', { labels: [] }),
      story('CLAIM-12', '[And] Status polling'),
      story('CLAIM-13', '[iOS] Status polling'),
    ]);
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
    expect((await w.slice('CLAIM-4')).storyNotes?.join(' ')).toMatch(
      /CLAIM-12 is no longer shown as part of this slice.*its notes are still read/,
    );
    await w.specify('CLAIM-4', 'Kept after 12 left');
    expect((await w.spec('CLAIM-13')).specification?.outOfScope.map((item) => item.text)).toEqual([
      'Kept under 12',
      'Kept under 4',
      'Kept after 12 left',
    ]);
  });

  test('a note that parses as a specification for a key that is not the slice’s is not written over, and the refusal names the story and the key', async () => {
    const w = world([story('CLAIM-12', '[And] Status polling'), story('CLAIM-13', '[iOS] Status polling')]);
    await w.specify('CLAIM-12', 'Kept under 12');
    // As a version before this one left it: on the lead, naming a story the slice does not have, with no line of stories.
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
    const before = w.stored('CLAIM-12');
    w.later();
    const page = await w.spec('CLAIM-12');
    expect(page.specification).toBeNull();
    const refused = await w.post('/api/slices/CLAIM-12/specify', {
      revision: page.revision,
      operation: { type: 'add-out-of-scope', text: 'x', laterSlice: null },
    });
    expect(refused.status).toBe(409);
    expect(String(refused.body.reason)).toMatch(/CLAIM-12 already holds .*CLAIM-99/);
    expect(w.stored('CLAIM-12')).toBe(before);
  });
});

describe('what it costs the tracker', () => {
  test('a slice’s page lists each story’s comments once for everything on it; a write reads them once more and writes once', async () => {
    const w = world([story('CLAIM-12', '[And] Status polling'), story('CLAIM-13', '[iOS] Status polling')]);
    await w.keepPlan('CLAIM-12', 'A plan.');
    await w.evidence('CLAIM-12', 'test');
    const listings = () =>
      w.fake.calls.filter((call) => call.method === 'GET' && call.path.includes('/comment')).length;
    const scans = () =>
      w.fake.calls.filter((call) =>
        String((call.body as { jql?: string } | undefined)?.jql).endsWith('ORDER BY key DESC'),
      ).length;
    w.later();
    const [before, scanned] = [listings(), scans()];
    // Everything the page asks for, as the browser asks: at once.
    await Promise.all([
      w.slice('CLAIM-12'),
      w.plan('CLAIM-12'),
      w.proof('CLAIM-12'),
      w.spec('CLAIM-12'),
      w.gate('CLAIM-12'),
    ]);
    expect(listings() - before).toBe(2);
    expect(scans() - scanned).toBe(1);

    // One write of evidence: its own reading of the two stories, the write, the reading back,
    // and the same again for its line in the gate log.
    w.later();
    const calls = w.fake.calls.length;
    const at = listings();
    await w.post('/api/slices/CLAIM-12/proof/evidence', {
      exampleId: 'CLAIM-12-E1',
      environment: 'production',
      result: 'passed',
      flag: 'on',
      note: '',
    });
    const made = w.fake.calls.slice(calls);
    expect(
      made.filter((call) => call.method === 'POST' && call.path.endsWith('/comment')).length +
        made.filter((call) => call.method === 'PUT').length,
    ).toBe(2);
    expect({ listings: listings() - at, requests: made.length }).toEqual({ listings: 14, requests: 23 });
  });
});
