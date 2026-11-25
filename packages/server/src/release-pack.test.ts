import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  makeExample,
  ReleasePackResponseSchema,
  ReleaseVersionsResponseSchema,
  type User,
} from '@rangefinder-dev/core';
import type { Identity } from '@rangefinder-dev/ports';
import { readDecisions } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const JSON_TYPE = { 'content-type': 'application/json' };
const RELEASE = '/api/releases/rel-2026-11';

function setup(options: { release?: Record<string, unknown>; as?: User; sourceControl?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual', ...options.release },
    ...(options.sourceControl === false
      ? { sourceControl: { kind: 'none' }, modules: { ...base.modules, review: false, release: true } }
      : {}),
  });
  let deps: Deps = compose(config, {});
  if (options.as) {
    // Signed in through a proxy, as on a shared server: nobody is an owner unless the file lists them.
    const person = options.as;
    const identity: Identity = { identify: async () => person };
    deps = { ...deps, identity, config: { ...deps.config, identity: { kind: 'trusted-proxy' } as never } };
  }
  const app = createApp(deps, quiet);
  const post = (path: string, body: unknown, headers: Record<string, string> = JSON_TYPE) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const pack = async (path = RELEASE) =>
    ReleasePackResponseSchema.parse(await (await app.request(path)).json());
  return { deps, app, post, pack };
}

test('the releases not yet released, and those released lately', async () => {
  const { app } = setup();
  const { versions } = ReleaseVersionsResponseSchema.parse(await (await app.request('/api/releases')).json());
  expect(versions.map((version) => [version.name, version.released])).toEqual([
    ['2026.11', false],
    ['2026.12', false],
    ['2026.10', true],
  ]);
});

test('a release at a glance: proved and ready, dark and safe, and the one that is neither, with the reason', async () => {
  const { pack } = setup();
  const page = await pack();
  expect(page.version.name).toBe('2026.11');
  const groups = Object.fromEntries(
    (['proved', 'dark', 'attention'] as const).map((group) => [
      group,
      page.items.filter((item) => item.group === group).map((item) => item.key),
    ]),
  );
  expect(groups).toEqual({ proved: ['CLAIM-1'], dark: ['CLAIM-6', 'QUOTE-3'], attention: ['QUOTE-4'] });
  const claim = page.items.find((item) => item.key === 'CLAIM-1');
  expect(claim).toMatchObject({
    kind: 'slice',
    rung: 'group',
    dark: false,
    darkTasks: ['CLAIM-13', 'CLAIM-14'],
    feature: 'Make a claim',
    mismatch: null,
  });
  expect(claim?.reason).toMatch(/Proved in production: 2 of 2 examples/);
  expect(page.items.find((item) => item.key === 'CLAIM-6')).toMatchObject({
    kind: 'task',
    sliceKey: 'CLAIM-3',
    dark: true,
  });
  const attention = page.items.find((item) => item.key === 'QUOTE-4');
  expect(attention?.reason).toMatch(/Not dark, and not proved in production/);
  expect(attention?.reason).toMatch(/changed after it was proved/);
  // Slices whose examples changed after they were proved.
  expect(page.changedAfterProof).toEqual([
    { key: 'QUOTE-4', title: expect.any(String), examples: ['QUOTE-4-E1'] },
  ]);
  expect(page.defects.fixed.map((defect) => defect.key)).toEqual(['CLAIM-72', 'QUOTE-71']);
  expect(page.defects.deferred.map((defect) => defect.key)).toEqual(['CLAIM-70', 'CLAIM-71', 'QUOTE-70']);
  expect(page.tickets).toHaveLength(11);
  expect(page.decision).toBeNull();
  expect(page.canDecide).toBe(true);
});

