import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { afterAll, expect, test } from 'vitest';
import { type CheckParts, checkSetup } from './check.js';

// `rangefinder check` on hand-off: what is set, what is found, and what each preset restricts.
// Nothing here ever runs an agent: a stand-in that throws is given, and must not be called.

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rf-handoff-check-')));
  roots.push(root);
  return root;
};

function config(over: Record<string, unknown> = {}): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'Ada Lovelace', email: 'ada@insurer.example' } },
    ...over,
  });
}

function parts(given: RangefinderConfig): CheckParts & { ran: string[] } {
  const tracker = new InMemoryTracker(sampleData());
  const ran: string[] = [];
  return {
    ran,
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => ({
      run: async () => {
        ran.push('run');
        throw new Error('must not run');
      },
    }),
    notifier: () => null,
  };
}

const agentSection = async (given: RangefinderConfig, env: Record<string, string | undefined> = {}) => {
  const made = parts(given);
  const report = await checkSetup({ ...made, env });
  const found = report.sections.find((one) => one.name === 'agent');
  expect(found).toBeTruthy();
  return { text: (found?.lines ?? []).join('\n'), problems: found?.problems ?? [], ran: made.ran };
};

function world(extra: Record<string, unknown> = {}, handoff: Record<string, unknown> = {}) {
  const root = scratch();
  const repo = join(root, 'claims');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const program = join(bin, 'my-agent');
  writeFileSync(program, '#!/bin/sh\nexit 0\n');
  chmodSync(program, 0o755);
  return {
    root,
    program,
    config: config({
      plan: {
        draft: { checkouts: { 'insurer/claims-service': repo, 'insurer/ios-app': join(root, 'missing') } },
      },
      handoff: {
        enabled: true,
        mode: 'run',
        repos: ['insurer/claims-service', 'insurer/ios-app'],
        worktreeDir: join(root, 'wt'),
        ...handoff,
      },
      ...extra,
    }),
  };
}

test('hand-off off: the agent section says so in one line, and there is nothing to fix', async () => {
  const { text, problems } = await agentSection(config());
  expect(text).toMatch(/Hand to agent is off: handoff\.enabled is not set/);
  expect(problems.filter((p) => /Hand/.test(p.message))).toEqual([]);
});

test('on: the setting, each listed repo found or not, git, and the agent command are said, and the agent is not run', async () => {
  const w = world({
    agent: { kind: 'command', command: ['my-agent'], editCommand: ['my-agent', '{worktree}'] },
  });
  const { text, ran } = await agentSection(w.config, { PATH: join(w.root, 'bin') });
  expect(text).toMatch(/Hand to agent: on, mode run/);
  expect(text).toContain(`worktrees go under ${join(w.root, 'wt')}`);
  expect(text).toMatch(/Hand to agent: insurer\/claims-service is checked out at /);
  expect(text).toMatch(/Hand to agent: the checkout for insurer\/ios-app is not a directory on this machine/);
  expect(text).toMatch(/Hand to agent: git was found/);
  expect(text).toMatch(/Hand to agent: the agent command "my-agent" was found/);
  expect(ran).toEqual([]);
});

test('a program that is not found is a problem in run mode, with the way to put it right, and only a note in paste mode', async () => {
  const run = world({
    agent: { kind: 'command', command: ['no-such-agent'], editCommand: ['no-such-agent', '{worktree}'] },
  });
  const found = await agentSection(run.config, { PATH: join(run.root, 'bin') });
  expect(found.problems.map((p) => p.message).join('\n')).toMatch(
    /Hand to agent: the agent command "no-such-agent" was not found/,
  );
  const paste = world(
    { agent: { kind: 'command', command: ['no-such-agent'], editCommand: ['no-such-agent', '{worktree}'] } },
    { mode: 'paste' },
  );
  const note = await agentSection(paste.config, { PATH: join(paste.root, 'bin') });
  expect(note.problems.map((p) => p.message).join('\n')).not.toMatch(/Hand to agent/);
  expect(note.text).toMatch(/mode paste/);
});

test('each preset says exactly what run mode restricts and what it does not, and the antigravity preset says to use paste', async () => {
  const claude = await agentSection(world({ agent: { kind: 'command', preset: 'claude-code' } }).config);
  expect(claude.text).toMatch(/claude-code preset.*only these tools: Read, Grep, Glob, Edit and Write/s);
  expect(claude.text).toMatch(/no shell/i);
  expect(claude.text).toMatch(/does not keep the file tools inside the worktree/i);
  expect(claude.text).toMatch(/not been run against a real Claude Code/i);
  const anti = await agentSection(world({ agent: { kind: 'command', preset: 'antigravity' } }).config);
  expect(anti.text).toMatch(/antigravity preset cannot be run with edits enabled/);
  expect(anti.text).toMatch(/use paste/);
  expect(anti.problems.map((p) => p.message).join('\n')).toMatch(/Hand to agent: mode is run/);
  const written = await agentSection(
    world({ agent: { kind: 'command', command: ['my-agent'], editCommand: ['my-agent', '{worktree}'] } })
      .config,
  );
  expect(written.text).toMatch(/written out.*vouches/s);
  expect(written.text).toMatch(/could push/i);
});

