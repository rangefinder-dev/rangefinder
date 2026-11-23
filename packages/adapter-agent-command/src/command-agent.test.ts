import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { CommandAgent } from './command-agent.js';
import { CommandAgentConfigSchema } from './config.js';

const node = process.execPath;
/** A stand-in agent: a tiny Node script. */
const agent = (script: string, extra: Record<string, unknown> = {}, args: string[] = []) =>
  new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: [node, '-e', script, '--', ...args],
      ...extra,
    }),
  );

/** Waits until no process matches, or two seconds pass. Returns how many are left. */
async function leftRunning(pattern: string): Promise<string> {
  const { execSync } = await import('node:child_process');
  let count = '';
  for (let i = 0; i < 20; i += 1) {
    count = execSync(`ps -eo args | grep -c "${pattern}" || true`).toString().trim();
    if (count === '0') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return count;
}

const cause = async (p: Promise<unknown>) => String(((await p.catch((e: unknown) => e)) as Error).cause);

test('with no placeholder, the prompt is sent on standard input and the output returned', async () => {
  const echo = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('got:'+s))";
  expect((await agent(echo).run({ prompt: 'hello there' })).text).toBe('got:hello there\n');
});

test('{prompt} puts the prompt in an argument, exactly, with no shell in between', async () => {
  const show = 'console.log(process.argv.slice(1).join("|"))';
  const tricky = 'a "quoted" $(touch /tmp/rf-pwned) `x`; rm -rf ~ \n second line';
  const result = await agent(show, {}, ['-p', '{prompt}']).run({ prompt: tricky });
  expect(result.text).toBe(`-p|${tricky}\n`);
  expect(existsSync('/tmp/rf-pwned')).toBe(false);
});

test('{promptFile} and {workDir} name a private file and an otherwise empty directory, removed afterwards', async () => {
  const inspect = `
    const fs=require('fs'),path=require('path');
    const [file,dir]=process.argv.slice(1);
    console.log(JSON.stringify({text:fs.readFileSync(file,'utf8'),mode:(fs.statSync(file).mode&0o777).toString(8),
      inside:path.dirname(file)===dir,cwd:process.cwd()===fs.realpathSync(dir),entries:fs.readdirSync(dir),dir}))`;
  const result = JSON.parse(
    (await agent(inspect, {}, ['{promptFile}', '{workDir}']).run({ prompt: 'from a file' })).text,
  );
  expect(result).toMatchObject({
    text: 'from a file',
    mode: '600',
    inside: true,
    cwd: true,
    entries: ['prompt.md'],
  });
  expect(existsSync(result.dir)).toBe(false);
});

test('the working directory is removed even when the agent fails', async () => {
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('rangefinder-agent-')).length;
  await agent('process.exit(3)')
    .run({ prompt: 'x' })
    .catch(() => {});
  expect(readdirSync(tmpdir()).filter((n) => n.startsWith('rangefinder-agent-')).length).toBe(before);
});

test('only the environment variables the config names reach the agent, plus PATH and HOME', async () => {
  process.env.RF_TEST_ALLOWED = 'yes';
  process.env.RF_TEST_SECRET = 'no';
  const env = 'console.log(JSON.stringify(Object.keys(process.env).sort()))';
  const keys = JSON.parse(
    (await agent(env, { env: ['RF_TEST_ALLOWED', 'RF_TEST_UNSET'] }).run({ prompt: '' })).text,
  );
  expect(keys).toContain('RF_TEST_ALLOWED');
  expect(keys).toContain('PATH');
  expect(keys).not.toContain('RF_TEST_SECRET');
  expect(keys).not.toContain('RF_TEST_UNSET');
});

test('a non-zero exit is an outage; the reason is short and kept for the log', async () => {
  const fail = "console.error('boom '+'x'.repeat(5000));process.exit(7)";
  const error = await agent(fail)
    .run({ prompt: 'x' })
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PortUnavailableError);
  expect((error as Error).message).toBe('agent is unavailable');
  const why = String((error as Error).cause);
  expect(why).toContain('exited with code 7');
  expect(why).toContain('boom');
  expect(why.length).toBeLessThan(600);
});

test('a command that does not exist is an outage that names it', async () => {
  const missing = new CommandAgent(
    CommandAgentConfigSchema.parse({ kind: 'command', command: ['rangefinder-no-such-agent'] }),
  );
  expect(await cause(missing.run({ prompt: 'x' }))).toContain('rangefinder-no-such-agent');
});

test('an agent that hangs is killed after the timeout', async () => {
  const started = Date.now();
  const why = await cause(agent('setInterval(()=>{},1000)', { timeoutMs: 150 }).run({ prompt: 'x' }));
  expect(why).toContain('timed out');
  expect(Date.now() - started).toBeLessThan(3000);
});

test('an agent that ignores standard input still completes', async () => {
  expect((await agent("console.log('done')").run({ prompt: 'x'.repeat(200_000) })).text).toBe('done\n');
});

test('output beyond the limit is an outage, not a memory problem', async () => {
  const flood = "process.stdout.write('y'.repeat(300000))";
  expect(await cause(agent(flood, { maxOutputBytes: 100_000 }).run({ prompt: 'x' }))).toContain(
    'more output than',
  );
});

