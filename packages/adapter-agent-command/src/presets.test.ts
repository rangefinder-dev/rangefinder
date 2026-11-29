import { expect, test } from 'vitest';
import { CommandAgentConfigSchema } from './config.js';
import {
  CLAUDE_CODE_FLAGS_READ_FROM,
  canEdit,
  canExplore,
  editRunsCommands,
  expandPreset,
  PRESET_NAMES,
  resolveCommand,
  resolveEditCommand,
  resolveExploreCommand,
} from './presets.js';

const parse = (extra: Record<string, unknown>) =>
  CommandAgentConfigSchema.safeParse({ kind: 'command', ...extra });
const messages = (extra: Record<string, unknown>) =>
  (parse(extra).error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');

test('claude-code expands to a print-mode call with no tools, the prompt on standard input', () => {
  expect(expandPreset('claude-code')).toEqual([
    'claude',
    '-p',
    '--output-format',
    'json',
    '--tools',
    '',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--permission-mode',
    'plan',
    '--permission-prompts',
    'none',
    '--safe-mode',
  ]);
  // Bare mode would skip the sign-in a person has already done.
  expect(expandPreset('claude-code')).not.toContain('--bare');
  expect(CLAUDE_CODE_FLAGS_READ_FROM).toBe('2.1.330');
  // No placeholder anywhere: that is what sends the prompt on standard input.
  expect(expandPreset('claude-code').join(' ')).not.toMatch(/\{/);
});

test('a model is passed with the preset’s own flag', () => {
  expect(expandPreset('claude-code', 'some-model-name').slice(1, 3)).toEqual(['--model', 'some-model-name']);
});

test('antigravity expands to the shape in the example config', () => {
  expect(expandPreset('antigravity')).toEqual([
    'agy',
    '--add-dir',
    '{workDir}',
    '--sandbox',
    '--disable-slash-commands',
    '--output-format',
    'json',
    '--print-timeout',
    '170s',
    '-p',
    '{prompt}',
  ]);
});

test('expanding gives a fresh list each time, so a caller cannot change the table', () => {
  expandPreset('claude-code').push('--dangerous');
  expect(expandPreset('claude-code')).not.toContain('--dangerous');
});

test('the config takes a preset in place of a command', () => {
  const parsed = CommandAgentConfigSchema.parse({ kind: 'command', preset: 'claude-code', model: 'm-1' });
  expect(resolveCommand(parsed)[0]).toBe('claude');
  expect(resolveCommand(parsed)).toContain('-p');
  expect(resolveCommand(parsed).slice(1, 3)).toEqual(['--model', 'm-1']);
  expect(parsed.timeoutMs).toBe(180_000);
});

test('a written-out command is used as it is', () => {
  const parsed = CommandAgentConfigSchema.parse({ kind: 'command', command: ['my-agent', '{prompt}'] });
  expect(resolveCommand(parsed)).toEqual(['my-agent', '{prompt}']);
});

test('exactly one of preset and command', () => {
  expect(messages({})).toMatch(/exactly one of "preset" or "command"/);
  expect(messages({ preset: 'claude-code', command: ['x'] })).toMatch(/exactly one of "preset" or "command"/);
});

test('an unknown preset is refused, and the known ones are named', () => {
  expect(parse({ preset: 'codex' }).success).toBe(false);
  expect(PRESET_NAMES).toEqual(['claude-code', 'antigravity']);
});

test('a model needs a preset that has a model flag', () => {
  expect(messages({ command: ['x'], model: 'm' })).toMatch(/model: .*only with a preset/);
  // Both presets have one now. It goes straight after the program, ahead of the prompt.
  expect(expandPreset('antigravity', 'some-model').slice(0, 3)).toEqual(['agy', '--model', 'some-model']);
  expect(expandPreset('claude-code', 'some-model').slice(0, 3)).toEqual(['claude', '--model', 'some-model']);
});

test('a model cannot pose as a flag, and is never echoed when refused', () => {
  const problem = messages({ preset: 'claude-code', model: '--dangerously-skip-permissions' });
  expect(problem).toMatch(/^model: /);
  expect(problem).not.toContain('dangerously');
  expect(parse({ preset: 'claude-code', model: 'a b' }).success).toBe(false);
  expect(parse({ preset: 'claude-code', model: 'x'.repeat(201) }).success).toBe(false);
  expect(parse({ preset: 'claude-code', model: 'vendor/model-1.5:latest@2026' }).success).toBe(true);
});

test('claude-code explores with three reading tools and nothing else, every directory added by flag', () => {
  const command = resolveExploreCommand({ preset: 'claude-code' }, ['/repos/a', '/repos/b', '/repos/c']);
  expect(command).toEqual([
    'claude',
    '-p',
    '--output-format',
    'json',
    '--tools',
    'Read Grep Glob',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--permission-mode',
    'plan',
    '--permission-prompts',
    'none',
    '--safe-mode',
    '--add-dir',
    '/repos/a',
    '--add-dir',
    '/repos/b',
    '--add-dir',
    '/repos/c',
  ]);
  // It never starts inside a checkout, so the first is named like the rest; and nothing that writes or runs.
  expect(command?.join(' ')).not.toMatch(/Bash|Edit|Write|Web|\{|skip-permissions/);
  expect(resolveExploreCommand({ preset: 'claude-code', model: 'm-1' }, ['/a'])?.slice(0, 3)).toEqual([
    'claude',
    '--model',
    'm-1',
  ]);
});

test('antigravity and a command with no exploreCommand do not offer to explore', () => {
  expect(canExplore({ preset: 'claude-code' })).toBe(true);
  expect(canExplore({ preset: 'antigravity' })).toBe(false);
  expect(resolveExploreCommand({ preset: 'antigravity' }, ['/a'])).toBeNull();
  expect(canExplore({})).toBe(false);
  expect(resolveExploreCommand({}, ['/a'])).toBeNull();
});

test('a written-out exploreCommand repeats each entry holding {dirs} once per directory', () => {
  const config = { exploreCommand: ['my-agent', '--read-only', '--dir={dirs}', '--then', '{dirs}'] };
  expect(canExplore(config)).toBe(true);
  expect(resolveExploreCommand(config, ['/a', '/b $(x)'])).toEqual([
    'my-agent',
    '--read-only',
    '--dir=/a',
    '--dir=/b $(x)',
    '--then',
    '/a',
    '/b $(x)',
  ]);
});

test('exploreCommand goes only beside command, needs {dirs}, and takes no prompt placeholder', () => {
  const command = ['my-agent', '-p'];
  expect(parse({ command, exploreCommand: ['my-agent', '--ro', '{dirs}'] }).success).toBe(true);
  expect(messages({ preset: 'claude-code', exploreCommand: ['my-agent', '{dirs}'] })).toContain(
    'exploreCommand: is used only beside "command"',
  );
  expect(messages({ command, exploreCommand: ['my-agent', '--ro'] })).toContain('needs {dirs}');
  expect(messages({ command, exploreCommand: ['my-agent', '{dirs}', '{prompt}'] })).toContain(
    'the prompt is always sent on standard input',
  );
  expect(messages({ command, exploreCommand: ['{dirs}', 'x'] })).toContain('cannot be a placeholder');
});

test('an agent can be handed editing work only with a command made for it: the claude-code preset, or an editCommand someone vouches for', () => {
  expect(canEdit({ preset: 'claude-code' })).toBe(true);
  expect(canEdit({ preset: 'antigravity' })).toBe(false);
  expect(canEdit({})).toBe(false);
  expect(canEdit({ editCommand: ['x', '--dir={worktree}'] })).toBe(true);
});

test('the claude-code editing command is the exploring seal with edit tools in place of plan mode, and the worktree passed by flag', () => {
  const command = resolveEditCommand({ preset: 'claude-code', model: 'some-model' }, '/wt/one');
  expect(command).toEqual([
    'claude',
    '--model',
    'some-model',
    '-p',
    '--output-format',
    'json',
    '--tools',
    'Read Grep Glob Edit Write',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--permission-mode',
    'acceptEdits',
    '--permission-prompts',
    'none',
    '--safe-mode',
    '--add-dir',
    '/wt/one',
  ]);
  // No shell, no web, and no way to run anything: the preset edits files and nothing else.
  expect(command?.join(' ')).not.toMatch(/Bash|WebFetch|WebSearch|bypassPermissions|dangerously/i);
  expect(resolveEditCommand({ preset: 'antigravity' }, '/wt/one')).toBeNull();
  expect(editRunsCommands({ preset: 'claude-code' })).toBe(false);
  expect(editRunsCommands({ editCommand: ['x', '{worktree}'] })).toBe(true);
});

test('a written-out editCommand gets the worktree wherever {worktree} stands, and only {worktree}', () => {
  expect(resolveEditCommand({ editCommand: ['agent', '--edit', '--dir={worktree}', '{worktree}'] }, '/wt/a b')).toEqual([
    'agent',
    '--edit',
    '--dir=/wt/a b',
    '/wt/a b',
  ]);
  expect(messages({ command: ['x'], editCommand: ['agent', '{prompt}', '{worktree}'] })).toContain(
    'takes only the {worktree} placeholder',
  );
  expect(messages({ command: ['x'], editCommand: ['agent', '--edit'] })).toContain('needs {worktree}');
  expect(messages({ command: ['x'], editCommand: ['{worktree}', 'x'] })).toContain('cannot be a placeholder');
  expect(messages({ preset: 'claude-code', editCommand: ['agent', '{worktree}'] })).toContain('beside "command"');
});
