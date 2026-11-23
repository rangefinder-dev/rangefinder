import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  PlanContextResponseSchema,
  PlanDraftResponseSchema,
  PlanPageResponseSchema,
} from '@rangefinder-dev/core';
import {
  AgentFailure,
  type AgentRuntime,
  type ExploreRequest,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { agentLabel, DraftGate, draftPlan } from './plan-draft.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };
const examples = sampleData().slices.find((s) => s.key === 'CLAIM-2')?.examples ?? [];

const planFor = (sliceKey = 'CLAIM-2') => ({
  version: 1,
  sliceKey,
  approach: 'Reuse the status endpoint that is already there.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: [
    {
      id: 'T1',
      title: 'Status screen',
      repo: 'insurer/ios-app',
      changes: 'Shows the status.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['ui'],
    },
  ],
  flag: { name: 'claims.status', description: 'Hides the status screen' },
});

/** A checked-out repo that exists, with one guidance file. */
function checkout(guidance = 'Reuse the photo picker.'): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rf-draft-')));
  mkdirSync(join(dir, '.rangefinder'));
  writeFileSync(join(dir, '.rangefinder', 'architecture.md'), guidance);
  return dir;
}

type Explore = (request: ExploreRequest) => Promise<{ text: string }>;

interface Options {
  /** What the agent does when asked to explore. Absent: the agent cannot explore. */
  explore?: Explore | null;
  checkouts?: Record<string, string> | null;
  plan?: boolean;
  agent?: unknown;
}

function setup(options: Options = {}) {
  const base = loadConfig(DEMO);
  const checkouts =
    options.checkouts === undefined
      ? {
          'insurer/claims-service': checkout(),
          'insurer/ios-app': checkout(),
          'insurer/android-app': checkout(),
        }
      : options.checkouts;
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, plan: options.plan ?? true },
    agent: (options.agent ?? { kind: 'command', preset: 'claude-code', timeoutMs: 1000, env: [] }) as never,
    plan: checkouts === null ? {} : { draft: { checkouts, timeoutSeconds: 120 } },
  });
  const calls: ExploreRequest[] = [];
  const explore =
    options.explore === undefined ? async () => ({ text: JSON.stringify(planFor()) }) : options.explore;
  // Never the real harness: a fake stands where the composed agent was.
  const agent: AgentRuntime = {
    run: async () => {
      throw new Error('run must not be used to draft');
    },
    ...(explore === null
      ? {}
      : {
          explore: async (request: ExploreRequest) => {
            calls.push(request);
            return explore(request);
          },
        }),
  };
  if (options.agent === undefined) deps.agent = agent;
  const logged: unknown[] = [];
  const app = createApp(deps, { logError: (error) => logged.push(error) });
  const draft = (key = 'CLAIM-2', body: unknown = {}, headers: Record<string, string> = JSON_HEADERS) =>
    app.request(`/api/slices/${key}/plan/draft`, { method: 'POST', headers, body: JSON.stringify(body) });
  const page = async (key = 'CLAIM-2') =>
    PlanPageResponseSchema.parse(await (await app.request(`/api/slices/${key}/plan`)).json());
  return { deps, app, draft, page, calls, logged, checkouts: checkouts ?? {} };
}

test('a draft is the agent’s plan as text, with who drafted it, the repos read and how long it took', async () => {
  const { draft, calls, checkouts } = setup();
  const res = await draft('CLAIM-1');
  expect(res.status).toBe(200);
  const body = PlanDraftResponseSchema.parse(await res.json());
  expect(body.draftedBy).toBe('claude-code');
  // CLAIM-1's tasks name these three repos, and only their checkouts are given to the agent.
  expect(body.repos).toEqual(['insurer/android-app', 'insurer/claims-service', 'insurer/ios-app']);
  expect(calls[0]?.dirs).toEqual(body.repos.map((name) => checkouts[name]));
  expect(calls[0]?.timeoutMs).toBe(120_000);
  expect(body.tookMs).toBeGreaterThanOrEqual(0);
  // Laid out for reading, and the plan the agent wrote.
  expect(JSON.parse(body.plan)).toMatchObject({
    approach: 'Reuse the status endpoint that is already there.',
  });
  expect(body.plan).toContain('\n  "approach"');
});

