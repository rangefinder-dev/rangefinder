import { fileURLToPath } from 'node:url';
import { compose, type Deps, fixedLive, loadConfig } from '@rangefinder-dev/compose';
import { type SpecifyPageResponse, SpecifyPageResponseSchema, type User } from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/slices/CLAIM-2/specify';
const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(questionWaitDays?: number | null) {
  const base = loadConfig(DEMO);
  let now = new Date('2026-12-01T09:00:00.000Z');
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, specify: true },
    ...(questionWaitDays === undefined ? {} : { specify: { ...base.specify, questionWaitDays } }),
  } as never);
  deps.clock = { now: () => now };
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { live: fixedLive(deps) });
  const read = async (): Promise<SpecifyPageResponse> =>
    SpecifyPageResponseSchema.parse(await (await app.request(BASE)).json());
  const act = async (operation: Record<string, unknown>) => {
    const { revision } = await read();
    return app.request(BASE, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ revision, operation }),
    });
  };
  return { read, act, later: (days: number) => (now = new Date(now.getTime() + days * 86_400_000)) };
}
const question = {
  type: 'add-question',
  question: 'What is the largest claim?',
  whoKnows: 'Head of claims',
  changesBuild: true,
};

describe('how long an open question has waited', () => {
  it('shows days since raised on each open question, with no limit pointed out when none is set', async () => {
    const { read, act, later } = setup();
    expect((await act(question)).status).toBe(200);
    later(9);
    const page = await read();
    expect(page.questionWaitDays).toBeNull();
    expect(page.questionAges).toEqual([{ id: 'Q1', days: 9, overLimit: false }]);
    expect(page.readAt).toBe('2026-12-10T09:00:00.000Z');
  });

  it('with specify.questionWaitDays set, the ones past it are pointed out, and an answered one is no longer listed', async () => {
    const { read, act, later } = setup(7);
    await act(question);
    await act({ ...question, question: 'Who signs off?' });
    later(8);
    const page = await read();
    expect(page.questionWaitDays).toBe(7);
    expect(page.questionAges).toEqual([
      { id: 'Q1', days: 8, overLimit: true },
      { id: 'Q2', days: 8, overLimit: true },
    ]);
    await act({ type: 'answer-question', id: 'Q1', what: 'Five hundred', why: 'The pilot cap.' });
    expect((await read()).questionAges.map((one) => one.id)).toEqual(['Q2']);
  });

  it('a slice with no specification has no ages', async () => {
    const { read } = setup(7);
    expect((await read()).questionAges).toEqual([]);
  });
});
