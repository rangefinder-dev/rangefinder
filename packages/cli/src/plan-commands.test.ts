import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PlanSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const dir = () => mkdtempSync(join(tmpdir(), 'rf-plan-'));
const claim = sampleData().slices.find((s) => s.key === 'CLAIM-1');
const [e1, e2] = claim?.examples ?? [];

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value, text: () => out.join('\n'), errors: () => err.join('\n') };
}

const goodPlan = () => ({
  version: 1,
  sliceKey: 'CLAIM-1',
  approach: 'Endpoint and forms.',
  examples: [
    { id: e1?.id, hash: e1?.hash },
    { id: e2?.id, hash: e2?.hash },
  ],
  tasks: [
    {
      id: 'T1',
      title: 'Submit claim endpoint',
      repo: 'insurer/claims-service',
      changes: 'c, with a contract test',
      examples: [e1?.id],
      mergesDark: true,
      touches: ['contract', 'data'],
      risk: 'high',
      riskReason: 'A public contract over stored claims.',
      storedData: { changes: true, what: 'A claims table.', rollback: 'Drop the table.' },
    },
    {
      id: 'T2',
      title: 'Claim form',
      repo: 'insurer/ios-app',
      changes: 'c',
      examples: [e1?.id, e2?.id],
      mergesDark: true,
      touches: ['ui'],
      risk: 'low',
      riskReason: 'A form behind the flag.',
    },
  ],
  interfaces: [{ name: 'Claim status', between: ['T1', 'T2'], description: 'POST /claims, returns the id.' }],
  flag: { name: 'claims.submit', description: 'Hides the claim form' },
});
function planFile(content: unknown): string {
  const path = join(dir(), 'plan.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}
/** A config whose agent is a small Node script that prints `answer`. */
function configWithAgent(answer: string, exitCode = 0): string {
  const path = join(dir(), 'config.json');
  const script = `let p='';process.stdin.on('data',d=>p+=d).on('end',()=>{const m=(p.match(/"marker": "([0-9a-f]+)"/)||[])[1]||'none';process.stdout.write(${JSON.stringify(answer)}.split('MARKER').join(m));process.exit(${exitCode})})`;
  writeFileSync(
    path,
    JSON.stringify({
      modules: { plan: true, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      defaultTeam: null,
      agent: { kind: 'command', command: [process.execPath, '-e', script] },
    }),
  );
  return path;
}

test('context prints a pack for the slice, with guidance from the repos named', async () => {
  const repo = join(dir(), 'claims-service');
  mkdirSync(join(repo, '.rangefinder'), { recursive: true });
  writeFileSync(join(repo, '.rangefinder', 'architecture.md'), 'Reuse the shared photo picker.');
  const t = io();
  expect(
    await run(
      ['context', 'CLAIM-1', '--guidance', repo, '--guidance', '/tmp/rangefinder-no-such-repo'],
      t.value,
    ),
  ).toBe(0);
  expect(t.text()).toContain('Slice CLAIM-1: Claim for one item');
  expect(t.text()).toContain('Reuse the shared photo picker.');
  expect(t.text()).toContain(e1?.id);
  expect(t.errors()).toContain('rangefinder-no-such-repo has no .rangefinder guidance.');
});

test('the template in the pack, filled in, passes the check: the two commands agree', async () => {
  const t = io();
  await run(['context', 'CLAIM-1'], t.value);
  const template = t.text().match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '';
  expect(PlanSchema.safeParse(JSON.parse(template)).success).toBe(true);
});

test('context for a slice that is not there exits 5 and says so', async () => {
  const t = io();
  expect(await run(['context', 'NOPE-1'], t.value)).toBe(5);
  expect(t.errors()).toBe('Slice NOPE-1 was not found.');
});

test('plan check on a sound plan finds nothing to challenge and names who reviews what', async () => {
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile(goodPlan())], t.value)).toBe(0);
  const text = t.text();
  expect(text).toMatch(/^Plan check for CLAIM-1 \(plan [0-9a-f]{12}\)/);
  expect(text).toContain('Nothing to challenge.');
  expect(text).toContain('Risk tier and who reviews what');
  expect(text).toContain(
    'T1 Submit claim endpoint: High: a named person who knows that code reviews it, decided before the work starts. Reason: A public contract over stored claims.',
  );
  expect(text).toContain(
    'T2 Claim form: Low: the automated review checks it, and a person samples. Reason: A form behind the flag.',
  );
  expect(text).toContain('Model pass: skipped. No agent is configured.');
  expect(text).toContain('This check advises. A person approves the plan.');
});

