import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl, InMemoryTracker } from '@rangefinder-dev/adapter-memory';
import { ConfigError, compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';
import { InputError } from './plan-commands.js';
import { reviewCommand } from './review-command.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const PR = 'insurer/claims-service#42';
const base = { useModel: true, publish: false, json: false };

function demo(agentText?: string) {
  const deps: Deps = compose(loadConfig(DEMO));
  const prompts: string[] = [];
  if (agentText !== undefined) {
    const agent: AgentRuntime = {
      run: async ({ prompt }) => {
        prompts.push(prompt);
        return {
          text: agentText.split('__MARKER__').join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
        };
      },
    };
    deps.agent = agent;
  }
  return { deps, prompts, sourceControl: deps.sourceControl as InMemorySourceControl };
}

const finding = JSON.stringify({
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
const ownComments = async (sc: InMemorySourceControl) =>
  ((await sc.listIssueComments('insurer/claims-service', 42)) ?? []).filter((c) => c.own);

test('prints the review of a pull request and writes nothing', async () => {
  const { deps, sourceControl } = demo();
  const lines = await reviewCommand(deps, PR, base);
  expect(lines.out.join('\n')).toContain('## Rangefinder review');
  expect(await ownComments(sourceControl)).toEqual([]);
  expect(sourceControl.publishedReviews()).toEqual([]);
});

test('finds the slice from a task the pull request mentions', async () => {
  const { deps } = demo();
  const result = JSON.parse((await reviewCommand(deps, PR, { ...base, json: true })).out.join('\n'));
  expect(result.sliceKey).toBe('CLAIM-1');
});

test('--slice names the slice outright, and an unknown one is refused', async () => {
  const { deps } = demo();
  const result = JSON.parse(
    (await reviewCommand(deps, PR, { ...base, json: true, slice: 'CLAIM-2' })).out.join('\n'),
  );
  expect(result.sliceKey).toBe('CLAIM-2');
  await expect(reviewCommand(deps, PR, { ...base, slice: 'NOPE-9' })).rejects.toThrow(InputError);
});

test('a pull request that mentions no slice is still reviewed, with a note', async () => {
  const { deps } = demo();
  const lines = await reviewCommand(deps, 'insurer/claims-service#43', { ...base, json: true });
  expect(JSON.parse(lines.out.join('\n')).sliceKey).toBeNull();
  expect(lines.err.join('\n')).toContain('--slice');
});

test('the tracker being down does not stop the review', async () => {
  const { deps } = demo();
  (deps.tracker as InMemoryTracker).failNextCall();
  const lines = await reviewCommand(deps, PR, { ...base, json: true });
  expect(JSON.parse(lines.out.join('\n')).diff.files).toBeGreaterThan(0);
  expect(lines.err.join('\n')).toContain('tracker');
});

test('guidance comes from the base branch, so a pull request cannot rewrite the rules it is judged by', async () => {
  const { deps, prompts } = demo('{"marker":"__MARKER__","findings":[]}');
  await reviewCommand(deps, PR, base);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('Every endpoint goes through the route table');
});

test('--no-model runs the rules only', async () => {
  const { deps, prompts } = demo(finding);
  const result = JSON.parse(
    (await reviewCommand(deps, PR, { ...base, useModel: false, json: true })).out.join('\n'),
  );
  expect(prompts).toEqual([]);
  expect(result.modelPass.status).toBe('skipped');
});

test('--publish leaves one summary comment and the inline findings, and only ever comments', async () => {
  const { deps, sourceControl } = demo(finding);
  const first = await reviewCommand(deps, PR, { ...base, publish: true });
  expect(first.err.join('\n')).toMatch(/1 inline comment/);
  const own = await ownComments(sourceControl);
  expect(own).toHaveLength(1);
  expect(own[0]?.body).toContain('Rangefinder review');
  expect(own[0]?.body).toContain('Demo User');
  const reviews = sourceControl.publishedReviews();
  expect(reviews).toHaveLength(1);
  expect(reviews[0]?.event).toBe('COMMENT');
  expect(reviews[0]?.comments[0]).toMatchObject({ path: 'src/claims/submit.ts', line: 3 });

  // A second run replaces the summary and does not repeat the inline comment.
  await reviewCommand(deps, PR, { ...base, publish: true });
  expect(await ownComments(sourceControl)).toHaveLength(1);
  expect(sourceControl.publishedReviews().flatMap((r) => r.comments)).toHaveLength(1);
});

test('a pull request that is not there, or a target that is not one, is an input error', async () => {
  const { deps } = demo();
  await expect(reviewCommand(deps, 'insurer/claims-service#999', base)).rejects.toThrow(InputError);
  await expect(reviewCommand(deps, 'not-a-target', base)).rejects.toThrow(InputError);
  await expect(reviewCommand(deps, 'insurer/claims-service#0', base)).rejects.toThrow(InputError);
});

test('without source control configured the command says which setting is missing', async () => {
  const deps = compose({ ...loadConfig(DEMO), sourceControl: { kind: 'none' } });
  await expect(reviewCommand(deps, PR, base)).rejects.toThrow(ConfigError);
  await expect(reviewCommand(deps, PR, base)).rejects.toThrow(/sourceControl/);
});

test('the command line: review needs a target, and runs against the demo', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: DEMO } };
  expect(await run(['review'], io)).toBe(2);
  expect(await run(['review', PR, '--no-model'], io)).toBe(0);
  expect(out.join('\n')).toContain('## Rangefinder review');
  expect(await run(['review', 'insurer/claims-service#999'], io)).toBe(5);
});

test('with no tracker at all, a review runs on the change alone and does not ask for a slice', async () => {
  const deps = compose({ ...loadConfig(DEMO), tracker: { kind: 'none' }, demo: false });
  const lines = await reviewCommand(deps, PR, { ...base, json: true });
  expect(JSON.parse(lines.out.join('\n')).sliceKey).toBeNull();
  expect(lines.err.join('\n')).not.toContain('--slice');
  await expect(reviewCommand(deps, PR, { ...base, slice: 'CLAIM-1' })).rejects.toThrow(/no tracker/i);
});

test('a pull request that cannot be commented on is an input error, not a crash', async () => {
  const { deps } = demo();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = new Proxy(real, {
    get(target, property) {
      if (property === 'upsertSummaryComment') return async () => null;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  await expect(reviewCommand(deps, PR, { ...base, useModel: false, publish: true })).rejects.toThrow(
    InputError,
  );
});