test('the three documents are made from what was read, and the pack has a hash over them', async () => {
  const { pack } = setup();
  const page = await pack();
  expect(page.documents.changeLog).toMatch(
    /## insurer\/ios-app\n\n- #17 CLAIM-13 iOS change: claim form and photo \(merge commit ddddddd\): CLAIM-13/,
  );
  // A pull request for a ticket of another release is not in this one's log.
  expect(page.documents.changeLog).not.toMatch(/CLAIM-11/);
  expect(page.documents.changeLog).toMatch(/between v2026\.10 and v2026\.11/);
  expect(page.documents.releaseNotes).toMatch(
    /## Make a claim\n\n- \*\*Claim for one item with a photo of the receipt\*\* \(CLAIM-1\): A policy holder can claim/,
  );
  // Only what completes in this release: nothing dark, and nothing that is not proved.
  expect(page.documents.releaseNotes).not.toMatch(/QUOTE-3|QUOTE-4|CLAIM-6/);
  expect(page.documents.testSummary).toMatch(/\| CLAIM-1 .* \| 2 of 2 \| 2 of 2 \| 2 of 2 \|/);
  expect(page.documents.testSummary).toMatch(/by Priya Nair/);
  expect(page.documents.testSummary).toMatch(/QUOTE-4 .*Not dark, and not proved/);
  // QUOTE-4 was proved by hand against wording it no longer has: listed, and as void.
  expect(page.documents.testSummary).toMatch(
    /QUOTE-4-E1 in production \(flag on\): void: the example has changed since/,
  );
  expect(page.hash).toMatch(/^[0-9a-f]{64}$/);
  expect((await pack()).hash).toBe(page.hash);
});

test('with no source control the change log says so; the rest of the pack is whole', async () => {
  const { pack } = setup({ sourceControl: false });
  const page = await pack();
  expect(page.documents.changeLog).toMatch(/Source control is not configured/);
  expect(page.items).toHaveLength(4);
});