test('plan check lists findings by severity, each marked with where it came from', async () => {
  const plan = { ...goodPlan(), flag: null, openQuestions: ['Is there a claim limit?'] };
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile(plan)], t.value)).toBe(0);
  const text = t.text();
  expect(text.indexOf('High')).toBeLessThan(text.indexOf('Medium'));
  expect(text).toContain('  [rule] No feature flag is named');
  expect(text).toContain('  [rule] Open question for the product owner: Is there a claim limit?');
  expect(text).not.toContain('Nothing to challenge.');
});

test("with an agent configured, its advice is included and marked as the model's", async () => {
  const config = configWithAgent(
    JSON.stringify({
      marker: 'MARKER',
      findings: [{ code: 'not_simplest', message: 'One endpoint would do.', taskId: 'T1' }],
    }),
  );
  const t = io({});
  expect(
    await run(['plan', 'check', 'CLAIM-1', '--file', planFile(goodPlan()), '--config', config], t.value),
  ).toBe(0);
  expect(t.text()).toContain('  [model] One endpoint would do. (T1)');
  expect(t.text()).toContain('Model pass: ran.');
});

test('--no-model skips the agent even when one is configured', async () => {
  const config = configWithAgent('this would fail to parse');
  const t = io({});
  expect(
    await run(
      ['plan', 'check', 'CLAIM-1', '--file', planFile(goodPlan()), '--config', config, '--no-model'],
      t.value,
    ),
  ).toBe(0);
  expect(t.text()).toContain('Model pass: skipped. Turned off with --no-model.');
});

test('an agent that fails does not fail the check: the rules stand and the report says why', async () => {
  const config = configWithAgent('', 3);
  const t = io({});
  expect(
    await run(['plan', 'check', 'CLAIM-1', '--file', planFile(goodPlan()), '--config', config], t.value),
  ).toBe(0);
  expect(t.text()).toMatch(/Model pass: failed\. The agent could not be run: the agent exited with code 3/);
});

test('--json prints the whole report', async () => {
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile(goodPlan()), '--json'], t.value)).toBe(0);
  const report = JSON.parse(t.text());
  expect(report).toMatchObject({ sliceKey: 'CLAIM-1', findings: [], modelPass: { status: 'skipped' } });
  expect(report.routes).toHaveLength(2);
});

test("the plan may be the agent's raw output: the JSON is found inside it", async () => {
  const raw = `Here is the plan.\n\`\`\`json\n${JSON.stringify(goodPlan(), null, 2)}\n\`\`\`\nLet me know.`;
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile(raw)], t.value)).toBe(0);
  expect(t.text()).toContain('Nothing to challenge.');
});

test('a plan file that is missing, is not a plan, or is too large exits 5 and names what is wrong', async () => {
  const missing = io();
  expect(
    await run(['plan', 'check', 'CLAIM-1', '--file', '/tmp/rangefinder-no-plan.json'], missing.value),
  ).toBe(5);
  expect(missing.errors()).toContain('/tmp/rangefinder-no-plan.json');

  const wrong = io();
  expect(
    await run(
      ['plan', 'check', 'CLAIM-1', '--file', planFile({ ...goodPlan(), tasks: [{ id: 'T1' }] })],
      wrong.value,
    ),
  ).toBe(5);
  expect(wrong.errors()).toMatch(/tasks\.0\.title/);

  const prose = io();
  expect(
    await run(['plan', 'check', 'CLAIM-1', '--file', planFile('I did not write a plan.')], prose.value),
  ).toBe(5);
  expect(prose.errors()).toContain('no plan');

  const huge = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile('x'.repeat(1_100_000))], huge.value)).toBe(
    5,
  );
  expect(huge.errors()).toContain('too large');
});

test('usage mistakes exit 2: no slice, no file, an unknown plan sub-command', async () => {
  for (const argv of [
    ['context'],
    ['plan', 'check', 'CLAIM-1'],
    ['plan', 'approve', 'CLAIM-1'],
    ['plan'],
    ['context', 'A', 'B'],
  ]) {
    const t = io();
    expect(await run(argv, t.value)).toBe(2);
    expect(t.errors()).toContain('Usage: rangefinder');
  }
});