test('config: the program itself cannot be a placeholder, and unknown settings are refused', () => {
  expect(() => CommandAgentConfigSchema.parse({ kind: 'command', command: ['{prompt}'] })).toThrow();
  expect(() => CommandAgentConfigSchema.parse({ kind: 'command', command: [] })).toThrow();
  expect(() => CommandAgentConfigSchema.parse({ kind: 'command', command: ['agy'], shell: true })).toThrow();
  expect(() =>
    CommandAgentConfigSchema.parse({ kind: 'command', command: ['agy'], env: ['NOT A NAME'] }),
  ).toThrow();
  const c = CommandAgentConfigSchema.parse({ kind: 'command', command: ['agy', '-p', '{prompt}'] });
  expect(c).toMatchObject({ timeoutMs: 180_000, env: [], maxOutputBytes: 2_000_000 });
});

test('a prompt too long to be one argument is refused with advice, not passed to the system to fail', async () => {
  const show = 'console.log("ran")';
  const why = await cause(agent(show, {}, ['-p', '{prompt}']).run({ prompt: 'x'.repeat(120_000) }));
  expect(why).toContain('{promptFile}');
  expect((await agent(show, {}, ['{promptFile}']).run({ prompt: 'x'.repeat(120_000) })).text).toBe('ran\n');
});

test("the timeout stops the agent's own children too, and returns promptly", async () => {
  const marker = `rf-grandchild-${Date.now()}`;
  const shell = new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: ['sh', '-c', `sleep 30 & wait # ${marker}`],
      timeoutMs: 300,
    }),
  );
  const started = Date.now();
  expect(await cause(shell.run({ prompt: 'x' }))).toContain('timed out');
  expect(Date.now() - started).toBeLessThan(3000);
  expect(await leftRunning(`[s]leep 30.*${marker}|${marker}.*[s]leep 30|[s]leep 30$`)).toBe('0');
});

test('an agent that floods output is stopped, not left running', async () => {
  const flood = new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: ['sh', '-c', 'yes'],
      maxOutputBytes: 50_000,
      timeoutMs: 5000,
    }),
  );
  expect(await cause(flood.run({ prompt: 'x' }))).toContain('more output than');
  expect(await leftRunning('^[y]es$')).toBe('0');
});

test('a prompt with a NUL byte cannot crash the start: it is an ordinary failure or is cleaned', async () => {
  const show = 'console.log(process.argv.slice(1).join("|").length)';
  const result = await agent(show, {}, ['-p', '{prompt}'])
    .run({ prompt: 'a\u0000b' })
    .catch((e: unknown) => e);
  if (result instanceof Error) expect(result).toBeInstanceOf(PortUnavailableError);
  else expect(result.text).toBe('5\n');
});

test('an agent that leaves an unreadable folder behind still gets its answer through', async () => {
  const messy =
    "require('fs').mkdirSync('a/b',{recursive:true});require('fs').chmodSync('a',0);console.log('answer')";
  expect((await agent(messy).run({ prompt: 'x' })).text).toBe('answer\n');
});

test('the output limit cannot be set beyond what an answer is read from', () => {
  expect(() =>
    CommandAgentConfigSchema.parse({ kind: 'command', command: ['agy'], maxOutputBytes: 3_000_000 }),
  ).toThrow();
});

/** What Claude Code printed here when not signed in. */
const NOT_SIGNED_IN =
  '{"type":"result","subtype":"success","is_error":true,"result":"Authentication error · This may be a temporary network issue, please try again","terminal_reason":"api_error"}';
const print = (text: string, code = 0) =>
  agent(`process.stdout.write(${JSON.stringify(text)});process.exitCode=${code}`);

test('a harness that reports its own failure is a failure, even when it exits with 0', async () => {
  const run = print(NOT_SIGNED_IN).run({ prompt: 'x' });
  await expect(run).rejects.toBeInstanceOf(PortUnavailableError);
  expect(await cause(print(NOT_SIGNED_IN).run({ prompt: 'x' }))).toBe(
    'Error: the agent reported an error: Authentication error · This may be a temporary network issue, please try again',
  );
});

test('the harness’s own words are preferred to a bare exit code', async () => {
  expect(await cause(print(NOT_SIGNED_IN, 1).run({ prompt: 'x' }))).toMatch(
    /the agent reported an error: Authentication error/,
  );
});

test('a subtype starting "error" is a failure too, with or without words', async () => {
  const envelope = JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: false });
  expect(await cause(print(envelope).run({ prompt: 'x' }))).toBe(
    'Error: the agent reported an error: error_max_turns',
  );
});

test('what the harness said is cut to one bounded line', async () => {
  const envelope = JSON.stringify({
    is_error: true,
    result: `line one\n\u001b[31mline two\u0007 ${'x'.repeat(500)}`,
  });
  const why = await cause(print(envelope).run({ prompt: 'x' }));
  expect(why).toMatch(/^Error: the agent reported an error: line one \[31mline two x+$/);
  expect(why.length).toBe('Error: the agent reported an error: '.length + 200);
});

test('an envelope that reports no error is handed on untouched', async () => {
  const fine = '{"type":"result","subtype":"success","is_error":false,"result":"the answer"}';
  expect((await print(fine).run({ prompt: 'x' })).text).toBe(fine);
  // An answer that merely mentions the words is not an envelope.
  const prose = 'Here: {"is_error": true} is what a failure looks like.';
  expect((await print(prose).run({ prompt: 'x' })).text).toBe(prose);
});
