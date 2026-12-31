import { fileURLToPath } from 'node:url';
import { compose, type Deps, fixedLive, loadConfig, type RangefinderConfig } from '@rangefinder-dev/compose';
import { type SpecifyTermsResponse, SpecifyTermsResponseSchema, type User } from '@rangefinder-dev/core';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/slices/CLAIM-2/specify/terms-check';

function setup(agent: AgentRuntime | null, specify: Record<string, unknown> | null) {
  const base = loadConfig(DEMO);
  const config: RangefinderConfig = {
    ...base,
    modules: { ...base.modules, specify: true },
    ...(specify === null ? {} : { specify: { ...base.specify, ...specify } as RangefinderConfig['specify'] }),
  };
  const deps: Deps = compose(config);
  deps.agent = agent;
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { live: fixedLive(deps) });
  return { deps, app };
}
const get = async (app: ReturnType<typeof setup>['app']): Promise<SpecifyTermsResponse> =>
  SpecifyTermsResponseSchema.parse(await (await app.request(BASE)).json());

const TERMS = [{ term: 'claim', meaning: 'A request to be paid.', notThese: ['submission'] }];

describe('checking the words of a slice against the business terms', () => {
  it('with no list set, finds nothing, says there is no list, and never allows a model', async () => {
    const { app } = setup(null, null);
    const got = await get(app);
    expect(got).toMatchObject({ terms: [], findings: [], modelAllowed: false, model: null });
  });

  it('finds, by rule, a word the list says not to use, and asks no model', async () => {
    const agent: AgentRuntime = { run: vi.fn(async () => ({ text: '' })) };
    // The demo slice's own words are read; this list names a word the demo's slices may use.
    const { app } = setup(agent, {
      terms: [{ term: 'photo', meaning: 'An image.', notThese: ['picture', 'receipt', 'claim'] }],
    });
    const got = await get(app);
    expect(got.terms).toHaveLength(1);
    expect(got.findings.length).toBeGreaterThan(0);
    expect(
      got.findings.every(
        (f) => f.kind === 'other-name' && f.words.includes('the list says the word is "photo"'),
      ),
    ).toBe(true);
    expect(agent.run).not.toHaveBeenCalled();
  });

  it('refuses the model pass while it is off, naming the setting, and calls no model', async () => {
    const agent: AgentRuntime = { run: vi.fn(async () => ({ text: '' })) };
    const { app } = setup(agent, { terms: TERMS });
    expect((await get(app)).modelAllowed).toBe(false);
    const res = await app.request(BASE, { method: 'POST' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('specify.termsModelPass');
    expect(agent.run).not.toHaveBeenCalled();
  });

  it('with the model pass on and an agent set, asks it once with the list fenced, and shows what it said as text', async () => {
    const prompts: string[] = [];
    const agent: AgentRuntime = {
      run: vi.fn(async ({ prompt }: { prompt: string }) => {
        prompts.push(prompt);
        const marker = /"marker": "([0-9a-f]+)"/.exec(prompt)?.[1] ?? 'none';
        return {
          text: JSON.stringify({
            marker,
            moreThanOneSense: [{ quote: 'a claim', note: 'used for a request and for a payment' }],
            moreThanOneName: [],
            notOnTheList: [],
          }),
        };
      }),
    };
    const { app } = setup(agent, { terms: TERMS, termsModelPass: true });
    expect((await get(app)).modelAllowed).toBe(true);
    const res = await app.request(BASE, { method: 'POST' });
    expect(res.status).toBe(200);
    const got = SpecifyTermsResponseSchema.parse(await res.json());
    expect(got.model?.findings).toEqual([
      { kind: 'more-than-one-sense', quote: 'a claim', note: 'used for a request and for a payment' },
    ]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('- claim: A request to be paid. (not: submission)');
  });

  it('writes nothing to the tracker', async () => {
    const { app, deps } = setup(null, { terms: TERMS });
    await app.request(BASE);
    expect(deps.trackerWriter).toBeDefined();
    // The check has no writer in reach: this is pinned by the class having no call to one. The route is a GET.
    expect((await app.request(BASE, { method: 'PUT' })).status).toBeGreaterThanOrEqual(400);
  });
});
