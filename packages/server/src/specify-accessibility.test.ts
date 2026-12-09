import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, fixedLive, loadConfig } from '@rangefinder-dev/compose';
import { type SpecifyPageResponse, SpecifyPageResponseSchema, type User } from '@rangefinder-dev/core';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/slices/CLAIM-2/specify';
const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(agent: AgentRuntime | null) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, specify: true } });
  deps.agent = agent;
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, {
    live: fixedLive(deps),
    specify: { now: () => Date.parse('2026-11-25T10:00:00Z') },
  });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  const read = async (): Promise<SpecifyPageResponse> =>
    SpecifyPageResponseSchema.parse(await (await app.request(BASE)).json());
  const linkDesign = () =>
    post('/api/slices/CLAIM-2/shape', {
      type: 'set-link',
      what: 'design',
      url: 'https://design.example.test/claims',
      label: 'Claim screens',
    });
  return { deps, app, post, read, linkDesign };
}

function answering(answer: Record<string, unknown>) {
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
const offered = {
  examples: [
    {
      title: 'Screen reader',
      given: 'a person using a screen reader',
      when: 'they add a photo',
      then: 'it says the photo was added',
    },
  ],
};

describe('accessibility on a slice with a linked design', () => {
  it('a slice with no design has no offer, no advice, and the route says why', async () => {
    const { agent } = answering(offered);
    const { read, post } = setup(agent);
    const page = await read();
    expect(page.accessibilityOffer).toBe(false);
    expect(page.advice).toEqual([]);
    const res = await post(`${BASE}/accessibility`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'no_design' });
    expect(agent.run).not.toHaveBeenCalled();
  });

  it('with a design linked the page offers it and advises that no example mentions assistive tools, and no ready condition changes', async () => {
    const { read, linkDesign } = setup(null);
    const before = (await read()).conditions;
    await linkDesign();
    const page = await read();
    expect(page.accessibilityOffer).toBe(true);
    expect(page.advice).toHaveLength(1);
    expect(page.advice[0]).toContain('assistive');
    // Only the design condition moves, and it is a condition the shape already had.
    expect(page.conditions.map((one) => one.id)).toEqual(before.map((one) => one.id));
    expect(page.conditions.filter((one, i) => one.met !== before[i]?.met).map((one) => one.id)).toEqual([
      'design',
    ]);
  });

  it('offers one or two examples, tied to the gathering so that accepting one is recorded as drafted by the agent, one at a time', async () => {
    const { agent, prompts } = answering(offered);
    const { post, read, linkDesign, deps } = setup(agent);
    await linkDesign();
    const res = await post(`${BASE}/accessibility`, {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { gather: string; examples: Array<{ id: string }>; draftedBy: string };
    expect(body.examples.map((one) => one.id)).toEqual(['e0']);
    expect(prompts[0]).toContain('Claim screens (https://design.example.test/claims)');
    // Offers only: nothing is kept until a person accepts one.
    expect((await read()).specification).toBeNull();
    const upsert = vi.spyOn(deps.trackerWriter as InMemoryTrackerWriter, 'upsertNote');
    expect(upsert).not.toHaveBeenCalled();
    const accepted = await post(BASE, {
      revision: null,
      operation: {
        type: 'add-example',
        title: 'Screen reader',
        given: 'a person using a screen reader',
        when: 'they add a photo',
        then: 'it says the photo was added',
        drafted: { gather: body.gather, offer: 'e0' },
      },
    });
    expect(accepted.status).toBe(200);
    const page = SpecifyPageResponseSchema.parse(await accepted.json());
    expect(page.specification?.examples.at(-1)?.origin).toMatchObject({
      kind: 'drafted',
      acceptedBy: 'Ana Lima',
    });
    // An example that mentions a screen reader clears the advice.
    expect(page.advice).toEqual([]);
  });

  it('with no agent configured the offer is not made and says so', async () => {
    const { post, linkDesign } = setup(null);
    await linkDesign();
    const res = await post(`${BASE}/accessibility`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'gather_not_configured' });
  });
});
