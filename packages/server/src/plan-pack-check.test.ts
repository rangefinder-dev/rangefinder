import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { PlanContextResponseSchema } from '@rangefinder-dev/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
let scratch = '';
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'rf-pack-check-'));
  const repo = join(scratch, 'claims-service');
  await mkdir(join(repo, '.rangefinder'), { recursive: true });
  await mkdir(join(repo, 'src'), { recursive: true });
  await writeFile(join(repo, 'src', 'there.ts'), 'export {};\n');
  await writeFile(
    join(repo, '.rangefinder', 'architecture.md'),
    'Handlers live in src/there.ts and src/gone.ts.\nDeploy with AKIAIOSFODNN7EXAMPLE.\n',
  );
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function setup(options: { checkouts?: boolean; agent?: (prompt: string) => string; systems?: unknown } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    ...(options.systems ? { systems: options.systems as never } : {}),
    modules: { ...base.modules, plan: true },
    ...(options.checkouts
      ? {
          plan: {
            ...base.plan,
            draft: {
              checkouts: {
                'insurer/claims-service': join(scratch, 'claims-service'),
                'insurer/ios-app': join(scratch, 'claims-service'),
                'insurer/android-app': join(scratch, 'claims-service'),
                'insurer/web-app': join(scratch, 'claims-service'),
              },
            },
          },
        }
      : {}),
  });
  const prompts: string[] = [];
  const answer = options.agent;
  deps.agent = answer
    ? {
        run: async ({ prompt }) => {
          prompts.push(prompt);
          return { text: answer(prompt.match(/"marker": "([0-9a-f]{24})"/)?.[1] ?? 'none') };
        },
      }
    : null;
  const app = createApp(deps, { logError: () => undefined });
  const pack = async (key = 'CLAIM-2') =>
    PlanContextResponseSchema.parse(await (await app.request(`/api/slices/${key}/context`)).json());
  return { app, pack, prompts };
}

test('the context pack comes with its check: five lines in order, four by rule and "clear" not checked', async () => {
  const { pack } = setup();
  const { check, text } = await pack();
  expect(check.map((l) => [l.id, l.status])).toEqual([
    ['clear', 'not checked'],
    ['can-act', 'met'],
    ['true', 'met'],
    ['lean', 'met'],
    ['should-have', 'met'],
  ]);
  expect(check[3]?.why).toContain(`${text.length.toLocaleString('en-US')} characters`);
  expect(check[4]?.why).toContain('No list of allowed repos is configured here');
});

test('with checkouts, the guidance is held to the repo: a file it names that is not there, and what looks like a secret, are not met, and the pack is still given', async () => {
  const { pack } = setup({ checkouts: true });
  const { check, text } = await pack('CLAIM-1');
  expect(text.length).toBeGreaterThan(100);
  const byId = Object.fromEntries(check.map((l) => [l.id, l]));
  expect(byId.true?.status).toBe('not met');
  expect(byId.true?.why).toContain('src/gone.ts');
  expect(byId.true?.why).not.toContain('src/there.ts');
  expect(byId['should-have']?.status).toBe('not met');
  expect(byId['should-have']?.why).toContain('an AWS access key in');
  expect(JSON.stringify(check)).not.toContain('AKIAIOSFODNN7EXAMPLE');
});

test('asking a model whether it is clear is one call, and gives the one line back', async () => {
  const { app, prompts } = setup({
    agent: (marker) => JSON.stringify({ marker, clear: true, why: 'The task and the examples agree.' }),
  });
  const res = await app.request('/api/slices/CLAIM-2/context/clear', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    id: 'clear',
    label: 'Clear',
    status: 'met',
    why: 'A model read it and says: The task and the examples agree.',
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('is it clear?');
});

test('with no model there is nobody to ask, and the line stays not checked', async () => {
  const { app } = setup();
  const res = await app.request('/api/slices/CLAIM-2/context/clear', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: 'second_opinion_no_model' });
});

test('while "should have this" is not met the pack is not sent to a model by this check: the clear question is refused, and no call is made', async () => {
  const { app, prompts } = setup({
    checkouts: true,
    agent: (marker) => JSON.stringify({ marker, clear: true, why: 'Fine.' }),
  });
  const res = await app.request('/api/slices/CLAIM-1/context/clear', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({
    error: 'pack_not_sent',
    reason:
      'The pack was not sent to a model: "Should have this" is not met. Deal with what it names first. Giving the pack to an agent yourself is still yours to decide.',
  });
  expect(prompts).toHaveLength(0);
});

// A3: the data identifier convention of each environment, from the environment map.
test('with an environment map that gives a data identifier, the pack carries it; with no map the pack has no such section', async () => {
  const withMap = await setup({
    systems: {
      environmentMap: {
        owner: 'The technical lead',
        environments: [
          { name: 'test', talksTo: 'stand-in', dataIdentifier: 'Prefix references with RF-TEST-' },
          { name: 'production', talksTo: 'real' },
        ],
      },
    },
  }).pack();
  expect(withMap.text).toContain('## Test data');
  expect(withMap.text).toContain('- test (a stand-in): Prefix references with RF-TEST-');
  expect(withMap.text).not.toContain('- production');
  const without = await setup().pack();
  expect(without.text).not.toContain('## Test data');
  // But for the marker, which is made for each pack, the rest is the same text.
  const unmarked = (text: string) => text.replace(/[0-9a-f]{24}/g, 'M');
  expect(unmarked(withMap.text).replace(/## Test data[\s\S]*?\n\n(?=## )/, '')).toBe(unmarked(without.text));
});
