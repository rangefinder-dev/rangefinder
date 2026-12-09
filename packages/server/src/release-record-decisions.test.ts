import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReleaseDecisionPageSchema, ReleasePackResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

// The decision to release is the release's, kept on its own issue. A decision made on a fix
// version before still reads, as made on the deployment.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(modules: Record<string, boolean> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, ...modules },
    release: { flagLevel: 'gradual' },
  });
  const deps: Deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const page = async () =>
    ReleaseDecisionPageSchema.parse(await (await app.request('/api/release-records/REL-1/decision')).json());
  /** Decides, answering the gate with a comment where one is asked for: as a person would. */
  const decide = async (decision: 'release' | 'do-not-release', shownHash: string) => {
    const body = { decision, reason: 'The pilot is ready.', shownHash };
    const first = await post('/api/release-records/REL-1/decision', body);
    if (first.status !== 409) return first;
    const said = (await first.clone().json()) as { error: string; gates?: Array<{ id: string }> };
    if (said.error !== 'comment_needed') return first;
    return post('/api/release-records/REL-1/decision', {
      ...body,
      comment: 'Health signals follow in the next deployment.',
      gates: (said.gates ?? []).map((gate) => gate.id),
    });
  };
  return { deps, app, post, page, decide };
}

test('a release has a decision page: nothing decided, what the owner is shown, and who may decide', async () => {
  const { page } = setup();
  const shown = await page();
  expect(shown.release).toEqual({ key: 'REL-1', name: 'Claims pilot' });
  expect(shown.shownHash).toMatch(/^[0-9a-f]{64}$/);
  expect(shown.decisions).toEqual([]);
  expect(shown.canDecide).toBe(true);
});

test('a decision is refused for anything but what the owner was shown, and recorded for what they were', async () => {
  const { page, post, decide } = setup();
  const stale = await post('/api/release-records/REL-1/decision', {
    decision: 'release',
    reason: 'Ready.',
    shownHash: 'ab'.repeat(32),
  });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as { error: string }).error).toBe('pack_changed');
  const done = await decide('release', (await page()).shownHash);
  expect(done.status).toBe(200);
  const after = ReleaseDecisionPageSchema.parse(await done.json());
  expect(after.decisions).toHaveLength(1);
  expect(after.decisions[0]).toMatchObject({ decision: 'release', by: 'Ana Lima', current: true });
});

