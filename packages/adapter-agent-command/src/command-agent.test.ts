import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AgentFailure, agentFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { CommandAgent, reportedError } from './command-agent.js';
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
    'AgentFailure: the agent reported an error: Authentication error · This may be a temporary network issue, please try again',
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
    'AgentFailure: the agent reported an error: error_max_turns',
  );
});

test('what the harness said is cut to one bounded line', async () => {
  const envelope = JSON.stringify({
    type: 'result',
    is_error: true,
    result: `line one\n\u001b[31mline two\u0007 ${'x'.repeat(500)}`,
  });
  const why = await cause(print(envelope).run({ prompt: 'x' }));
  expect(why).toMatch(/^AgentFailure: the agent reported an error: line one \[31mline two x+$/);
  expect(why.length).toBe('AgentFailure: the agent reported an error: '.length + 200);
});

test('an envelope that reports no error is handed on untouched', async () => {
  const fine = '{"type":"result","subtype":"success","is_error":false,"result":"the answer"}';
  expect((await print(fine).run({ prompt: 'x' })).text).toBe(fine);
  // An answer that merely mentions the words is not an envelope.
  const prose = 'Here: {"is_error": true} is what a failure looks like.';
  expect((await print(prose).run({ prompt: 'x' })).text).toBe(prose);
  // Nor is an object that is not the harness's own envelope: a model may be asked for JSON like this.
  const asked = '{"is_error":true,"result":"the plan has an error in it"}';
  expect((await print(asked).run({ prompt: 'x' })).text).toBe(asked);
  const other = '{"type":"message","subtype":"error_found","result":"x"}';
  expect((await print(other).run({ prompt: 'x' })).text).toBe(other);
});

const failed = (said: string) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: said });

test('the envelope is found on the last line that opens an object, and at the end of an array', () => {
  expect(reportedError(`starting up\n${failed('no')}\n`)).toBe('no');
  expect(reportedError(`{"type":"system"}\n${failed('no')}\nGoodbye.\n`)).toBe('no');
  expect(reportedError(`[{"type":"system"},${failed('no')}]`)).toBe('no');
  expect(reportedError('[]')).toBeNull();
  expect(reportedError('[1, 2]')).toBeNull();
  expect(reportedError(`[${failed('no')},{"type":"result","is_error":false,"result":"fine"}]`)).toBeNull();
  expect(reportedError(`${'['.repeat(50_000)}`)).toBeNull();
});

test('format characters that could reorder or hide the harness’s words are taken out', () => {
  expect(reportedError(failed('safe\u202Egnp.exe\u2028second\u2029third\u200B!'))).toBe(
    'safe gnp.exe second third !',
  );
});

const SECRET = 'tok-ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** An agent that is passed a secret by name, as a harness's key is. */
const trusted = (script: string, extra: Record<string, unknown> = {}) =>
  new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: [node, '-e', script],
      env: ['RF_TEST_KEY', 'RF_TEST_SHORT'],
      ...extra,
    }),
    { PATH: process.env.PATH, RF_TEST_KEY: SECRET, RF_TEST_SHORT: 'abc' },
  );
const failure = async (run: Promise<unknown>): Promise<AgentFailure> => {
  const found = agentFailureOf(await run.catch((e: unknown) => e));
  if (found === null) throw new Error('expected an agent failure');
  return found;
};
/** No part of the secret long enough to be of use to anyone. */
const expectNoPartOfSecret = (text: string) => {
  for (let i = 0; i + 6 <= SECRET.length; i += 1) expect(text).not.toContain(SECRET.slice(i, i + 6));
};

test('a secret the harness repeats is removed before the cut, so no part of one that straddles it is left', async () => {
  for (const lead of [0, 150, 185, 190, 195, 199]) {
    const script = `process.stdout.write(JSON.stringify({type:'result',is_error:true,result:'x'.repeat(${lead})+process.env.RF_TEST_KEY+' after'}))`;
    const found = await failure(trusted(script).run({ prompt: 'x' }));
    expectNoPartOfSecret(`${found.message} ${found.said} ${found.stack}`);
    if (lead < 190) expect(found.message).toContain('[removed]');
    expect(found.said?.length).toBeLessThanOrEqual(200);
  }
});

