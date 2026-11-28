import { fileURLToPath } from 'node:url';
import { compose, type Deps, fixedLive, loadConfig, settingSchemas } from '@rangefinder-dev/compose';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER } from './plan-page.js';
import { SECOND_OPINION_MARKER, SecondOpinionStateSchema } from './plan-second-opinion.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
// CLAIM-1 comes with a plan kept and approved; CLAIM-2 has none.
const BASE = '/api/slices/CLAIM-1/plan/second-opinion';
const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(
  options: {
    agent?: boolean;
    writes?: boolean;
    limits?: { perPersonPerDay: number; perDay: number };
    memoryLimits?: { perPersonPerDay: number; perDay: number };
    clock?: () => number;
  } = {},
) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, plan: true } });
  if (options.writes === false) deps.trackerWriter = null;
  const prompts: string[] = [];
  const agent: AgentRuntime = {
    run: async ({ prompt }) => {
      prompts.push(prompt);
      const marker = prompt.match(/"marker": "([0-9a-f]{24})"/)?.[1] ?? 'none';
      return {
        text: JSON.stringify({
          marker,
          simpler: ['Reuse the existing submit endpoint.'],
          exists: [],
          asked: ['Nothing in the plan asks for the audit table.'],
        }),
      };
    },
  };
  deps.agent = options.agent === false ? null : agent;
  const store = options.limits
    ? openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() })
    : null;
  const app = createApp(deps, {
    logError: () => undefined,
    live: { ...fixedLive(deps), store },
    secondOpinion: {
      ...(options.limits || options.memoryLimits ? { limits: options.limits ?? options.memoryLimits } : {}),
      ...(options.clock ? { now: options.clock } : {}),
    },
  });
  const post = (path: string, body: unknown = {}) =>
    app.request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  const notes = async () => ({
    plan: (await deps.tracker.getNote('CLAIM-1', PLAN_MARKER))?.text,
    approval: (await deps.tracker.getNote('CLAIM-1', PLAN_APPROVAL_MARKER))?.text,
    opinion: (await deps.tracker.getNote('CLAIM-1', SECOND_OPINION_MARKER))?.text ?? null,
  });
  return { deps, app, post, prompts, notes };
}

test('asking gives the three headed sections as advice, from one call given only the plan and the guidance, and writes nothing', async () => {
  const { post, prompts, notes, deps } = setup();
  const before = await notes();
  const res = await post(BASE);
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    opinion: { sections: { heading: string; points: string[] }[] };
    planHash: string;
  };
  expect(body.opinion.sections.map((s) => [s.heading, s.points])).toEqual([
    ['Is there a simpler way?', ['Reuse the existing submit endpoint.']],
    ['Does this already exist?', []],
    ['Did anyone ask for this?', ['Nothing in the plan asks for the audit table.']],
  ]);
  expect(body.planHash).toMatch(/^[0-9a-f]{64}$/);
  expect(prompts).toHaveLength(1);
  // Only the plan and the standing guidance: nothing of the slice's ticket.
  const slice = await deps.tracker.getSlice('CLAIM-1');
  expect(slice?.intent.length).toBeGreaterThan(10);
  expect(prompts[0]).not.toContain(slice?.intent ?? 'x');
  expect(prompts[0]).not.toContain(slice?.examples[0]?.then ?? 'x');
  // Neither the plan nor its approval is touched, and no note is left.
  expect(await notes()).toEqual(before);
  expect(before.opinion).toBeNull();
});

test('the state says whether one can be asked for, and why not', async () => {
  const on = setup();
  expect(SecondOpinionStateSchema.parse(await (await on.app.request(BASE)).json())).toEqual({
    available: true,
    reason: null,
    // With no store the count is kept in memory, with the same numbers: never unbounded.
    leftToday: 20,
    kept: null,
  });
  const off = setup({ agent: false });
  const state = SecondOpinionStateSchema.parse(await (await off.app.request(BASE)).json());
  expect(state.available).toBe(false);
  expect(state.reason).toBe('No model is configured here, so there is nobody to ask for a second opinion.');
  const refused = await off.post(BASE);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'second_opinion_no_model' });
  // A slice with no plan kept has nothing to give an opinion on.
  const none = await on.post('/api/slices/CLAIM-2/plan/second-opinion');
  expect(none.status).toBe(409);
  expect(await none.json()).toMatchObject({ error: 'no_plan' });
  expect(on.prompts).toHaveLength(0);
});

test("keeping it is a person's act: it becomes one note on the ticket in their name, and the plan and its approval stay as they were", async () => {
  const { post, notes, app, deps } = setup();
  const asked = (await (await post(BASE)).json()) as { id: string; opinion: unknown; planHash: string };
  const before = await notes();
  const kept = await post(`${BASE}/keep`, { id: asked.id });
  expect(kept.status).toBe(200);
  const after = await notes();
  expect(after.plan).toBe(before.plan);
  expect(after.approval).toBe(before.approval);
  expect(after.opinion).toContain('Is there a simpler way?\n- Reuse the existing submit endpoint.');
  expect(after.opinion).toContain('Does this already exist?\n- Nothing raised.');
  expect(after.opinion).toContain('Advice: it changes nothing.');
  const state = SecondOpinionStateSchema.parse(await (await app.request(BASE)).json());
  expect(state.kept?.text).toBe(after.opinion);
  expect(state.kept?.by).toBe((await deps.tracker.getNote('CLAIM-1', SECOND_OPINION_MARKER))?.by);
  // The plan page is as it was: still approved.
  const page = (await (await app.request('/api/slices/CLAIM-1/plan')).json()) as {
    plan: { approval: { current: boolean } };
  };
  expect(page.plan.approval.current).toBe(true);
});

