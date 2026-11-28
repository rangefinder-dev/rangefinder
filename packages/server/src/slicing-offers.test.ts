import { fileURLToPath } from 'node:url';
import { compose, type Deps, fixedLive, loadConfig, settingSchemas } from '@rangefinder-dev/compose';
import {
  RequestOverlapResponseSchema,
  RequestSummaryResponseSchema,
  SliceCandidatesResponseSchema,
  type User,
} from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test, vi } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };

/** A stand-in for a model: it answers with `answer`, carrying the marker it was given. No real model is asked. */
function answering(answer: Record<string, unknown> = {}) {
  const prompts: string[] = [];
  const agent: AgentRuntime = {
    run: vi.fn(async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      const marker = /"marker": "([0-9a-f]+)"/.exec(prompt)?.[1] ?? 'none';
      return { text: JSON.stringify({ marker, ...answer }) };
    }),
  };
  return { agent, prompts };
}

function setup(
  options: {
    agent?: AgentRuntime | null;
    specify?: boolean;
    store?: boolean;
    limits?: { perPersonPerDay: number; perDay: number };
  } = {},
) {
  const base = loadConfig(DEMO);
  const config = {
    ...base,
    modules: { ...base.modules, ...(options.specify === false ? {} : { specify: true }) },
    ...(options.limits ? { specify: { limits: options.limits } } : {}),
  };
  const deps: Deps = compose(config);
  deps.agent = options.agent === undefined ? null : options.agent;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: 'Ana Lima', email: `${who}@example.test` };
    },
  };
  const logged: unknown[] = [];
  const store = options.store
    ? openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() })
    : null;
  const app = createApp(deps, {
    logError: (error) => logged.push(error),
    live: { ...fixedLive(deps), store },
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const notes = () => {
    const writer = deps.trackerWriter as unknown as { notes(key: string): unknown[] } | null;
    return writer;
  };
  return { app, deps, post, logged, notes };
}
/** A feature of the sample that has slices. */
async function featureOf(deps: Deps): Promise<{ key: string; slices: string[] }> {
  const { slices } = await deps.tracker.listSlices({});
  const key = slices.find((slice) => slice.featureKey !== null)?.featureKey as string;
  // Its slices, that is: a spike or enabling work is not a slice and is not given as one.
  const own = slices.filter((slice) => slice.featureKey === key && slice.kind === undefined);
  return { key, slices: own.map((slice) => slice.title) };
}

test('candidate slices for a feature: the model is given the feature’s title, its existing slices and what was pasted; the candidates come back as offers and nothing is created', async () => {
  const { agent, prompts } = answering({
    candidates: [{ title: 'Make a claim, slice 9: claim with a photo', outcome: 'A claim carries a photo.' }],
  });
  const { post, deps } = setup({ agent });
  const feature = await featureOf(deps);
  const before = (await deps.tracker.listSlices({})).slices.length;
  const res = await post(`/api/features/${feature.key}/slice-candidates`, {
    description: 'Customers want to send a photo of the receipt.',
  });
  expect(res.status).toBe(200);
  const answer = SliceCandidatesResponseSchema.parse(await res.json());
  expect(answer.candidates).toEqual([
    {
      id: 'c0',
      title: 'Make a claim, slice 9: claim with a photo',
      outcome: 'A claim carries a photo.',
      why: '',
    },
  ]);
  expect(answer.draftedBy).toBe('the configured agent');
  expect(answer.given).toEqual({ slices: feature.slices.length, notGiven: 0 });
  for (const title of feature.slices) expect(prompts[0]).toContain(title);
  expect(prompts[0]).toContain('Customers want to send a photo of the receipt.');
  expect(prompts[0]).toContain('Feature, slice N: outcome');
  // Rangefinder creates nothing: the candidates are text to copy into the tracker.
  expect((await deps.tracker.listSlices({})).slices.length).toBe(before);
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('a summary of a pasted request, in the book’s shape; and overlap with what exists, from titles only, as advice', async () => {
  const summary = answering({
    whoAsked: 'The claims operations lead',
    outcome: 'Customers can claim for several items at once.',
    known: ['Most claims hold two items.'],
    notKnown: ['Whether a cap applies to the total.'],
    verdict: 'Build it',
  });
  const first = setup({ agent: summary.agent });
  const res = await first.post('/api/requests/summary', { text: 'Ops asked: several items in one claim.' });
  expect(res.status).toBe(200);
  const made = RequestSummaryResponseSchema.parse(await res.json());
  expect(made.summary).toEqual({
    whoAsked: 'The claims operations lead',
    outcome: 'Customers can claim for several items at once.',
    known: ['Most claims hold two items.'],
    notKnown: ['Whether a cap applies to the total.'],
  });
  expect(made.notices).toEqual([
    '1 item the agent returned was left out: not in the form asked for, or more than are taken.',
  ]);

  const { deps } = setup();
  const feature = await featureOf(deps);
  const title = feature.slices[0] as string;
  const overlap = answering({
    overlaps: [
      { kind: 'slice', title, why: 'Both are about claiming.' },
      { kind: 'slice', title: 'A slice nobody has', why: 'made up' },
    ],
  });
  const second = setup({ agent: overlap.agent });
  const found = await second.post('/api/requests/overlap', {
    text: 'Ops asked: several items in one claim.',
  });
  expect(found.status).toBe(200);
  const answer = RequestOverlapResponseSchema.parse(await found.json());
  expect(answer.overlaps).toEqual([{ id: 'o0', kind: 'slice', title, why: 'Both are about claiming.' }]);
  expect(answer.notices[0]).toBe(
    '1 item the agent returned was left out: not in the form asked for, or more than are taken.',
  );
  // Titles only: no intent, no key, no person and no team is in what the model was given.
  const prompt = overlap.prompts[0] ?? '';
  expect(prompt).toContain(title);
  expect(prompt).not.toMatch(/CLAIM-\d|Priya|claims\b.*team/);
  const intent =
    (await second.deps.tracker.listSlices({})).slices.find((slice) => slice.intent)?.intent ?? '';
  expect(intent).not.toBe('');
  expect(prompt).not.toContain(intent);
  expect(answer.given.slices).toBeGreaterThan(3);
  expect(answer.given.notGiven).toBe(0);
});

test('with no agent, with the Specify module off, from another site, or with nothing pasted, nothing is asked', async () => {
  const none = setup();
  const feature = await featureOf(none.deps);
  const refused = await none.post(`/api/features/${feature.key}/slice-candidates`, {});
  expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([
    409,
    'gather_not_configured',
  ]);
  const { agent } = answering({ candidates: [] });
  const off = setup({ agent, specify: false });
  expect((await off.post('/api/requests/summary', { text: 'x' })).status).toBe(404);
  const on = setup({ agent });
  expect(
    (
      await on.post(
        '/api/requests/summary',
        { text: 'x' },
        { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
  expect((await on.post('/api/requests/summary', { text: '   ' })).status).toBe(400);
  expect((await on.post('/api/requests/overlap', {})).status).toBe(400);
  expect((await on.post('/api/features/NOPE-1/slice-candidates', {})).status).toBe(404);
  expect(agent.run).not.toHaveBeenCalled();
});

test('an agent that fails is said in fixed words, its own words never reach the page, and it does not count towards the day', async () => {
  const down: AgentRuntime = {
    run: async () => {
      throw new PortUnavailableError('agent', 'sk-secret-detail from the provider');
    },
  };
  const { post, logged } = setup({ agent: down, store: true, limits: { perPersonPerDay: 1, perDay: 5 } });
  const res = await post('/api/requests/summary', { text: 'A request.' });
  expect(res.status).toBe(502);
  const body = JSON.stringify(await res.json());
  expect(body).toContain('gather_failed');
  expect(body).not.toContain('secret');
  expect(logged.length).toBe(1);
  // Not counted: the person may ask again.
  expect((await post('/api/requests/summary', { text: 'A request.' })).status).toBe(502);
});

test('an offer counts towards the same daily limits as a gathering', async () => {
  const { agent } = answering({ known: ['x'] });
  const { post } = setup({ agent, store: true, limits: { perPersonPerDay: 1, perDay: 5 } });
  expect((await post('/api/requests/summary', { text: 'A request.' })).status).toBe(200);
  const again = await post('/api/requests/overlap', { text: 'A request.' });
  expect([again.status, ((await again.json()) as { error: string }).error]).toEqual([
    429,
    'gather_daily_limit',
  ]);
  expect(agent.run).toHaveBeenCalledTimes(1);
});