test('the same for what the agent wrote to standard error', async () => {
  for (const lead of [0, 250, 280, 290, 299]) {
    const script = `process.stderr.write('e'.repeat(${lead})+process.env.RF_TEST_KEY+' after');process.exitCode=2`;
    const found = await failure(trusted(script).run({ prompt: 'x' }));
    expect(found.message).toContain('exited with code 2');
    expectNoPartOfSecret(`${found.message} ${found.stack}`);
    if (lead < 280) expect(found.message).toContain('[removed]');
    expect(found.message.length).toBeLessThan(400);
  }
});

test('a secret that arrives in pieces, or after a great deal of space, is still removed whole', async () => {
  const pieces = `
    const k=process.env.RF_TEST_KEY;
    process.stderr.write('e'.repeat(295)+k.slice(0,10));
    setTimeout(()=>{process.stderr.write(k.slice(10)+' after');process.exitCode=2},150)`;
  expectNoPartOfSecret((await failure(trusted(pieces).run({ prompt: 'x' }))).message);
  // Space is squeezed to nothing when the line is made, which would bring a far-off secret back into view.
  const spaced = `process.stderr.write(' '.repeat(70000)+process.env.RF_TEST_KEY);process.exitCode=2`;
  expectNoPartOfSecret((await failure(trusted(spaced).run({ prompt: 'x' }))).message);
  const edge = `process.stderr.write(' '.repeat(63990)+process.env.RF_TEST_KEY);process.exitCode=2`;
  expectNoPartOfSecret((await failure(trusted(edge).run({ prompt: 'x' }))).message);
});

test('a short value is not searched for: replacing it would garble the words and protect nothing', async () => {
  const found = await failure(
    trusted("console.error('abc and abcdef');process.exitCode=2").run({ prompt: 'x' }),
  );
  expect(found.message).toBe('the agent exited with code 2: abc and abcdef');
});

test('every failure carries a code a program can read', async () => {
  const missing = new CommandAgent(
    CommandAgentConfigSchema.parse({ kind: 'command', command: ['rangefinder-no-such-agent'] }),
  );
  expect((await failure(missing.run({ prompt: 'x' }))).code).toBe('program_not_found');
  expect(
    (await failure(agent('setInterval(()=>{},1000)', { timeoutMs: 150 }).run({ prompt: 'x' }))).code,
  ).toBe('timeout');
  expect((await failure(agent('process.exit(3)').run({ prompt: 'x' }))).code).toBe('exit');
  const reported = await failure(print(NOT_SIGNED_IN).run({ prompt: 'x' }));
  expect(reported.code).toBe('reported');
  expect(reported.said).toBe(
    'Authentication error · This may be a temporary network issue, please try again',
  );
  const flood = "process.stdout.write('y'.repeat(300000))";
  expect((await failure(agent(flood, { maxOutputBytes: 100_000 }).run({ prompt: 'x' }))).code).toBe(
    'bad_answer',
  );
  const long = agent('console.log("ran")', {}, ['-p', '{prompt}']).run({ prompt: 'x'.repeat(120_000) });
  expect((await failure(long)).code).toBe('prompt_too_long');
});

test('a prompt too long for a preset says what someone using a preset can do', async () => {
  const preset = new CommandAgent(CommandAgentConfigSchema.parse({ kind: 'command', preset: 'antigravity' }));
  const found = await failure(preset.run({ prompt: 'x'.repeat(120_000) }));
  expect(found.code).toBe('prompt_too_long');
  expect(found.message).toContain('the antigravity preset');
  expect(found.message).toContain('"command"');
  expect(found.message).toContain('{promptFile}');
  expect(found.message).not.toContain('instead of {prompt}');
});

