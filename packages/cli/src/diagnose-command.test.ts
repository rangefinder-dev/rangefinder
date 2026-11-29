import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { type Io, run } from './main.js';

// A small script stands in for the agent: no real agent, no model, no network.

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const ANSWER = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const sawErrors = s.includes('queue timeout');
  console.log(JSON.stringify({hypotheses:[{title: sawErrors ? 'Saw the pasted errors' : 'No errors pasted', evidence:['E1'], confirms:'c', disproves:'d', firstCheck:'f'},
    {title:'Made up', evidence:['E42'], confirms:'c', disproves:'d', firstCheck:'f'}]}));
});`;

function world(over: { agent?: boolean; operate?: boolean; readOnly?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rf-diagnose-cli-'));
  roots.push(root);
  mkdirSync(root, { recursive: true });
  const config = {
    modules: { plan: false, review: true, boardSummary: true, operate: over.operate ?? true },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'demo', name: 'Demo User', email: 'demo@example.com' } },
    defaultTeam: null,
    demo: true,
    ...(over.agent === false
      ? {}
      : {
          agent: {
            kind: 'command',
            command: [process.execPath, '-e', ANSWER],
            readOnly: over.readOnly ?? true,
            timeoutMs: 20_000,
            env: [],
          },
        }),
  };
  const path = join(root, 'config.json');
  writeFileSync(path, JSON.stringify(config));
  const errors = join(root, 'errors.txt');
  writeFileSync(errors, 'ERROR queue timeout after 30s\nERROR queue timeout after 30s\n');
  return { path, errors };
}

function io(path: string) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: path } };
  return { value, out: () => out.join('\n'), err: () => err.join('\n') };
}

test('diagnose shows the pack first, with no model, and says plainly what is not read', async () => {
  const w = world({ agent: false });
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1'], t.value)).toBe(0);
  expect(t.out()).toMatch(/First ten minutes of OPS-1/);
  expect(t.out()).toMatch(/E1 \[started\]/);
  expect(t.out()).toMatch(/Logs and measures are not read/);
  expect(t.err()).toMatch(/No agent is configured/);
  expect(t.out()).not.toMatch(/From a model/);
});

test('with an agent the hypotheses follow the pack, marked as from a model, with what was dropped counted', async () => {
  const w = world();
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1', '--file', w.errors], t.value)).toBe(0);
  const text = t.out();
  expect(text.indexOf('First ten minutes of OPS-1')).toBeLessThan(text.indexOf('From a model'));
  expect(text).toMatch(/From a model\. Advice only/);
  expect(text).toContain('Saw the pasted errors');
  expect(text).not.toContain('Made up');
  expect(text).toMatch(/1 hypothesis was dropped because it cites evidence that is not in the pack/);
  expect(text).toMatch(/ERROR queue timeout after 30s/);
});

test('--no-model asks no model even where one is configured', async () => {
  const w = world();
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1', '--no-model'], t.value)).toBe(0);
  expect(t.out()).not.toMatch(/From a model/);
});

test('a red build is diagnosed with --build, and the wrong arguments or an unknown ticket are refused in words', async () => {
  const w = world({ agent: false });
  const build = io(w.path);
  expect(await run(['diagnose', '--build', 'insurer/claims-service'], build.value)).toBe(0);
  expect(build.out()).toMatch(/First ten minutes of insurer\/claims-service/);
  expect(build.out()).toMatch(/first red/i);
  const none = io(w.path);
  expect(await run(['diagnose'], none.value)).toBe(2);
  const both = io(w.path);
  expect(await run(['diagnose', 'OPS-1', '--build', 'insurer/claims-service'], both.value)).toBe(2);
  const nope = io(w.path);
  expect(await run(['diagnose', 'NOPE-1'], nope.value)).toBe(5);
  expect(nope.err()).toMatch(/not found|not an incident/i);
});

test('without the Operate module there is nothing to diagnose, and it says so', async () => {
  const w = world({ operate: false, agent: false });
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1'], t.value)).toBe(5);
  expect(t.err()).toMatch(/Operate/);
});

test('an agent not vouched for as read-only is not asked: the prompt is printed to give to your own agent, and why', async () => {
  const w = world({ readOnly: false });
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1', '--file', w.errors], t.value)).toBe(0);
  expect(t.out()).not.toMatch(/From a model/);
  expect(t.out()).toMatch(/The prompt, to give to your own agent/);
  expect(t.out()).toContain('queue timeout');
  expect(t.err()).toMatch(/not known to be read-only/);
});

test('what is printed from a model or from pasted text has no character that hides or reorders it', async () => {
  const w = world();
  writeFileSync(w.errors, 'ERROR queue timeout \u202Egnirts evil\u200B\nsecond\u2066 line\n');
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1', '--file', w.errors], t.value)).toBe(0);
  const printed = `${t.out()}\n${t.err()}`;
  expect(printed).toContain('queue timeout');
  expect(printed).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/);
});

test('a model that answers with reordering characters has them taken out of what is printed', async () => {
  const w = world();
  const config = JSON.parse(readFileSync(w.path, 'utf8'));
  config.agent.command = [
    process.execPath,
    '-e',
    "console.log(JSON.stringify({hypotheses:[{title:'Retry \\u202Elimit',evidence:['E1'],confirms:'c\\u200B',disproves:'d',firstCheck:'f'}]}))",
  ];
  writeFileSync(w.path, JSON.stringify(config));
  const t = io(w.path);
  expect(await run(['diagnose', 'OPS-1'], t.value)).toBe(0);
  expect(t.out()).toContain('Retry limit');
  expect(t.out()).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/);
});