test('keeping names an opinion the server produced, by the id it issued: text from the client is never accepted', async () => {
  const off = setup({ writes: false });
  const asked = (await (await off.post(BASE)).json()) as { id: string; opinion: unknown; planHash: string };
  expect(asked.id).toMatch(/^[0-9a-f-]{36}$/);
  const refused = await off.post(`${BASE}/keep`, { id: asked.id });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'writes_off' });

  const on = setup();
  const mine = (await (await on.post(BASE)).json()) as { id: string; opinion: unknown; planHash: string };
  // The old shape, carrying the words to keep, is not a request at all.
  const forged = await on.post(`${BASE}/keep`, {
    planHash: mine.planHash,
    opinion: {
      sections: [
        { id: 'simpler', points: ['FORGED: the model says ship it.'] },
        { id: 'exists', points: [] },
        { id: 'asked', points: [] },
      ],
    },
  });
  expect(forged.status).toBe(400);
  const both = await on.post(`${BASE}/keep`, { id: mine.id, opinion: mine.opinion });
  expect(both.status).toBe(400);
  // An id the server does not hold: another server's, a made-up one, or one from before a restart.
  const unknown = await on.post(`${BASE}/keep`, { id: asked.id });
  expect(unknown.status).toBe(409);
  expect(await unknown.json()).toEqual({
    error: 'second_opinion_not_held',
    reason:
      'That second opinion is no longer held here: it was asked for more than 30 minutes ago, or the server has restarted since. Ask again.',
  });
  // An id is for the slice it was asked about.
  const elsewhere = await on.post('/api/slices/CLAIM-2/plan/second-opinion/keep', { id: mine.id });
  expect(elsewhere.status).toBe(409);
  expect((await on.notes()).opinion).toBeNull();
  // What is kept is what the model said, word for word.
  expect((await on.post(`${BASE}/keep`, { id: mine.id })).status).toBe(200);
  expect((await on.notes()).opinion).toContain('- Reuse the existing submit endpoint.');
  expect((await on.notes()).opinion).not.toContain('FORGED');
});

test('an opinion is held for thirty minutes and no longer, and only the newest five of one person are held', async () => {
  let now = Date.parse('2026-11-28T10:00:00.000Z');
  const { post } = setup({ clock: () => now });
  const first = (await (await post(BASE)).json()) as { id: string };
  now += 31 * 60_000;
  const late = await post(`${BASE}/keep`, { id: first.id });
  expect(late.status).toBe(409);
  expect(await late.json()).toMatchObject({ error: 'second_opinion_not_held' });

  const ids: string[] = [];
  for (let i = 0; i < 6; i += 1) ids.push(((await (await post(BASE)).json()) as { id: string }).id);
  expect((await post(`${BASE}/keep`, { id: ids[0] })).status).toBe(409);
  expect((await post(`${BASE}/keep`, { id: ids[5] })).status).toBe(200);
});

test('with no model configured there is nothing to keep', async () => {
  const { post, deps } = setup();
  const asked = (await (await post(BASE)).json()) as { id: string };
  deps.agent = null;
  const res = await post(`${BASE}/keep`, { id: asked.id });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: 'second_opinion_no_model' });
});

test('with no store the asks are still counted, in memory, for the person and for everyone: never unbounded', async () => {
  const { post, app, prompts } = setup({ memoryLimits: { perPersonPerDay: 3, perDay: 10 } });
  const left = async () => SecondOpinionStateSchema.parse(await (await app.request(BASE)).json()).leftToday;
  expect(await left()).toBe(3);
  for (let i = 0; i < 3; i += 1) expect((await post(BASE)).status).toBe(200);
  expect(await left()).toBe(0);
  const fourth = await post(BASE);
  expect(fourth.status).toBe(429);
  expect(await fourth.json()).toMatchObject({ error: 'second_opinion_limit' });
  // The "clear" question of the pack check is counted with them.
  const clear = await post('/api/slices/CLAIM-1/context/clear');
  expect(clear.status).toBe(429);
  expect(prompts).toHaveLength(3);
});

test('it is counted for each person for the day, and refused at the limit, with the count saying what is left', async () => {
  const { post, app, prompts } = setup({ limits: { perPersonPerDay: 2, perDay: 10 } });
  const left = async () => SecondOpinionStateSchema.parse(await (await app.request(BASE)).json()).leftToday;
  expect(await left()).toBe(2);
  expect((await post(BASE)).status).toBe(200);
  expect(await left()).toBe(1);
  expect((await post(BASE)).status).toBe(200);
  const third = await post(BASE);
  expect(third.status).toBe(429);
  expect(await third.json()).toMatchObject({ error: 'second_opinion_limit' });
  expect(prompts).toHaveLength(2);
});

test('a model that does not answer is said plainly, and is not counted', async () => {
  const { post, app, deps } = setup({ limits: { perPersonPerDay: 2, perDay: 10 } });
  deps.agent = { run: async () => ({ text: 'no json here' }) };
  const res = await post(BASE);
  expect(res.status).toBe(502);
  expect(await res.json()).toMatchObject({
    error: 'second_opinion_failed',
    reason: 'The model answered with nothing that could be read as a second opinion.',
  });
  expect(SecondOpinionStateSchema.parse(await (await app.request(BASE)).json()).leftToday).toBe(2);
});
