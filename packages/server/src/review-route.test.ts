import { fileURLToPath } from 'node:url';
import { InMemorySourceControl, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { PlanPageResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { runReview } from './review-run.js';
import { ReviewPageResponseSchema } from './reviews.js';

/*
 * The sample slice CLAIM-1 has a plan, kept and approved: CLAIM-11 is its high-tier task (Tom
 * Okafor named to review it), CLAIM-12 its medium one (Priya Nair), CLAIM-13 and CLAIM-14 low.
 * The sample pull requests name those tasks.
 */
const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };

function setup(
  options: {
    plan?: boolean;
    reviewers?: { requested: string[]; reviewed: string[] } | null;
    noReviewers?: boolean;
    /** A standing guidance file added to this pull request of insurer/ios-app (the low task's). */
    guidanceOnIos?: string;
  } = {},
) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, review: true, plan: options.plan ?? true },
  });
  const seed = sampleSourceControl();
  const pr = seed.repos
    .find((repo) => repo.repo === 'insurer/claims-service')
    ?.pullRequests.find((one) => one.number === 41);
  if (pr && options.reviewers !== undefined) {
    if (options.reviewers === null) delete pr.reviewers;
    else pr.reviewers = options.reviewers;
  }
  if (options.guidanceOnIos) {
    const ios = seed.repos
      .find((repo) => repo.repo === 'insurer/ios-app')
      ?.pullRequests.find((one) => one.number === 17);
    ios?.files.push({
      path: options.guidanceOnIos,
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '@@ -1,1 +1,2 @@\n # Standards\n+Use tabs.',
    });
  }
  const sourceControl = new InMemorySourceControl(seed);
  if (options.noReviewers) (sourceControl as { listReviewers?: unknown }).listReviewers = undefined;
  deps.sourceControl = sourceControl;
  const app = createApp(deps, quiet);
  const page = async (path: string) => ReviewPageResponseSchema.parse(await (await app.request(path)).json());
  return { deps, app, page, sourceControl };
}
const HIGH = '/api/reviews/insurer/claims-service/41';

test('the sample plan has all three tiers, a task that changes stored data, and a high-tier task with a named reviewer', async () => {
  const { app } = setup();
  const body = PlanPageResponseSchema.parse(await (await app.request('/api/slices/CLAIM-1/plan')).json());
  expect(body.plan?.routes.map((route) => route.risk)).toEqual(['high', 'medium', 'low', 'low']);
  expect(body.plan?.findings).toEqual([]);
  expect(body.plan?.plan.tasks[0]?.storedData).toMatchObject({ changes: true });
  expect(body.plan?.plan.tasks[0]?.storedData?.rollback).toMatch(/Drop the table/);
  expect(body.plan?.approval).toMatchObject({ by: 'Ana Lima', current: true });
  expect(body.plan?.reviewers).toEqual([
    { taskId: 'T1', tier: 'high', name: 'Tom Okafor (tom-okafor)', why: null },
    { taskId: 'T2', tier: 'medium', name: 'Priya Nair (priya-nair)', why: null },
  ]);
  // Approving it again creates nothing: its tasks are the four the slice already has.
  const before = (await setup().deps.tracker.listTasks('CLAIM-1')).tasks.length;
  expect(before).toBe(4);
});

test('high: the review page shows the named reviewer as the person expected to review, and says nothing more when they are among the reviewers', async () => {
  const { page } = setup();
  expect((await page(HIGH)).route).toEqual({
    tier: 'high',
    taskKey: 'CLAIM-11',
    reviewer: 'Tom Okafor (tom-okafor)',
    reviewerMissing: false,
    cannotTell: false,
    lines: [
      'CLAIM-11 is a high-risk task: Tom Okafor (tom-okafor) is the person expected to review it, named when the plan was approved, before the work started.',
      'No reason was recorded with the name when the plan was approved.',
      'No second reviewer was named for this high-risk task. A second person is a second look; this is advice and nothing is blocked.',
    ],
  });
});