test('a release that is not there is not found, and an id that could not be one never reaches the tracker', async () => {
  const { app } = setup();
  for (const id of ['nope', '..%2Fx', 'a%20b']) {
    const res = await app.request(`/api/releases/${id}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'release_not_found' });
  }
});

test('the owner records the decision, bound to the pack they were shown, on every slice of the release and in the gate log', async () => {
  const { post, pack, deps } = setup();
  const shown = await pack();
  const res = await post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Proved, and the pilot ran clean.',
    packHash: shown.hash,
  });
  expect(res.status).toBe(200);
  const after = ReleasePackResponseSchema.parse(await res.json());
  expect(after.decision).toMatchObject({
    decision: 'release',
    reason: 'Proved, and the pilot ran clean.',
    by: 'Demo User',
    email: 'demo@example.com',
    packHash: shown.hash,
    tickets: shown.tickets,
    current: true,
  });
  for (const key of ['CLAIM-1', 'QUOTE-3', 'QUOTE-4']) {
    expect(await readDecisions(deps.tracker, key)).toEqual([
      expect.objectContaining({ versionId: 'rel-2026-11', packHash: shown.hash }),
    ]);
    expect((await readGateLog(deps, key))[0]?.what).toBe(
      `Release 2026.11: decided to release, on pack ${shown.hash.slice(0, 12)}`,
    );
  }
  // It decides nothing else: no ticket moved, no version marked released, no flag stepped.
  expect((await deps.tracker.getSlice('CLAIM-1'))?.stage).toBe('in-release-testing');
  expect(
    (await deps.releases?.listVersions())?.versions.find((version) => version.id === 'rel-2026-11')?.released,
  ).toBe(false);
  expect((await deps.flags?.read('CLAIM-1'))?.steps).toHaveLength(3);
});

test('when the pack changes afterwards, the decision is shown as made on an older pack', async () => {
  const { post, pack } = setup();
  const shown = await pack();
  await post(`${RELEASE}/decision`, {
    decision: 'do-not-release',
    reason: 'QUOTE-4 is not proved.',
    packHash: shown.hash,
  });
  // Evidence changes: someone proves QUOTE-4 in production.
  await post('/api/slices/QUOTE-4/proof/evidence', {
    exampleId: 'QUOTE-4-E1',
    environment: 'production',
    result: 'passed',
    flag: 'on',
    note: '',
  });
  const after = await pack();
  expect(after.hash).not.toBe(shown.hash);
  expect(after.decision).toMatchObject({ decision: 'do-not-release', current: false, packHash: shown.hash });
  expect(after.items.find((item) => item.key === 'QUOTE-4')?.group).toBe('proved');
});

test('nobody can decide on a pack they were not shown', async () => {
  const { post, pack, deps } = setup();
  const shown = await pack();
  for (const packHash of ['0'.repeat(64), shown.hash.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))]) {
    const res = await post(`${RELEASE}/decision`, { decision: 'release', reason: 'Go.', packHash });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'pack_changed' });
  }
  // The pack moves between their reading it and their deciding: the decision is refused.
  await post('/api/slices/QUOTE-4/proof/evidence', {
    exampleId: 'QUOTE-4-E1',
    environment: 'production',
    result: 'failed',
    flag: 'on',
    note: '',
  });
  expect(
    (await post(`${RELEASE}/decision`, { decision: 'release', reason: 'Go.', packHash: shown.hash })).status,
  ).toBe(409);
  expect(await readDecisions(deps.tracker, 'CLAIM-1')).toEqual([]);
  // A request without a hash, a reason or a decision is no decision; nor is one that names its own decider.
  for (const body of [
    { decision: 'release', reason: 'Go.' },
    { decision: 'release', reason: '', packHash: shown.hash },
    { decision: 'approve', reason: 'Go.', packHash: shown.hash },
    { decision: 'release', reason: 'Go.', packHash: shown.hash, by: 'The CEO' },
    { decision: 'release', reason: 'Go.', packHash: shown.hash, tickets: [] },
  ]) {
    expect((await post(`${RELEASE}/decision`, body)).status).toBe(400);
  }
  expect(
    (
      await post(
        `${RELEASE}/decision`,
        { decision: 'release', reason: 'Go.', packHash: shown.hash },
        { 'content-type': 'text/plain' },
      )
    ).status,
  ).toBe(415);
});

test('only a listed release owner can record a decision', async () => {
  const ana = { id: 'u-ana', name: 'Ana Lima', email: 'ana@example.test', emailVerified: true };
  const bo = { id: 'u-bo', name: 'Bo Chen', email: 'bo@example.test', emailVerified: true };
  const owners = { owners: ['ana@example.test'] };

  const other = setup({ release: owners, as: bo });
  const shown = await other.pack();
  expect(shown.canDecide).toBe(false);
  expect(shown.whyNot).toMatch(/release\.owners/);
  const refused = await other.post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Go.',
    packHash: shown.hash,
  });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: 'not_release_owner' });
  expect(await readDecisions(other.deps.tracker, 'CLAIM-1')).toEqual([]);

  // An address nobody vouched for is not the owner's, whatever it says.
  const unverified = setup({ release: owners, as: { ...ana, emailVerified: false } });
  expect(
    (
      await unverified.post(`${RELEASE}/decision`, {
        decision: 'release',
        reason: 'Go.',
        packHash: shown.hash,
      })
    ).status,
  ).toBe(403);

  const owner = setup({ release: owners, as: ana });
  const mine = await owner.pack();
  expect(mine.canDecide).toBe(true);
  const ok = await owner.post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Go.',
    packHash: mine.hash,
  });
  expect(ok.status).toBe(200);
  expect(ReleasePackResponseSchema.parse(await ok.json()).decision).toMatchObject({
    by: 'Ana Lima',
    email: 'ana@example.test',
  });
});

test('with writing switched off the pack is shown and no decision can be recorded', async () => {
  const { deps, app } = setup();
  deps.trackerWriter = null;
  const page = ReleasePackResponseSchema.parse(await (await app.request(RELEASE)).json());
  expect(page.canDecide).toBe(false);
  expect(page.whyNot).toMatch(/Writing to the tracker is switched off/);
  const res = await app.request(`${RELEASE}/decision`, {
    method: 'POST',
    headers: JSON_TYPE,
    body: JSON.stringify({ decision: 'release', reason: 'Go.', packHash: page.hash }),
  });
  expect(res.status).toBe(409);
});

test('a release with more slices than a decision is written on is refused a decision, and says why', async () => {
  const { deps, post, pack } = setup();
  const releases = deps.releases;
  if (!releases) throw new Error('no releases');
  const listTickets = releases.listTickets.bind(releases);
  releases.listTickets = async (id) => {
    const list = await listTickets(id);
    if (!list) return list;
    const extra = Array.from({ length: 31 }, (_, i) => ({
      ...(list.tickets[0] as (typeof list.tickets)[number]),
      key: `CLAIM-${900 + i}`,
      kind: 'slice' as const,
      parentKey: null,
    }));
    return { ...list, tickets: [...list.tickets, ...extra] };
  };
  const page = await pack();
  expect(page.canDecide).toBe(false);
  expect(page.whyNot).toMatch(/more than 30 slices/);
  expect(page.notes.join(' ')).toMatch(/were not read/);
  const res = await post(`${RELEASE}/decision`, { decision: 'release', reason: 'Go.', packHash: page.hash });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: 'release_too_big' });
});

test('a changed example voids its proof in the groups, the pack and the decision alike', async () => {
  const { deps, post, pack } = setup();
  const before = await pack();
  await post(`${RELEASE}/decision`, { decision: 'release', reason: 'Go.', packHash: before.hash });
  const getSlice = deps.tracker.getSlice.bind(deps.tracker);
  deps.tracker.getSlice = async (key) => {
    const slice = await getSlice(key);
    const first = slice?.examples[0];
    if (!slice || !first || key !== 'CLAIM-1') return slice;
    return {
      ...slice,
      examples: [
        makeExample(first.id, first.given, first.when, 'the claim is recorded and the holder is told'),
        ...slice.examples.slice(1),
      ],
    };
  };
  const after = await pack();
  expect(after.items.find((item) => item.key === 'CLAIM-1')?.group).toBe('attention');
  expect(after.changedAfterProof.map((slice) => slice.key)).toContain('CLAIM-1');
  expect(after.documents.releaseNotes).toMatch(/Nothing in this release is proved/);
  expect(after.documents.testSummary).toMatch(/\| CLAIM-1 .* \| 1 of 2 \| 1 of 2 \| 1 of 2 \|/);
  expect(after.hash).not.toBe(before.hash);
  expect(after.decision?.current).toBe(false);
});

test("the Release board's marks: what is dark, and where status and flag disagree", async () => {
  const { app, post } = setup();
  const marks = (await (await app.request('/api/release/marks')).json()) as {
    dark: string[];
    mismatches: Array<{ key: string; message: string }>;
  };
  expect(marks.dark).toEqual(expect.arrayContaining(['QUOTE-3', 'QUOTE-31', 'QUOTE-32', 'CLAIM-13']));
  expect(marks.mismatches).toEqual([]);
  // QUOTE-6 is Released, and its flag is then recorded as on for testers only.
  await post('/api/slices/QUOTE-6/proof/flag', {
    rung: 'testers',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  const after = (await (await app.request('/api/release/marks')).json()) as {
    mismatches: Array<{ key: string; message: string }>;
  };
  expect(after.mismatches).toEqual([
    { key: 'QUOTE-6', message: 'The stage is Released, but the flag is recorded as on for testers.' },
  ]);
});

test('the walk summary points out a slice whose flag is on for everyone while its stage is not Released', async () => {
  const { app, post } = setup();
  const before = (await (await app.request('/api/board')).json()) as {
    summary: { flagDisagrees?: unknown[] };
  };
  expect(before.summary.flagDisagrees).toEqual([]);
  // QUOTE-5 is in release testing; its flag is recorded on for everyone, with a reason.
  await post('/api/slices/QUOTE-5/proof/flag', {
    rung: 'everyone',
    audience: null,
    note: '',
    rehearsed: true,
    rehearsalNote: '',
    reason: 'Switched on early for the campaign.',
  });
  const after = (await (await app.request('/api/board')).json()) as {
    summary: { flagDisagrees?: Array<{ key: string; message: string }> };
  };
  expect(after.summary.flagDisagrees).toEqual([
    expect.objectContaining({
      key: 'QUOTE-5',
      message: 'The flag is recorded as on for everyone, but the stage is not Released.',
    }),
  ]);
  // It moved nothing.
  expect(
    ((await (await app.request('/api/slices/QUOTE-5')).json()) as { slice: { stage: string } }).slice.stage,
  ).toBe('in-release-testing');
});