test('the agent is told who it runs as and how to reach the network, so a sign-in that works by hand works here', async () => {
  // Found the hard way: a harness that keeps its sign-in in the system keychain looks it up by user
  // name, and renews it over the network. Without these it reported an expired sign-in.
  process.env.USER = 'someone';
  process.env.HTTPS_PROXY = 'http://proxy.example:8080';
  process.env.NODE_EXTRA_CA_CERTS = '/etc/ssl/company.pem';
  const seen = JSON.parse(
    (
      await agent(
        'console.log(JSON.stringify([process.env.USER,process.env.HTTPS_PROXY,process.env.NODE_EXTRA_CA_CERTS]))',
      ).run({ prompt: '' })
    ).text,
  );
  expect(seen).toEqual(['someone', 'http://proxy.example:8080', '/etc/ssl/company.pem']);
});

test('a proxy address that holds a password is taken out of anything the agent says', async () => {
  process.env.HTTPS_PROXY = 'http://user:hunter2hunter2@proxy.example:8080';
  const fail = "console.error('could not reach '+process.env.HTTPS_PROXY);process.exit(1)";
  const error = await agent(fail)
    .run({ prompt: 'x' })
    .catch((e: unknown) => e);
  expect(String((error as Error).cause)).not.toContain('hunter2');
  delete process.env.HTTPS_PROXY;
});

/** A stand-in agent that can explore: the same tiny Node script, told the directories. */
const explorer = (script: string, extra: Record<string, unknown> = {}) =>
  new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: [node, '-e', 'process.exit(9)'],
      exploreCommand: [node, '-e', script, '--', '{dirs}'],
      ...extra,
    }),
  );
/** A stand-in agent that answers a plain run: the script is the whole command. */
const runner = (script: string) =>
  new CommandAgent(
    CommandAgentConfigSchema.parse({ kind: 'command', command: [node, '-e', script], timeoutMs: 30_000 }),
  );
const checkout = () => realpathSync(mkdtempSync(join(tmpdir(), 'rf-checkout-')));

test('an agent offers to explore only when its config has a command for it', () => {
  expect(agent('1').explore).toBeUndefined();
  expect(explorer('1').explore).toBeTypeOf('function');
  const preset = (name: string) =>
    new CommandAgent(CommandAgentConfigSchema.parse({ kind: 'command', preset: name }));
  expect(preset('claude-code').explore).toBeTypeOf('function');
  expect(preset('antigravity').explore).toBeUndefined();
});

test('exploring runs in a private, empty directory, never in a checkout, and gets the prompt on standard input', async () => {
  const [a, b] = [checkout(), checkout()];
  writeFileSync(join(a, 'here.txt'), 'x');
  const look = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify(
    {cwd:process.cwd(),args:process.argv.slice(1),prompt:s,files:require('fs').readdirSync('.')})))`;
  const result = await explorer(look).explore?.({
    prompt: 'read $(touch /tmp/rf-pwned-2) these',
    dirs: [a, b],
  });
  const seen = JSON.parse(result?.text ?? '') as { cwd: string; args: string[]; files: string[] };
  expect(seen).toMatchObject({ args: [a, b], prompt: 'read $(touch /tmp/rf-pwned-2) these', files: [] });
  // A harness reads its settings, hooks and instructions from where it starts: that is never a
  // checkout, whose files are not the operator's.
  expect(seen.cwd).not.toBe(a);
  expect(seen.cwd).not.toBe(b);
  expect(seen.cwd).toContain('rangefinder-explore-');
  expect(existsSync(seen.cwd)).toBe(false);
  expect(existsSync('/tmp/rf-pwned-2')).toBe(false);
  // Nothing of ours is left in the checkout.
  expect(readdirSync(a)).toEqual(['here.txt']);
});

test('the private directory is removed when exploring fails, too', async () => {
  const dir = checkout();
  const failed = await explorer('console.error(process.cwd());process.exit(3)')
    .explore?.({ prompt: 'x', dirs: [dir] })
    .catch((e: unknown) => e);
  const where = /(\S*rangefinder-explore-\S+)/.exec(String((failed as Error).cause))?.[1] ?? '';
  expect(where).not.toBe('');
  expect(existsSync(where)).toBe(false);
});

test('the claude-code preset starts outside every checkout and names each with the extra-directory flag', async () => {
  const [a, b] = [checkout(), checkout()];
  // A stand-in named "claude", first on the PATH: the real harness is never run.
  const bin = checkout();
  writeFileSync(
    join(bin, 'claude'),
    `#!${node}\nconsole.log(JSON.stringify({type:'result',is_error:false,result:JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)})}))\n`,
    { mode: 0o755 },
  );
  const preset = new CommandAgent(
    CommandAgentConfigSchema.parse({ kind: 'command', preset: 'claude-code' }),
    {
      PATH: bin,
    },
  );
  const result = await preset.explore?.({ prompt: 'x', dirs: [a, b] });
  const seen = JSON.parse(result?.text ?? '') as { cwd: string; args: string[] };
  expect(seen.cwd).toContain('rangefinder-explore-');
  expect(seen.args.slice(-4)).toEqual(['--add-dir', a, '--add-dir', b]);
  expect(seen.args).toContain('Read Grep Glob');
});