test('high: the reason for naming the person and the second reviewer, as the approval note keeps them, are shown', async () => {
  const { page, deps } = setup();
  const note = await deps.tracker.getNote('CLAIM-1', 'plan-approval');
  const text = (note?.text ?? '').replace(
    '  T1 (high): Tom Okafor (tom-okafor)',
    '  T1 (high): Tom Okafor (tom-okafor). Because: He wrote the claims table. Second: Priya Nair (priya-nair)',
  );
  expect(text).not.toBe(note?.text);
  await deps.trackerWriter?.upsertNote('CLAIM-1', {
    marker: 'plan-approval',
    part: 'x',
    actor: { id: 'u', name: 'Ana Lima', email: 'ana@example.test' },
    text,
  });
  const route = (await page(HIGH)).route;
  expect(route?.lines.slice(1)).toEqual([
    'Why Tom Okafor (tom-okafor) was named: He wrote the claims table',
    'Second reviewer named when the plan was approved: Priya Nair (priya-nair).',
    'Priya Nair (priya-nair) is not among this pull request\u2019s reviewers. This is advice: nothing is blocked, and Rangefinder asks nobody for a review.',
  ]);
});

test('high: it points out when the pull request\u2019s reviewers do not include that person, and asks nobody for a review', async () => {
  const { page, sourceControl } = setup({ reviewers: { requested: ['mei-tanaka'], reviewed: [] } });
  const route = (await page(HIGH)).route;
  expect(route?.reviewerMissing).toBe(true);
  expect(route?.lines[1]).toBe(
    'Tom Okafor (tom-okafor) is not among this pull request\u2019s reviewers (asked, or having reviewed: mei-tanaka). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.',
  );
  // Nothing was written to the pull request by looking.
  expect(sourceControl.publishedReviews()).toEqual([]);
  expect(await sourceControl.listReviewers('insurer/claims-service', 41)).toEqual(['mei-tanaka']);
});

test('high: where the code host cannot say who reviews, that is said and nothing is pointed out', async () => {
  const { page } = setup({ noReviewers: true });
  const route = (await page(HIGH)).route;
  expect(route?.reviewerMissing).toBe(false);
  expect(route?.lines[1]).toMatch(/^Who reviews this pull request could not be read/);
});

test('medium: the important information for a person to read, with who was named', async () => {
  const { page } = setup();
  const route = (await page('/api/reviews/insurer/claims-service/42')).route;
  expect(route).toMatchObject({ tier: 'medium', taskKey: 'CLAIM-12', reviewerMissing: false });
  expect(route?.lines).toEqual([
    'CLAIM-12 is a medium-risk task: a person reads the important information below (what changed in contracts and stored data, guards removed, tests, and the findings), not every line of the diff.',
    'Named to review it when the plan was approved: Priya Nair (priya-nair).',
    'No reason was recorded with the name when the plan was approved.',
  ]);
});

test('low: the automated review\u2019s findings and a note that a person samples', async () => {
  const { page, deps } = setup();
  const ios = (await deps.sourceControl?.findPullRequests('insurer/ios-app', { mentions: ['CLAIM-13'] }))
    ?.matches[0]?.pullRequest.number;
  const route = (await page(`/api/reviews/insurer/ios-app/${ios}`)).route;
  expect(route).toMatchObject({ tier: 'low', taskKey: 'CLAIM-13', reviewer: null });
  expect(route?.lines).toEqual([
    'CLAIM-13 is a low-risk task: the automated review checks it, and its findings are below. A person samples changes like this one; nobody is asked to read it in full.',
  ]);
});

test('a pull request that cannot be tied to a task says so and is treated as before', async () => {
  const { page, deps } = setup();
  const tidy = (
    await deps.sourceControl?.findPullRequests('insurer/claims-service', {
      mentions: ['CLAIM-11', 'CLAIM-12'],
    })
  )?.matches.map((match) => match.pullRequest.number);
  // A pull request of the same repo that names no ticket at all.
  const untied = [41, 42, 43, 44, 45].find((number) => !tidy?.includes(number)) ?? 0;
  const body = await page(`/api/reviews/insurer/claims-service/${untied}`);
  expect(body.route).toEqual({
    tier: null,
    taskKey: null,
    reviewer: null,
    reviewerMissing: false,
    cannotTell: false,
    lines: [
      'This pull request could not be tied to a task of an approved plan, so its risk tier is not known. It is treated as before: the findings are for the people reviewing to decide on.',
    ],
  });
});

