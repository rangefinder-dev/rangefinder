import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { type SlicePullRequestReview, SlicePullRequestsResponseSchema } from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import type { ReviewRecord } from '@rangefinder-dev/review';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { reviewStanding, reviewTotals } from './pull-requests.js';

const HEAD = 'a'.repeat(40);
const at = '2026-11-20T00:00:00.000Z';
const fp = (n: number) => n.toString(16).padStart(16, '0');

const finding = (n: number, risk: 'high' | 'medium' | 'low') => ({
  fingerprint: fp(n),
  risk,
});
const decision = (kind: 'must-fix' | 'comment' | 'dismissed') => ({
  decision: kind,
  note: 'because',
  by: 'Ada',
  at,
});

/** Only the parts the counting reads; the rest of a record is not its business. */
const record = (parts: {
  headSha?: string | null;
  modelPass?: ReviewRecord['modelPass'];
  findings?: ReturnType<typeof finding>[];
  decisions?: Record<string, ReturnType<typeof decision>>;
}): ReviewRecord =>
  ({
    version: 1,
    number: 42,
    headSha: parts.headSha === undefined ? HEAD : parts.headSha,
    sliceKey: null,
    modelPass: parts.modelPass ?? 'ran',
    findings: parts.findings ?? [],
    decisions: parts.decisions ?? {},
    earlier: [],
  }) as unknown as ReviewRecord;

// --- counting ---

test('no stored review is "none", with nothing counted', () => {
  expect(reviewStanding(null, HEAD)).toEqual({
    state: 'none',
    modelPass: null,
    findings: 0,
    mustFix: 0,
    undecided: 0,
    undecidedHigh: 0,
    dismissed: 0,
  });
});

test('a review of the head commit is current; findings and decisions are counted', () => {
  const standing = reviewStanding(
    record({
      findings: [
        finding(1, 'high'),
        finding(2, 'high'),
        finding(3, 'high'),
        finding(4, 'medium'),
        finding(5, 'low'),
      ],
      decisions: {
        [fp(1)]: decision('must-fix'),
        [fp(2)]: decision('dismissed'),
        [fp(4)]: decision('must-fix'),
      },
    }),
    HEAD,
  );
  expect(standing).toEqual({
    state: 'current',
    modelPass: 'ran',
    findings: 5,
    mustFix: 2,
    // Every finding nobody has answered, at every risk level: the high one (3), the low one (5).
    undecided: 2,
    // Of those, the high ones, shown beside them.
    undecidedHigh: 1,
    dismissed: 1,
  });
});

test('a review of another commit, or of no known commit, is out of date', () => {
  expect(reviewStanding(record({ headSha: 'b'.repeat(40) }), HEAD).state).toBe('out-of-date');
  expect(reviewStanding(record({ headSha: null, modelPass: 'skipped' }), HEAD)).toMatchObject({
    state: 'out-of-date',
    modelPass: 'skipped',
  });
});

const standing = (parts: Partial<SlicePullRequestReview>): SlicePullRequestReview => ({
  state: 'current',
  modelPass: 'ran',
  findings: 0,
  mustFix: 0,
  undecided: 0,
  undecidedHigh: 0,
  dismissed: 0,
  ...parts,
});

test('totals count every pull request, and add up only the reviews that could be read', () => {
  expect(
    reviewTotals([
      standing({ findings: 3, mustFix: 1, undecided: 2, undecidedHigh: 1 }),
      standing({ state: 'out-of-date', findings: 2, mustFix: 1 }),
      standing({ state: 'none', modelPass: null }),
      null,
    ]),
  ).toEqual({
    pullRequests: 4,
    reviewed: 2,
    outOfDate: 1,
    rulesOnly: 0,
    findings: 5,
    mustFix: 2,
    undecided: 2,
    undecidedHigh: 1,
  });
  expect(reviewTotals([])).toEqual({
    pullRequests: 0,
    reviewed: 0,
    outOfDate: 0,
    rulesOnly: 0,
    findings: 0,
    mustFix: 0,
    undecided: 0,
    undecidedHigh: 0,
  });
});

// --- the list ---

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const REVIEW = '/api/reviews/insurer/claims-service/42';

const answer = JSON.stringify({
  marker: '__MARKER__',
  findings: [
    {
      risk: 'high',
      layer: 2,
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 3,
      title: 'A claim can be saved and never queued',
      body: 'If the queue is down after the insert, the claim is saved but nobody sees it. src/claims/submit.ts:3',
      action: 'Decide what happens when the queue refuses.',
    },
  ],
});