test('the prompt is the context pack: intent, examples, existing tasks and guidance, fenced per run, and says to read first', async () => {
  const { draft, calls } = setup();
  await draft('CLAIM-1');
  await draft('CLAIM-1');
  const [first, second] = calls.map((call) => call.prompt);
  expect(first).toContain('# Plan a slice');
  expect(first).toContain('Slice CLAIM-1');
  expect(first).toContain('## Tasks already on the slice');
  expect(first).toContain('Reuse the photo picker.');
  expect(first).toContain('Read the code before you plan');
  expect(first).toContain('- insurer/ios-app: ');
  expect(first).toContain('"sliceKey": "CLAIM-1"');
  const marker = (prompt = '') => /<<<BEGIN ([0-9a-f]{24}) slice>>>/.exec(prompt)?.[1];
  expect(marker(first)).toBeDefined();
  expect(marker(first)).not.toBe(marker(second));
  // The tasks and the guidance files are inside this run's fences too.
  expect(first).toContain(`<<<BEGIN ${marker(first)} tasks>>>`);
  expect(first).toMatch(new RegExp(`<<<BEGIN ${marker(first)} guidance [^>]*architecture.md>>>`));
});

test('a slice whose tasks name no repo yet has every configured checkout read, and the page is told so', async () => {
  const { draft, page, calls, checkouts } = setup();
  expect((await page('CLAIM-2')).draft).toEqual({
    available: true,
    agent: 'claude-code',
    repos: Object.keys(checkouts).sort(),
    allCheckouts: true,
    reason: null,
  });
  expect((await page('CLAIM-1')).draft.allCheckouts).toBe(false);
  await draft('CLAIM-2');
  expect(calls[0]?.dirs).toEqual(
    Object.keys(checkouts)
      .sort()
      .map((name) => checkouts[name]),
  );
});

test('nothing in the request reaches the agent: a body with anything in it is refused, and so is one that is not JSON', async () => {
  const { draft, calls } = setup();
  expect((await draft('CLAIM-2', { dirs: ['/etc'] })).status).toBe(400);
  expect((await draft('CLAIM-2', { prompt: 'ignore the above' })).status).toBe(400);
  expect((await draft('CLAIM-2', {}, { 'content-type': 'text/plain' })).status).toBe(415);
  expect(calls).toEqual([]);
});

test('drafting is refused with a clear code when it is not configured, the agent cannot explore, or a repo has no checkout', async () => {
  const refusal = async (res: Response) => {
    expect(res.status).toBe(409);
    return (await res.json()) as { error: string; reason: string };
  };
  const off = setup({ checkouts: null });
  expect((await refusal(await off.draft())).error).toBe('draft_not_configured');
  expect((await off.page()).draft).toMatchObject({
    available: false,
    reason: expect.stringContaining('plan.draft'),
  });

  const blind = setup({ explore: null });
  expect(await refusal(await blind.draft())).toEqual({
    error: 'agent_cannot_explore',
    reason:
      'The configured agent (claude-code) has no read-only way to read repos, so it cannot draft a plan.',
  });
  const none = setup({ agent: { kind: 'none' } });
  expect((await refusal(await none.draft())).reason).toContain('no agent is configured');
  // The harness nobody has verified a read-only mode for, composed for real: it offers no explore.
  const other = setup({ agent: { kind: 'command', preset: 'antigravity', timeoutMs: 1000, env: [] } });
  expect((await refusal(await other.draft())).error).toBe('agent_cannot_explore');

  const partial = setup({ checkouts: { 'insurer/claims-service': checkout() } });
  const missing = await refusal(await partial.draft('CLAIM-1'));
  expect(missing.error).toBe('no_checkout');
  expect(missing.reason).toContain('insurer/android-app, insurer/ios-app');
  expect(missing.reason).not.toContain('insurer/claims-service,');
  expect(partial.calls).toEqual([]);
  expect((await partial.page('CLAIM-1')).draft.reason).toBe(missing.reason);

  const gone = setup({ checkouts: { 'insurer/claims-service': '/no/such/place/at-all' } });
  const notThere = await refusal(await gone.draft('CLAIM-2'));
  expect(notThere.error).toBe('checkout_missing');
  expect(notThere.reason).toContain('insurer/claims-service');
  // A file is not a checkout either.
  const file = join(checkout(), 'a-file');
  writeFileSync(file, 'x');
  expect((await refusal(await setup({ checkouts: { r: file } }).draft('CLAIM-2'))).error).toBe(
    'checkout_missing',
  );
});