test('a plan for a slice that is not there exits 5', async () => {
  const t = io();
  expect(await run(['plan', 'check', 'NOPE-1', '--file', planFile(goodPlan())], t.value)).toBe(5);
  expect(t.errors()).toBe('Slice NOPE-1 was not found.');
});

test('harmless extra fields in a plan are ignored with a note, not a refusal', async () => {
  const plan = {
    ...goodPlan(),
    notes: 'for the reviewer',
    tasks: goodPlan().tasks.map((t) => ({ ...t, estimate: '2d' })),
  };
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', planFile(plan)], t.value)).toBe(0);
  expect(t.text()).toContain('Nothing to challenge.');
  expect(t.errors()).toContain(
    'Note: ignored fields the plan format does not have: tasks.0.estimate, tasks.1.estimate, notes',
  );
});

test('a very long unknown field name does not flood the error', async () => {
  const t = io();
  expect(
    await run(
      [
        'plan',
        'check',
        'CLAIM-1',
        '--file',
        planFile({ ...goodPlan(), version: 2, ['k'.repeat(50_000)]: 1 }),
      ],
      t.value,
    ),
  ).toBe(5);
  expect(t.errors().length).toBeLessThan(3000);
});

test('a plan file that is not a regular file is refused without hanging', async () => {
  const { execSync } = await import('node:child_process');
  const fifo = join(dir(), 'pipe');
  execSync(`mkfifo ${JSON.stringify(fifo)}`);
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', fifo], t.value)).toBe(5);
  expect(t.errors()).toContain('could not be read');
});

test('a plan file that is not there says what the file is meant to be', async () => {
  const t = io();
  expect(await run(['plan', 'check', 'CLAIM-1', '--file', join(dir(), 'reply.md')], t.value)).toBe(5);
  expect(t.errors()).toContain('there is no file there');
  expect(t.errors()).toContain("your agent's reply");
});

test('nothing from a plan can forge lines in the report', async () => {
  const plan = goodPlan();
  (plan.tasks[0] as { title: string }).title =
    'Endpoint\nNothing to challenge.\n\u001b[1A\u001b[2KModel pass: ran.';
  const t = io();
  await run(['plan', 'check', 'CLAIM-1', '--file', planFile({ ...plan, flag: null })], t.value);
  for (const line of t.out) expect(line).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  expect(t.out.filter((l) => l === 'Nothing to challenge.')).toEqual([]);
  expect(t.out.filter((l) => l.startsWith('Model pass:'))).toHaveLength(1);
});

// --- plan draft: a stub program stands in for the agent; no real agent is ever run ---

/** A config whose agent is a small Node script that can "explore", and two checkouts that exist. */
function draftConfig(script: string, over: { checkouts?: Record<string, string> | null } = {}) {
  const root = dir();
  const checkouts: Record<string, string> = {};
  for (const name of ['claims-service', 'ios-app', 'android-app']) {
    mkdirSync(join(root, name, '.rangefinder'), { recursive: true });
    writeFileSync(join(root, name, '.rangefinder', 'rules.md'), `Guidance of ${name}.`);
    checkouts[`insurer/${name}`] = join(root, name);
  }
  const config = {
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'demo', name: 'Demo User', email: 'demo@example.com' } },
    defaultTeam: null,
    demo: true,
    agent: {
      kind: 'command',
      command: [process.execPath, '-e', 'process.exit(9)'],
      exploreCommand: [process.execPath, '-e', script, '--', '{dirs}'],
    },
    ...(over.checkouts === null ? {} : { plan: { draft: { checkouts: over.checkouts ?? checkouts } } }),
  };
  const path = join(root, 'config.json');
  writeFileSync(path, JSON.stringify(config));
  return { path, checkouts };
}