test('a config that serve would refuse is said here, not first met there', async () => {
  const w = world({ demo: true });
  const { problems } = await agentSection(w.config);
  expect(problems.map((p) => p.message).join('\n')).toMatch(
    /Hand to agent: rangefinder serve will not start with this config/,
  );
});

const operateConfig = (agent: Record<string, unknown>, modules: Record<string, unknown> = {}) =>
  config({ modules: { plan: false, review: false, boardSummary: false, operate: true, ...modules }, agent });

test('first diagnosis: with Operate on, each agent says what it is given and kept from, and nothing is run for it', async () => {
  const claude = await agentSection(operateConfig({ kind: 'command', preset: 'claude-code' }));
  expect(claude.text).toMatch(/First diagnosis: .*claude-code preset.*no tools at all/s);
  expect(claude.text).toMatch(/only the pack/i);
  expect(claude.ran).toEqual([]);
  const anti = await agentSection(operateConfig({ kind: 'command', preset: 'antigravity' }));
  expect(anti.text).toMatch(
    /First diagnosis: .*antigravity preset.*--sandbox.*not known to remove its tools.*not asked/s,
  );
  const written = await agentSection(operateConfig({ kind: 'command', command: ['my-agent'] }));
  expect(written.text).toMatch(/First diagnosis: .*written out.*without readOnly: true.*not asked/s);
  const vouched = await agentSection(
    operateConfig({ kind: 'command', command: ['my-agent'], readOnly: true }),
  );
  expect(vouched.text).toMatch(/First diagnosis: .*readOnly: true.*promises/s);
  const api = await agentSection(
    operateConfig({ kind: 'api', provider: 'anthropic', model: 'm', apiKeyEnv: 'KEY' }),
  );
  expect(api.text).toMatch(/First diagnosis: .*no tools/s);
});

test('first diagnosis: said nowhere without the Operate module or without an agent', async () => {
  const off = await agentSection(
    operateConfig({ kind: 'command', preset: 'claude-code' }, { operate: false }),
  );
  expect(off.text).not.toMatch(/First diagnosis/);
  const none = await agentSection(operateConfig({ kind: 'none' }));
  expect(none.text).not.toMatch(/First diagnosis: the/);
  expect(none.text).toMatch(/First diagnosis: no agent is configured/);
});

test('a worktree directory that is a link into a checkout is a problem check names, with what to do', async () => {
  const w = world({
    agent: { kind: 'command', command: ['my-agent'], editCommand: ['my-agent', '{worktree}'] },
  });
  // Not there when the config was read; a link into the checkout now.
  symlinkSync(join(w.root, 'claims'), join(w.root, 'wt'));
  const { problems } = await agentSection(w.config, { PATH: join(w.root, 'bin') });
  const found = problems.find((p) => /worktreeDir/.test(p.message));
  expect(found?.message).toMatch(/outside every checkout/);
  expect(found?.fix).toMatch(/handoff\.worktreeDir/);
});

test('readOnly set beside a preset is said to be ignored', async () => {
  const w = world({ agent: { kind: 'command', preset: 'claude-code', readOnly: true } });
  const { text } = await agentSection(w.config, { PATH: join(w.root, 'bin') });
  expect(text).toMatch(/readOnly is ignored with a preset/);
  const none = await agentSection(operateConfig({ kind: 'command', preset: 'claude-code' }));
  expect(none.text).not.toMatch(/readOnly is ignored/);
});

// ── hand-off to the cloud ─────────────────────────────────────────────────────────────────

const cloudConfig = () =>
  config({
    demo: false,
    handoff: {
      cloud: {
        enabled: true,
        baseUrl: 'https://cloud-agents.example',
        tokenEnv: 'CLOUD_AGENTS_TOKEN',
        repos: { 'insurer/claims': 'https://github.com/insurer/claims' },
      },
    },
  });

test('check on cloud hand-off names the variable, never the token, and calls nobody', async () => {
  const token = 'rf_unit-test-token-0123456789';
  const ok = await agentSection(cloudConfig(), { CLOUD_AGENTS_TOKEN: token });
  expect(ok.text).toContain('Hand-off to the cloud: on');
  expect(ok.text).toContain('CLOUD_AGENTS_TOKEN holds a token of the right shape');
  expect(ok.text).not.toContain(token);
  expect(ok.problems).toEqual([]);
  expect(ok.ran).toEqual([]);
});

test('check on cloud hand-off says when the variable is unset or does not hold a token', async () => {
  const unset = await agentSection(cloudConfig(), {});
  expect(unset.problems.map((p) => p.message).join(' ')).toMatch(/CLOUD_AGENTS_TOKEN is not set/);
  const wrong = await agentSection(cloudConfig(), { CLOUD_AGENTS_TOKEN: 'not a token with spaces' });
  expect(wrong.problems.map((p) => p.message).join(' ')).toMatch(/does not hold a hand-off token/);
  expect(JSON.stringify(wrong)).not.toContain('not a token with spaces');
});