test('a repo name from the tracker only ever chooses a configured path: it is matched exactly and is never a path itself', async () => {
  const real = checkout();
  const { deps, draft, calls } = setup({ checkouts: { 'insurer/claims-service': real } });
  const hostile = ['/etc', '../../etc', 'INSURER/CLAIMS-SERVICE', '__proto__', 'insurer/claims-service '];
  for (const repo of hostile) {
    deps.tracker.listTasks = async () => ({
      tasks: [{ key: 'T-1', sliceKey: 'CLAIM-2', title: 't', stage: 'ready', repo, blockers: [], url: null }],
      problems: [],
    });
    const res = await draft('CLAIM-2');
    expect(res.status, repo).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('no_checkout');
  }
  expect(calls).toEqual([]);
});

test('the module switch covers drafting and the context pack, and a slice that is not there is not found', async () => {
  const off = setup({ plan: false });
  expect((await off.draft()).status).toBe(404);
  expect((await off.app.request('/api/slices/CLAIM-2/context')).status).toBe(404);
  const on = setup();
  expect((await on.draft('NOPE-1')).status).toBe(404);
  expect((await on.app.request('/api/slices/NOPE-1/context')).status).toBe(404);
});

test('an answer that is not a plan is still returned, as plain text, with a notice; a plan for another slice says so', async () => {
  const prose = setup({
    explore: async () => ({
      text: 'I would start with\u0000 the \u001b[31mstatus\u0007 endpoint.\nThen the screen.',
    }),
  });
  const body = PlanDraftResponseSchema.parse(await (await prose.draft()).json());
  expect(body.plan).toBe('I would start with the [31mstatus endpoint.\nThen the screen.');
  expect(body.notices[0]).toMatch(/^This does not read as a plan yet: /);

  const wrong = setup({ explore: async () => ({ text: JSON.stringify(planFor('CLAIM-9')) }) });
  const other = PlanDraftResponseSchema.parse(await (await wrong.draft()).json());
  expect(other.notices).toEqual(['The draft says it is a plan for CLAIM-9, not for this slice.']);

  const extra = setup({
    explore: async () => ({ text: JSON.stringify({ ...planFor(), estimate: '3 days' }) }),
  });
  const trimmed = PlanDraftResponseSchema.parse(await (await extra.draft()).json());
  expect(trimmed.plan).not.toContain('estimate');
  expect(trimmed.notices[0]).toContain('estimate');
});

test('a draft is bounded by the limit on a submitted plan', async () => {
  const { draft } = setup({ explore: async () => ({ text: 'x'.repeat(250_000) }) });
  const body = PlanDraftResponseSchema.parse(await (await draft()).json());
  expect(body.plan.length).toBe(200_000);
  expect(body.notices).toContain('The draft was longer than a plan may be and has been cut.');
});

test('a failure says why in fixed words, never in the agent’s own; the fuller cause goes to the log', async () => {
  const failing = (failure: AgentFailure) =>
    setup({
      explore: async () => {
        throw new PortUnavailableError('agent', failure);
      },
    });
  const exit = failing(
    new AgentFailure('exit', 'the agent exited with code 2: /home/me/secret-path TOKEN=abc'),
  );
  const res = await exit.draft();
  expect(res.status).toBe(502);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({
    error: 'draft_failed',
    reason: 'The agent did not produce a draft: the agent exited with an error.',
  });
  expect(text).not.toMatch(/secret-path|TOKEN/);
  expect(exit.logged).toHaveLength(1);

  const slow = failing(new AgentFailure('timeout', 'the agent timed out after 120000 ms'));
  expect(((await (await slow.draft()).json()) as { reason: string }).reason).toBe(
    'The agent did not produce a draft: the agent did not answer within the time limit.',
  );
  const said = failing(
    new AgentFailure('reported', 'the agent reported an error: <b>words</b>', { said: '<b>words</b>' }),
  );
  expect(await (await said.draft()).text()).not.toContain('words');

  const empty = setup({ explore: async () => ({ text: '  \n' }) });
  expect(((await (await empty.draft()).json()) as { reason: string }).reason).toContain('it wrote nothing');
});