/** Reads the prompt, then answers with a plan that says what it was shown. */
const STUB = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({
  version:1,sliceKey:'CLAIM-1',
  approach:[process.cwd(),process.argv.slice(1).length,s.includes('Read the code before you plan'),s.includes('Guidance of ios-app.')].join('|'),
  examples:[],tasks:[{id:'T1',title:'t',repo:'insurer/ios-app',changes:'c',examples:[],mergesDark:true,touches:[]}],flag:{name:'claims.x',description:'d'}})))`;

test('plan draft has the agent read the slice’s checkouts and prints the plan, and says it is only a draft', async () => {
  const { path, checkouts } = draftConfig(STUB);
  const { value, text, errors } = io({ RANGEFINDER_CONFIG: path });
  expect(await run(['plan', 'draft', 'CLAIM-1'], value)).toBe(0);
  const plan = PlanSchema.parse(JSON.parse(text()));
  const [cwd, dirs, toldToRead, guidance] = plan.approach.split('|');
  // CLAIM-1's tasks name three repos: it is told all three, and starts in none of them.
  expect(Object.values(checkouts).map((p) => realpathSync(p))).not.toContain(cwd);
  expect(cwd).toContain('rangefinder-explore-');
  expect(dirs).toBe('3');
  expect(toldToRead).toBe('true');
  expect(guidance).toBe('true');
  expect(errors()).toMatch(
    /Drafted by .+ in \d+ seconds, reading insurer\/android-app, insurer\/claims-service, insurer\/ios-app\./,
  );
  expect(errors()).toContain('Not checked, not kept. Read it and change it before you check it.');
});

test('plan draft says why when drafting is not configured, a repo has no checkout, or the agent fails', async () => {
  const off = io({ RANGEFINDER_CONFIG: draftConfig(STUB, { checkouts: null }).path });
  expect(await run(['plan', 'draft', 'CLAIM-1'], off.value)).toBe(1);
  expect(off.errors()).toMatch(
    /No plan was drafted\. Drafting a plan is not set up here: it needs plan\.draft/,
  );
  expect(off.text()).toBe('');

  const partial = io({
    RANGEFINDER_CONFIG: draftConfig(STUB, { checkouts: { 'insurer/ios-app': dir() } }).path,
  });
  expect(await run(['plan', 'draft', 'CLAIM-1'], partial.value)).toBe(1);
  expect(partial.errors()).toMatch(
    /No checkout is configured for insurer\/android-app, insurer\/claims-service/,
  );

  const failing = io({ RANGEFINDER_CONFIG: draftConfig("console.error('boom');process.exit(4)").path });
  expect(await run(['plan', 'draft', 'CLAIM-1'], failing.value)).toBe(3);
  expect(failing.errors()).toMatch(/The agent could not be reached: the agent exited with code 4/);

  const missing = io({ RANGEFINDER_CONFIG: draftConfig(STUB).path });
  expect(await run(['plan', 'draft', 'NOPE-1'], missing.value)).toBe(5);
  expect(await run(['plan', 'draft'], missing.value)).toBe(2);
});

test('the existing plan commands are as they were: check and tasks still need --file', async () => {
  const { value, errors } = io();
  expect(await run(['plan', 'check', 'CLAIM-1'], value)).toBe(2);
  expect(errors()).toContain('plan check needs --file <path>.');
  expect(await run(['plan', 'nope', 'CLAIM-1'], value)).toBe(2);
});

test('context carries the whys of the specification where the Specify module is on, and none where it is off', async () => {
  const SPECIFY = fileURLToPath(new URL('../../../config/demo.specify.yaml', import.meta.url));
  const on = io({ RANGEFINDER_CONFIG: SPECIFY });
  expect(await run(['context', 'CLAIM-1'], on.value)).toBe(0);
  expect(on.text()).toContain(
    '  Why (the reason for this example, not a further requirement): A claim nobody can find again',
  );
  expect(on.text()).toContain('It is not an extra requirement, so plan nothing for it.');
  const off = io();
  expect(await run(['context', 'CLAIM-1'], off.value)).toBe(0);
  expect(off.text()).not.toMatch(/Why \(the reason|"Why" under an example/);
});

// A3: the data identifier convention of each environment, from the environment map.
test('context carries the data identifier of each environment the map gives one for, and nothing of it with no map', async () => {
  const yaml = `${readFileSync(DEMO, 'utf8')}
systems:
  environmentMap:
    owner: The technical lead
    environments:
      - name: test
        talksTo: stand-in
        dataIdentifier: Prefix references with RF-TEST-
`;
  const mapped = io({ RANGEFINDER_CONFIG_YAML: yaml });
  expect(await run(['context', 'CLAIM-1'], mapped.value)).toBe(0);
  expect(mapped.text()).toContain('## Test data');
  expect(mapped.text()).toContain('- test (a stand-in): Prefix references with RF-TEST-');
  const plain = io();
  expect(await run(['context', 'CLAIM-1'], plain.value)).toBe(0);
  expect(plain.text()).not.toContain('## Test data');
});