test('a withdrawn request stops the agent and everything it started, and is its own kind of failure', async () => {
  const dir = checkout();
  const marker = `rfabort${process.pid}x${Date.now()}`;
  const stopper = new AbortController();
  const hanging = `require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)','${marker}'],{stdio:'ignore'});setTimeout(()=>{},60000)`;
  const started = Date.now();
  const pending = explorer(hanging)
    .explore?.({ prompt: 'x', dirs: [dir], timeoutMs: 30_000, signal: stopper.signal })
    .catch((e: unknown) => e);
  setTimeout(() => stopper.abort(), 300);
  const failed = await pending;
  expect((agentFailureOf(failed) as AgentFailure).code).toBe('cancelled');
  expect(Date.now() - started).toBeLessThan(5_000);
  // Bracketed, so the search does not find itself.
  expect(await leftRunning(`[r]${marker.slice(1)}`)).toBe('0');
});

test('a request withdrawn before the agent starts never starts it', async () => {
  const dir = checkout();
  const stopper = new AbortController();
  stopper.abort();
  const failed = await explorer(`require('fs').writeFileSync(${JSON.stringify(join(dir, 'ran'))},'')`)
    .explore?.({ prompt: 'x', dirs: [dir], signal: stopper.signal })
    .catch((e: unknown) => e);
  expect((agentFailureOf(failed) as AgentFailure).code).toBe('cancelled');
  expect(readdirSync(dir)).toEqual([]);
});

test('exploring gives back the model’s words from a harness envelope, and reads a reported failure as one', async () => {
  const dir = checkout();
  const say = (value: unknown) => `console.log(${JSON.stringify(JSON.stringify(value))})`;
  const ok = await explorer(say({ type: 'result', is_error: false, result: 'the plan' })).explore?.({
    prompt: 'x',
    dirs: [dir],
  });
  expect(ok?.text).toBe('the plan');
  const plain = await explorer("console.log('just words')").explore?.({ prompt: 'x', dirs: [dir] });
  expect(plain?.text).toBe('just words\n');
  const failed = await explorer(say({ type: 'result', is_error: true, result: 'Not logged in' }))
    .explore?.({ prompt: 'x', dirs: [dir] })
    .catch((e: unknown) => e);
  expect((agentFailureOf(failed) as AgentFailure).code).toBe('reported');
});