test('a re-decision keeps the earlier one, marked replaced; and a change to the release makes a decision not current', async () => {
  const { page, post, decide } = setup();
  await decide('release', (await page()).shownHash);
  await decide('do-not-release', (await page()).shownHash);
  const two = await page();
  expect(two.decisions.map((one) => [one.decision, one.replaced ?? false, one.current])).toEqual([
    ['do-not-release', false, true],
    ['release', true, false],
  ]);
  // The release flag moves: what the owner was shown is not what the release is now.
  const flag = await post('/api/release-records/REL-1/flag', {
    rung: 'testers',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(flag.status).toBe(200);
  const later = await page();
  expect(later.shownHash).not.toBe(two.shownHash);
  expect(later.decisions[0]?.current).toBe(false);
});

test('the decision is a note of its own kind on the release’s own issue, with a line in each slice’s gate log', async () => {
  const { deps, page, decide } = setup();
  await decide('release', (await page()).shownHash);
  const note = await deps.tracker.getItemNote?.('REL-1', 'release-record-decision');
  expect(note?.text).toContain('Release decision for Claims pilot');
  const log = await readGateLog(deps, 'CLAIM-1');
  expect(
    log.some((entry) => /Release Claims pilot: decided to release \(release REL-1\)/.test(entry.what)),
  ).toBe(true);
});

test('a decision made on a fix version before still reads, shown as made on the deployment', async () => {
  const { app, post, page, decide } = setup();
  const pack = ReleasePackResponseSchema.parse(await (await app.request('/api/releases/rel-2026-11')).json());
  const old = await post('/api/releases/rel-2026-11/decision', {
    decision: 'release',
    reason: 'The 2026.11 deployment was sound.',
    packHash: pack.hash,
    comment: 'Health signals follow.',
    gates: ['health-signals-before-release'],
  });
  expect(old.status).toBe(200);
  await decide('release', (await page()).shownHash);
  const shown = await page();
  expect(shown.madeOnDeployment).toEqual([
    expect.objectContaining({
      deployment: '2026.11',
      decision: 'release',
      reason: 'The 2026.11 deployment was sound.',
    }),
  ]);
  // The decision on the release is its own, and is not the deployment's.
  expect(shown.decisions).toHaveLength(1);
});

// The removal of the release flag is a task of its own, prompted once every slice has a Learn decision.
const LINE = {
  expect: 'More claims are sent with a photo.',
  number: '30% of claims',
  measuredIn: 'Claims dashboard',
};

async function learned(post: ReturnType<typeof setup>['post'], key: string) {
  expect(
    (await post(`/api/slices/${key}/learn/expectation`, { lines: [LINE], reviewOn: '2026-11-20' })).status,
  ).toBe(200);
  expect(
    (
      await post(`/api/slices/${key}/learn/decision`, {
        decision: 'continue',
        why: 'It did what was expected.',
        seen: [{ result: 'met', line: 'Calls fell.' }],
      })
    ).status,
  ).toBe(200);
}

test('the release flag has its own removal task, prompted only once the flag is recorded and every slice has a Learn decision, raised once and apart from the slices', async () => {
  const { page, post, app } = setup();
  expect((await page()).flagRemoval).toBeNull();
  const flagged = await post('/api/release-records/REL-1/flag', {
    rung: 'testers',
    audience: null,
    note: 'Switched in the flag service.',
    rehearsalNote: '',
    rehearsed: null,
    reason: null,
  });
  expect(flagged.status).toBe(200);
  // Flag recorded, but no slice has a Learn decision yet: no prompt.
  expect((await page()).flagRemoval).toBeNull();
  await learned(post, 'CLAIM-1');
  expect((await page()).flagRemoval).toBeNull();
  await learned(post, 'CLAIM-2');
  const prompt = (await page()).flagRemoval;
  expect(prompt?.title).toBe('Remove the release flag of Claims pilot');
  expect(prompt?.text).toMatch(/Close this task only after the review has been held/);
  expect(prompt?.text).toMatch(/task of its own/);
  expect(prompt?.canCreate).toBe(true);
  const first = await post('/api/release-records/REL-1/flag-removal', {});
  expect(first.status).toBe(200);
  const raised = ReleaseDecisionPageSchema.parse(await first.json()).flagRemoval?.task;
  expect(raised).toMatch(/^[A-Z]+-\d+$/);
  // Asking again makes nothing twice.
  const again = ReleaseDecisionPageSchema.parse(
    await (await post('/api/release-records/REL-1/flag-removal', {})).json(),
  );
  expect(again.flagRemoval?.task).toBe(raised);
  // The slice's own prompt is a different task, and says so.
  const sliceLearn = (await (await app.request('/api/slices/CLAIM-1/learn')).json()) as {
    flagRemoval: { text: string; task: string | null } | null;
  };
  expect(sliceLearn.flagRemoval?.task ?? null).not.toBe(raised);
  if (sliceLearn.flagRemoval) {
    expect(sliceLearn.flagRemoval.text).toMatch(/flag of the slice/);
    expect(sliceLearn.flagRemoval.text).toMatch(/only after the review/);
  }
});

// What is let go is said, and no gate comment is lost with it.
test('older decisions let go past the note’s bounds are counted on the page and in the gate log, and the gate comment given with the first stays whole apart', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, specify: true },
    release: { flagLevel: 'gradual' },
  });
  let tick = new Date(SAMPLE_TODAY).getTime();
  const deps: Deps = compose(
    config,
    {},
    {
      clock: {
        now: () => {
          tick += 60_000;
          return new Date(tick);
        },
      },
    },
  );
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const send = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const read = async () =>
    ReleaseDecisionPageSchema.parse(await (await app.request('/api/release-records/REL-1/decision')).json());
  const whole = `Health signals follow in the next deployment. ${'x'.repeat(900)}`;
  const first = await send('/api/release-records/REL-1/decision', {
    decision: 'release',
    reason: 'Ready.',
    shownHash: (await read()).shownHash,
  });
  const gates = ((await first.json()) as { gates?: Array<{ id: string }> }).gates ?? [];
  expect(gates.length).toBeGreaterThan(0);
  expect(
    (
      await send('/api/release-records/REL-1/decision', {
        decision: 'release',
        reason: 'Ready.',
        shownHash: (await read()).shownHash,
        comment: whole,
        gates: gates.map((gate) => gate.id),
      })
    ).status,
  ).toBe(200);
  for (let n = 0; n < 21; n += 1) {
    const res = await send('/api/release-records/REL-1/decision', {
      decision: 'do-not-release',
      reason: `Not yet, round ${n}.`,
      shownHash: (await read()).shownHash,
    });
    expect(res.status).toBe(200);
  }
  const page = await read();
  expect(page.decisionsLetGo).toBeGreaterThan(0);
  expect(page.notes.join(' ')).toMatch(/no longer kept on this release/);
  // The decision that carried the comment may be gone; the comment is whole apart from it.
  expect(page.gateAnswers[0]?.comment).toBe(whole);
  const log = await readGateLog(deps, 'CLAIM-1');
  expect(log.some((line) => /Release decisions no longer kept on release REL-1/.test(line.what))).toBe(true);
});