function setup(options: { review?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: options.review ?? true } });
  const agent: AgentRuntime = {
    run: async ({ prompt }) => ({
      text: answer.split('__MARKER__').join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
    }),
  };
  deps.agent = agent;
  const sourceControl = deps.sourceControl as InMemorySourceControl;
  const app = () => createApp(deps, quiet);
  const post = async (path: string, body: unknown) =>
    app().request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const list = async () =>
    SlicePullRequestsResponseSchema.parse(
      await (await app().request('/api/slices/CLAIM-1/pull-requests')).json(),
    );
  return { deps, sourceControl, post, list };
}

/**
 * The stand-in with some methods replaced. The rest are bound to the real one, because it keeps its
 * state in private fields that a plain copy could not reach.
 */
function withOverrides(
  real: InMemorySourceControl,
  overrides: Record<string, unknown>,
): InMemorySourceControl {
  return new Proxy(real, {
    get(target, name) {
      if (typeof name === 'string' && name in overrides) return overrides[name];
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const of = (body: Awaited<ReturnType<ReturnType<typeof setup>['list']>>, number: number) =>
  body.pullRequests.find((p) => p.repo === 'insurer/claims-service' && p.number === number);

test('each pull request says where its review stands, and the slice has a total', async () => {
  const { post, list } = setup();
  const before = await list();
  expect(before.pullRequests.length).toBeGreaterThan(1);
  expect(before.pullRequests.every((p) => p.review?.state === 'none')).toBe(true);
  expect(before.reviewTotals).toMatchObject({ pullRequests: before.pullRequests.length, reviewed: 0 });

  expect((await post(`${REVIEW}/run`, { model: true })).status).toBe(200);
  const after = await list();
  expect(of(after, 42)?.review).toEqual({
    state: 'current',
    modelPass: 'ran',
    findings: 1,
    mustFix: 0,
    undecided: 1,
    undecidedHigh: 1,
    dismissed: 0,
  });
  expect(of(after, 41)?.review?.state).toBe('none');
  expect(after.reviewTotals).toEqual({
    pullRequests: after.pullRequests.length,
    reviewed: 1,
    outOfDate: 0,
    rulesOnly: 0,
    findings: 1,
    mustFix: 0,
    undecided: 1,
    undecidedHigh: 1,
  });
});

test('a decision and a later push both show in the roll-up', async () => {
  const { post, list, sourceControl } = setup();
  const ran = (await (await post(`${REVIEW}/run`, { model: true })).json()) as {
    review: { findings: { fingerprint: string }[] };
  };
  const fingerprint = ran.review.findings[0]?.fingerprint;
  expect((await post(`${REVIEW}/decisions`, { fingerprint, decision: 'must-fix' })).status).toBe(200);
  expect(of(await list(), 42)?.review).toMatchObject({
    state: 'current',
    mustFix: 1,
    undecided: 0,
    undecidedHigh: 0,
  });

  sourceControl.pushCommit('insurer/claims-service', 42);
  const moved = await list();
  expect(of(moved, 42)?.review).toMatchObject({ state: 'out-of-date', findings: 1, mustFix: 1 });
  expect(moved.reviewTotals).toMatchObject({ reviewed: 1, outOfDate: 1, mustFix: 1 });
});

test('a record in a comment by anyone else is not believed', async () => {
  const { post, list, sourceControl, deps } = setup();
  await post(`${REVIEW}/run`, { model: true });
  const real = sourceControl;
  deps.sourceControl = withOverrides(real, {
    listIssueComments: async (repo: string, number: number) =>
      ((await real.listIssueComments(repo, number)) ?? []).map((c) => ({ ...c, own: false })),
  });
  expect(of(await list(), 42)?.review?.state).toBe('none');
});

test('with the review module off nothing is read and nothing is said about reviews', async () => {
  const { list, deps, sourceControl } = setup({ review: false });
  let reads = 0;
  deps.sourceControl = withOverrides(sourceControl, {
    listIssueComments: async () => {
      reads += 1;
      return [];
    },
  });
  const body = await list();
  expect(body.pullRequests.length).toBeGreaterThan(0);
  expect(body.pullRequests.every((p) => p.review === null)).toBe(true);
  expect(body.reviewTotals).toBeNull();
  expect(reads).toBe(0);
});

test('one review that cannot be read is left out and named in a note; the list still answers', async () => {
  const { post, list, deps, sourceControl } = setup();
  await post(`${REVIEW}/run`, { model: true });
  deps.sourceControl = withOverrides(sourceControl, {
    listIssueComments: async (repo: string, number: number) => {
      if (number === 41) throw new PortUnavailableError('source-control', 'timed out');
      return sourceControl.listIssueComments(repo, number);
    },
  });
  const body = await list();
  expect(of(body, 41)?.review).toBeNull();
  expect(of(body, 42)?.review?.state).toBe('current');
  expect(body.reviewTotals).toMatchObject({ pullRequests: body.pullRequests.length, reviewed: 1 });
  expect(body.notes).toContain(
    'The review of 1 pull request could not be read (insurer/claims-service #41), so it is not counted.',
  );
});

function many(sourceControl: InMemorySourceControl, count: number) {
  return async (repo: string, query: { mentions: readonly string[] }) => {
    const found = await sourceControl.findPullRequests(repo, query);
    const first = found?.matches[0];
    if (!found || !first || repo !== 'insurer/claims-service') return found;
    const matches = Array.from({ length: count }, (_, i) => ({
      ...first,
      pullRequest: {
        ...first.pullRequest,
        number: 100 + i,
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      },
    }));
    return { ...found, matches };
  };
}

test('reviews are read a few at a time; a repo that stops answering is not asked again, and that is said', async () => {
  const { list, deps, sourceControl } = setup();
  let open = 0;
  let most = 0;
  let reads = 0;
  deps.sourceControl = withOverrides(sourceControl, {
    findPullRequests: many(sourceControl, 30),
    listIssueComments: async (repo: string, number: number) => {
      if (repo !== 'insurer/claims-service') return sourceControl.listIssueComments(repo, number);
      reads += 1;
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      throw new PortUnavailableError('source-control', 'timed out');
    },
  });
  const body = await list();
  expect(most).toBeLessThanOrEqual(4);
  expect(reads).toBeLessThanOrEqual(4);
  const there = body.pullRequests.filter((p) => p.repo === 'insurer/claims-service');
  expect(there).toHaveLength(30);
  expect(there.every((p) => p.review === null)).toBe(true);
  // Other repos are still asked: one repo failing says nothing about the rest.
  expect(
    body.pullRequests.filter((p) => p.repo !== 'insurer/claims-service').every((p) => p.review !== null),
  ).toBe(true);
  expect(body.notes.some((note) => /could not be read/.test(note) && /not tried/.test(note))).toBe(true);
  expect(JSON.stringify(body.notes).length).toBeLessThan(2_000);
});

test('when no review could be read there are no totals, so nothing reads as "none reviewed"', async () => {
  const { list, deps, sourceControl } = setup();
  deps.sourceControl = withOverrides(sourceControl, {
    listIssueComments: async () => {
      throw new PortUnavailableError('source-control', 'timed out');
    },
  });
  expect((await list()).reviewTotals).toBeNull();
});

test('only the most recently updated pull requests have their reviews read, and the rest are said not to be', async () => {
  const { list, deps, sourceControl } = setup();
  const asked: number[] = [];
  deps.sourceControl = withOverrides(sourceControl, {
    findPullRequests: many(sourceControl, 60),
    listIssueComments: async (repo: string, number: number) => {
      if (repo === 'insurer/claims-service') asked.push(number);
      return sourceControl.listIssueComments(repo, number);
    },
  });
  const body = await list();
  expect(asked.length).toBeLessThanOrEqual(50);
  // The newest are the ones read.
  expect(asked).toContain(159);
  expect(asked).not.toContain(100);
  expect(body.notes.some((note) => /50 most recently updated/.test(note))).toBe(true);
});

test('repos the tracker’s development information links to the slice are searched too, and a failure there changes nothing', async () => {
  const { deps, sourceControl } = setup({ review: false });
  const asked: string[] = [];
  deps.sourceControl = withOverrides(sourceControl, {
    findPullRequests: async (repo: string, query: unknown) => {
      asked.push(repo);
      return sourceControl.findPullRequests(repo, query as never);
    },
  });
  const tracker = deps.tracker;
  deps.tracker = withTracker(tracker, { developmentRepos: async () => ['insurer/dev-only'] });
  const get = async () =>
    SlicePullRequestsResponseSchema.parse(
      await (await createApp(deps, quiet).request('/api/slices/CLAIM-1/pull-requests')).json(),
    );
  const first = await get();
  expect(asked).toContain('insurer/dev-only');
  expect(asked).toContain('insurer/claims-service');
  // The memory source control does not read that repo: said in a note, not an error.
  expect(first.notes.join(' ')).toContain('insurer/dev-only');
  asked.length = 0;
  deps.tracker = withTracker(tracker, {
    developmentRepos: async () => {
      throw new Error('Jira says no');
    },
  });
  expect((await get()).pullRequests.length).toBeGreaterThan(1);
  expect(asked).not.toContain('insurer/dev-only');
});

function withTracker(real: Deps['tracker'], overrides: Record<string, unknown>): Deps['tracker'] {
  return new Proxy(real, {
    get(target, name) {
      if (typeof name === 'string' && name in overrides) return overrides[name];
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