test('exploring keeps the named environment, the timeout it is given, and the removal of secrets', async () => {
  const dir = checkout();
  process.env.RF_TEST_EXPLORE_KEY = 'sk-explore-secret-value';
  process.env.RF_TEST_SECRET = 'no';
  const env = 'console.log(JSON.stringify(Object.keys(process.env)))';
  const keys = JSON.parse(
    (await explorer(env, { env: ['RF_TEST_EXPLORE_KEY'] }).explore?.({ prompt: '', dirs: [dir] }))?.text ??
      '',
  );
  expect(keys).toContain('RF_TEST_EXPLORE_KEY');
  expect(keys).not.toContain('RF_TEST_SECRET');

  const slow = await explorer('setTimeout(()=>{},60000)')
    .explore?.({ prompt: 'x', dirs: [dir], timeoutMs: 200 })
    .catch((e: unknown) => e);
  expect((agentFailureOf(slow) as AgentFailure).code).toBe('timeout');

  const leak = "console.error('key is '+process.env.RF_TEST_EXPLORE_KEY);process.exit(2)";
  const leaked = await explorer(leak, { env: ['RF_TEST_EXPLORE_KEY'] })
    .explore?.({ prompt: 'x', dirs: [dir] })
    .catch((e: unknown) => e);
  expect(String((leaked as Error).cause)).toContain('[removed]');
  expect(String((leaked as Error).cause)).not.toContain('sk-explore-secret-value');
});

test('exploring refuses directories that are not absolute paths, or none, or too many', async () => {
  const run = (dirs: string[]) =>
    explorer("console.log('ran')")
      .explore?.({ prompt: 'x', dirs })
      .catch((e: unknown) => e);
  for (const dirs of [[], ['relative/dir'], ['--flag'], Array.from({ length: 21 }, () => '/tmp')]) {
    expect(await run(dirs)).toBeInstanceOf(PortUnavailableError);
  }
});

/** A stand-in agent that can edit: the same tiny Node script, told the worktree. */
const editor = (script: string, extra: Record<string, unknown> = {}) =>
  new CommandAgent(
    CommandAgentConfigSchema.parse({
      kind: 'command',
      command: [node, '-e', 'process.exit(9)'],
      editCommand: [node, '-e', script, '--', '{worktree}'],
      ...extra,
    }),
  );

test('an agent offers to edit only when its config has a command for it', () => {
  expect(agent('1').edit).toBeUndefined();
  expect(editor('1').edit).toBeTypeOf('function');
  const preset = (name: string) =>
    new CommandAgent(CommandAgentConfigSchema.parse({ kind: 'command', preset: name }));
  expect(preset('claude-code').edit).toBeTypeOf('function');
  expect(preset('antigravity').edit).toBeUndefined();
});

test('editing starts the agent in a private empty directory, never in the worktree, with the worktree as an argument', async () => {
  const dir = checkout();
  const look = `
    const fs=require('fs'),path=require('path');
    const wt=process.argv[1];
    fs.writeFileSync(path.join(wt,'made.txt'),'by the agent');
    let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({cwd:process.cwd(),wt,entries:fs.readdirSync(process.cwd()),prompt:s})))`;
  const result = await editor(look).edit?.({ prompt: 'do it', worktree: dir });
  const seen = JSON.parse(result?.text ?? '{}');
  expect(seen.cwd).toContain('rangefinder-edit-');
  expect(seen.cwd).not.toBe(dir);
  expect(seen.entries).toEqual([]);
  expect(seen.wt).toBe(dir);
  expect(seen.prompt).toBe('do it');
  expect(readFileSync(join(dir, 'made.txt'), 'utf8')).toBe('by the agent');
  expect(existsSync(seen.cwd)).toBe(false);
});

test('editing passes the named variables and the short list, and nothing else of Rangefinder’s own', async () => {
  process.env.RF_EDIT_ALLOWED = 'yes';
  process.env.RF_EDIT_TOKEN_NOT_NAMED = 'tracker-token-value-123456';
  process.env.GITHUB_TOKEN = 'gh-token-value-123456';
  const dir = checkout();
  const result = await editor('console.log(JSON.stringify(Object.keys(process.env).sort()))', {
    env: ['RF_EDIT_ALLOWED'],
  }).edit?.({ prompt: '', worktree: dir });
  const keys: string[] = JSON.parse(result?.text ?? '[]');
  expect(keys).toContain('RF_EDIT_ALLOWED');
  expect(keys).not.toContain('RF_EDIT_TOKEN_NOT_NAMED');
  expect(keys).not.toContain('GITHUB_TOKEN');
  expect(keys).not.toContain('SSH_AUTH_SOCK');
});