test('a task with a tier and no approval that names it: the tier stands, and no reviewer is recorded', async () => {
  const { page, deps } = setup();
  // The approval note is gone from the ticket; the task still carries the tier it was created with.
  (deps.tracker as { getNote: unknown }).getNote = async () => null;
  const route = (await page(HIGH)).route;
  expect(route).toMatchObject({ tier: 'high', taskKey: 'CLAIM-11', reviewer: null, reviewerMissing: false });
  expect(route?.lines).toEqual([
    'CLAIM-11 is a high-risk task, and no reviewer is recorded for it: a named person who knows that code is expected to review it.',
  ]);
});

test('with the plan module off the sample tasks carry no tier, so the sample review page says nothing of a high-risk task with no reviewer', async () => {
  const { page, deps, app } = setup({ plan: false });
  expect((await deps.tracker.listTasks('CLAIM-1')).tasks.map((task) => task.risk)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  const route = (await page(HIGH)).route;
  expect(route?.tier).toBeNull();
  expect(route?.lines.join(' ')).not.toMatch(/high-risk|no reviewer is recorded/);
  // And no board marks a task there.
  expect(await (await app.request('/api/board/columns?team=*')).text()).not.toMatch(/"risk"/);
  // With it on they carry them: one high, one medium, two low.
  const on = setup();
  expect((await on.deps.tracker.listTasks('CLAIM-1')).tasks.map((task) => task.risk)).toEqual([
    'high',
    'medium',
    'low',
    'low',
  ]);
});

test('a run of the review carries the same route, and the summary left on the pull request says it', async () => {
  const { deps } = setup({ reviewers: { requested: [], reviewed: [] } });
  const run = await runReview(deps, { repo: 'insurer/claims-service', number: 41 }, { useModel: false });
  expect(run.result.route).toMatchObject({ tier: 'high', taskKey: 'CLAIM-11', reviewerMissing: true });
  const { renderSummaryComment } = await import('@rangefinder-dev/review');
  const summary = renderSummaryComment(run.result);
  expect(summary).toContain('**Who is asked to look**');
  expect(summary).toContain(
    'CLAIM-11 is a high-risk task: Tom Okafor (tom-okafor) is the person expected to review it',
  );
  expect(summary).toMatch(
    /is not among this pull request.s reviewers \(nobody has been asked, and nobody has reviewed\)/,
  );
});

test('the tracker being down costs the route, never the page', async () => {
  const { deps, page } = setup();
  const failing = deps.tracker as { listSlices: unknown };
  const { PortUnavailableError } = await import('@rangefinder-dev/ports');
  failing.listSlices = async () => {
    throw new PortUnavailableError('tracker', new Error('down'));
  };
  const body = await page(HIGH);
  expect(body.pullRequest.number).toBe(41);
  expect(body.route).toBeNull();
  expect(body.notices).toContain(
    'The tracker could not be reached, so the risk tier of this change is not known.',
  );
});

test('a reviewer typed as a bare name is never said to be missing, on the page or in the summary left on the pull request', async () => {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true, plan: true } });
  const seed = sampleSourceControl();
  const pr = seed.repos
    .find((repo) => repo.repo === 'insurer/claims-service')
    ?.pullRequests.find((one) => one.number === 43);
  if (!pr) throw new Error('no pull request');
  // The first task created for CLAIM-2 is CLAIM-21: this pull request names it, and tokafor reviewed it.
  pr.title = 'CLAIM-21 Status column';
  pr.reviewers = { requested: [], reviewed: ['tokafor'] };
  deps.sourceControl = new InMemorySourceControl(seed);
  const app = createApp(deps, quiet);
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const examples = (await deps.tracker.getSlice('CLAIM-2'))?.examples ?? [];
  const plan = {
    version: 1,
    sliceKey: 'CLAIM-2',
    approach: 'a',
    examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
    tasks: [
      {
        id: 'T1',
        title: 'Status column',
        repo: 'insurer/claims-service',
        changes: 'c',
        examples: examples.map((e) => e.id),
        mergesDark: true,
        touches: [],
        risk: 'high',
        riskReason: 'r',
      },
    ],
    flag: { name: 'claims.status', description: 'd' },
  };
  const kept = PlanPageResponseSchema.parse(
    await (await post('/api/slices/CLAIM-2/plan', { text: JSON.stringify(plan) })).json(),
  );
  const approved = await post('/api/slices/CLAIM-2/plan/approve', {
    hash: kept.plan?.hash,
    reviewers: { T1: 'Tom Okafor' },
  });
  expect(approved.status).toBe(200);
  const body = ReviewPageResponseSchema.parse(
    await (await app.request('/api/reviews/insurer/claims-service/43')).json(),
  );
  expect(body.route).toMatchObject({
    tier: 'high',
    taskKey: 'CLAIM-21',
    reviewerMissing: false,
    cannotTell: true,
  });
  expect(body.route?.lines[1]).toBe(
    'Named reviewer: Tom Okafor. This pull request\u2019s reviewers in source control: tokafor. Rangefinder cannot tell whether that is the same person: the name was typed without an account. Nothing is blocked, and Rangefinder asks nobody for a review.',
  );
  const run = await runReview(deps, { repo: 'insurer/claims-service', number: 43 }, { useModel: false });
  const { renderSummaryComment } = await import('@rangefinder-dev/review');
  const summary = renderSummaryComment(run.result);
  expect(summary).toContain('Rangefinder cannot tell whether that is the same person');
  expect(summary).not.toMatch(/is not among/);
});