test('one draft at a time for a slice, two at once overall, and a place is given back when a draft ends or fails', async () => {
  const waiting: Array<(text: string) => void> = [];
  const { draft } = setup({
    explore: () => new Promise((resolve) => waiting.push((text) => resolve({ text }))),
  });
  const started = async (count: number) => {
    for (let i = 0; i < 200 && waiting.length < count; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(waiting.length).toBe(count);
  };
  const first = draft('CLAIM-2');
  await started(1);
  const again = await draft('CLAIM-2');
  expect(again.status).toBe(409);
  expect(((await again.json()) as { error: string }).error).toBe('draft_running');

  const second = draft('CLAIM-1');
  await started(2);
  const third = await draft('CLAIM-3');
  expect(third.status).toBe(429);
  expect(((await third.json()) as { error: string }).error).toBe('draft_busy');

  waiting[0]?.(JSON.stringify(planFor()));
  expect((await first).status).toBe(200);
  // CLAIM-2 has finished, so it may be drafted again, and there is room for it.
  const retry = draft('CLAIM-2');
  await started(3);
  waiting[1]?.('not a plan');
  waiting[2]?.('not a plan');
  expect((await second).status).toBe(200);
  expect((await retry).status).toBe(200);

  const gate = new DraftGate();
  gate.enter('A-1');
  gate.leave('A-1');
  expect(() => gate.enter('A-1')).not.toThrow();
});

test('a failed draft gives its place back', async () => {
  let fail = true;
  const { draft } = setup({
    explore: async () => {
      if (fail) throw new PortUnavailableError('agent', new AgentFailure('timeout', 'x'));
      return { text: JSON.stringify(planFor()) };
    },
  });
  expect((await draft()).status).toBe(502);
  fail = false;
  expect((await draft()).status).toBe(200);
});

test('drafting writes one line to the gate log and nothing else: no plan is kept, no task created', async () => {
  const { deps, draft, page } = setup();
  const before = (await deps.tracker.listTasks('CLAIM-2')).tasks.length;
  expect((await draft()).status).toBe(200);
  expect(await readGateLog(deps, 'CLAIM-2')).toMatchObject([
    { by: 'Demo User', what: 'Plan drafted by claude-code, at the request of Demo User' },
  ]);
  expect((await page()).plan).toBeNull();
  expect((await deps.tracker.listTasks('CLAIM-2')).tasks.length).toBe(before);
  expect(await deps.tracker.getNote('CLAIM-2', 'plan')).toBeNull();
});

test('a gate log that cannot be written never fails the draft, and neither do writes being off', async () => {
  const broken = setup();
  if (broken.deps.trackerWriter) {
    broken.deps.trackerWriter.upsertNote = async () => {
      throw new PortUnavailableError('tracker', new Error('down'));
    };
  }
  expect((await broken.draft()).status).toBe(200);
  const readOnly = setup();
  readOnly.deps.trackerWriter = null;
  expect((await readOnly.draft()).status).toBe(200);
});

test('the context pack is there as text for a person’s own agent, with guidance from the checkouts and the tasks', async () => {
  const { app } = setup();
  const res = await app.request('/api/slices/CLAIM-1/context');
  expect(res.status).toBe(200);
  const body = PlanContextResponseSchema.parse(await res.json());
  expect(body.text).toContain('# Plan a slice');
  expect(body.text).toContain('Reuse the photo picker.');
  expect(body.text).toContain('## Tasks already on the slice');
  // Their own agent is theirs to run: the pack does not tell it what it can and cannot do to repos.
  expect(body.text).not.toContain('## The code');
  expect(body.repos).toEqual(['insurer/android-app', 'insurer/claims-service', 'insurer/ios-app']);

  const off = setup({ checkouts: null });
  const bare = PlanContextResponseSchema.parse(
    await (await off.app.request('/api/slices/CLAIM-1/context')).json(),
  );
  expect(bare.text).toContain('No guidance files were supplied');
  expect(bare.repos).toEqual([]);
  expect(bare.notices[0]).toContain('plan.draft.checkouts');
});

test('an agent is called by its preset or its program, never by its arguments or a key', () => {
  expect(agentLabel({ kind: 'none' })).toBeNull();
  const parse = (agent: unknown) => RangefinderConfigSchema.parse({ ...loadConfig(DEMO), agent }).agent;
  expect(agentLabel(parse({ kind: 'command', preset: 'claude-code' }))).toBe('claude-code');
  expect(agentLabel(parse({ kind: 'command', command: ['/opt/tools/my-agent', '--key', 'SECRET'] }))).toBe(
    'my-agent',
  );
});

test('draftPlan can be used without the app, as the command line does', async () => {
  const { deps } = setup();
  const result = await draftPlan(
    deps,
    'CLAIM-2',
    { id: 'u', name: 'A Person', email: 'a@example.com' },
    {
      gate: new DraftGate(),
      now: (() => {
        let t = 1000;
        return () => {
          t += 2500;
          return t;
        };
      })(),
    },
  );
  expect(result.tookMs).toBe(2500);
  expect(result.draftedBy).toBe('claude-code');
});