test('a value of a named variable is removed from what the agent printed, and what it failed with', async () => {
  process.env.RF_EDIT_KEY = 'sk-live-0123456789abcdef';
  const dir = checkout();
  const ok = await editor("console.log('my key is '+process.env.RF_EDIT_KEY+' ok')", {
    env: ['RF_EDIT_KEY'],
  }).edit?.({ prompt: '', worktree: dir });
  expect(ok?.text).toContain('my key is [removed] ok');
  expect(ok?.text).not.toContain('sk-live-0123456789abcdef');
  const failed = await editor("console.error('boom '+process.env.RF_EDIT_KEY);process.exit(4)", {
    env: ['RF_EDIT_KEY'],
  })
    .edit?.({ prompt: '', worktree: dir })
    .catch((e: unknown) => e);
  expect(String((failed as Error).cause)).not.toContain('sk-live-0123456789abcdef');
  expect(agentFailureOf(failed)?.code).toBe('exit');
});

test('editing stops an agent that runs past the time limit, and what it started', async () => {
  const dir = checkout();
  const hang =
    "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)//rf-edit-grandchild'],{stdio:'ignore'});setInterval(()=>{},1000)";
  const failed = await editor(hang)
    .edit?.({ prompt: '', worktree: dir, timeoutMs: 1000 })
    .catch((e: unknown) => e);
  expect(agentFailureOf(failed)?.code).toBe('timeout');
  expect(await leftRunning('[r]f-edit-grandchild')).toBe('0');
});

test('a worktree that is not an absolute path is refused before anything runs', async () => {
  const dir = checkout();
  const marker = join(dir, 'ran');
  const script = `require('fs').writeFileSync(${JSON.stringify(marker)},'')`;
  for (const worktree of ['relative/dir', '-flag', `${dir}\u0000x`, '']) {
    const failed = await editor(script)
      .edit?.({ prompt: '', worktree })
      .catch((e: unknown) => e);
    expect(agentFailureOf(failed)?.code, worktree).toBe('not_started');
  }
  expect(existsSync(marker)).toBe(false);
});

test('a harness’s own failure envelope is a failure when editing, never a result', async () => {
  const dir = checkout();
  const failed = await editor(
    `console.log(JSON.stringify({type:'result',is_error:true,result:'Not logged in'}))`,
  )
    .edit?.({ prompt: '', worktree: dir })
    .catch((e: unknown) => e);
  expect(agentFailureOf(failed)?.code).toBe('reported');
  const ok = await editor(
    `console.log(JSON.stringify({type:'result',is_error:false,result:'changed two files'}))`,
  ).edit?.({
    prompt: '',
    worktree: dir,
  });
  expect(ok?.text).toBe('changed two files');
});

test('a plain run withdrawn while it works stops the agent and everything it started', async () => {
  const marker = `rfrun${process.pid}x${Date.now()}`;
  const stopper = new AbortController();
  const hanging = `require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)','${marker}'],{stdio:'ignore'});setTimeout(()=>{},60000)`;
  const started = Date.now();
  const pending = runner(hanging)
    .run({ prompt: 'x', signal: stopper.signal })
    .catch((e: unknown) => e);
  setTimeout(() => stopper.abort(), 300);
  expect((agentFailureOf(await pending) as AgentFailure).code).toBe('cancelled');
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(await leftRunning(`[r]${marker.slice(1)}`)).toBe('0');
});

test('a plain run withdrawn before it starts never starts the agent', async () => {
  const dir = checkout();
  const stopper = new AbortController();
  stopper.abort();
  const failed = await runner(`require('fs').writeFileSync(${JSON.stringify(join(dir, 'ran'))},'')`)
    .run({ prompt: 'x', signal: stopper.signal })
    .catch((e: unknown) => e);
  expect((agentFailureOf(failed) as AgentFailure).code).toBe('cancelled');
  expect(readdirSync(dir)).toEqual([]);
});