test('a change that edits standing guidance is high tier whatever its task says, on a run and on every reading after it', async () => {
  const { app, page } = setup({ guidanceOnIos: 'AGENTS.md' });
  const url = '/api/reviews/insurer/ios-app/17';
  const run = ReviewPageResponseSchema.parse(
    await (
      await app.request(`${url}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: false }),
      })
    ).json(),
  );
  expect(run.route?.tier).toBe('high');
  expect(run.route?.lines[0]).toMatch(/^This change edits standing guidance \(AGENTS\.md\)/);
  expect(run.route?.lines.join(' ')).toContain('CLAIM-13 was set to low risk.');
  // Read again later, from the review kept on the pull request: the same.
  const later = await page(url);
  expect(later.route?.tier).toBe('high');
  expect(later.route?.lines[0]).toMatch(/^This change edits standing guidance \(AGENTS\.md\)/);
});

test('deciding on a finding gives back the same route: a change that edits guidance is still high', async () => {
  const { app, deps } = setup({ guidanceOnIos: 'AGENTS.md' });
  deps.agent = {
    run: async ({ prompt }) => ({
      text: JSON.stringify({
        marker: prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none',
        findings: [
          {
            risk: 'medium',
            layer: 2,
            lens: 'correctness',
            file: 'AGENTS.md',
            line: 2,
            title: 'Tabs are used',
            body: 'Tabs are used. AGENTS.md:2',
            action: 'Look at it.',
          },
        ],
      }),
    }),
  };
  deps.config.review.disprove.enabled = false;
  const url = '/api/reviews/insurer/ios-app/17';
  const post = async (path: string, body: unknown) =>
    ReviewPageResponseSchema.parse(
      await (
        await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json(),
    );
  const run = await post(`${url}/run`, { model: true });
  const finding = run.review?.findings[0];
  expect(finding).toBeDefined();
  const decided = await post(`${url}/decisions`, {
    fingerprint: finding?.fingerprint,
    decision: 'comment',
    note: 'seen',
  });
  expect(decided.route?.tier).toBe('high');
  expect(decided.route?.lines[0]).toMatch(/^This change edits standing guidance/);
});

test('a change that edits no guidance keeps the tier its task was set to', async () => {
  const { app, page } = setup();
  const url = '/api/reviews/insurer/ios-app/17';
  await app.request(`${url}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: false }),
  });
  expect((await page(url)).route?.tier).toBe('low');
});

test('a reading of the page never says a different model checked: only a run that did can say it', async () => {
  const { page, deps } = setup();
  deps.disproveAgentAtHigh = { run: async () => ({ text: '' }) };
  expect((await page(HIGH)).route?.lines.join(' ')).not.toMatch(/different model/);
});
