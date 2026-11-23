import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import type { CommandAgentConfig } from './config.js';
import { resolveCommand } from './presets.js';

const ALWAYS_PASSED = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot'];
const PLACEHOLDER = /\{(prompt|promptFile|workDir)\}/g;
const MAX_REASON = 300;
/** How much of a harness's own account of its failure is passed on. */
const MAX_REPORTED = 200;
/** Operating systems limit one argument to about 128 KB. */
const MAX_ARGUMENT_BYTES = 100_000;

/**
 * Runs a headless agent as a child process: no shell, a private working directory holding only the
 * prompt, a named environment, a timeout that stops the agent and anything it started.
 */
export class CommandAgent implements AgentRuntime {
  readonly #config: CommandAgentConfig;
  readonly #env: Record<string, string | undefined>;

  constructor(config: CommandAgentConfig, env: Record<string, string | undefined> = process.env) {
    this.#config = config;
    this.#env = env;
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    // A NUL byte cannot be passed as an argument and means nothing to a model.
    const prompt = request.prompt.replaceAll('\u0000', '');
    const workDir = await mkdtemp(join(tmpdir(), 'rangefinder-agent-'));
    try {
      const promptFile = join(workDir, 'prompt.md');
      await writeFile(promptFile, prompt, { mode: 0o600 });
      const [program = '', ...template] = resolveCommand(this.#config);
      const values = { prompt, promptFile, workDir };
      const usesPlaceholder = template.some((arg) => arg.search(PLACEHOLDER) !== -1);
      if (
        template.some((arg) => arg.includes('{prompt}')) &&
        Buffer.byteLength(prompt) > MAX_ARGUMENT_BYTES
      ) {
        throw new PortUnavailableError(
          'agent',
          new Error(
            'the prompt is too long to pass as a command argument: use {promptFile} in the agent command instead of {prompt}',
          ),
        );
      }
      const args = template.map((arg) =>
        arg.replace(PLACEHOLDER, (_, name: keyof typeof values) => values[name]),
      );
      return { text: await this.#spawn(program, args, workDir, usesPlaceholder ? null : prompt) };
    } finally {
      // Whatever the agent left behind, clearing up must never replace its answer with an error.
      await removeTree(workDir);
    }
  }

  #spawn(program: string, args: string[], cwd: string, stdin: string | null): Promise<string> {
    const { timeoutMs, maxOutputBytes } = this.#config;
    const env: Record<string, string> = {};
    for (const name of [...ALWAYS_PASSED, ...this.#config.env]) {
      const value = this.#env[name];
      if (value !== undefined) env[name] = value;
    }

    return new Promise((resolve, reject) => {
      const fail = (why: string) => reject(new PortUnavailableError('agent', new Error(why)));
      let child: ReturnType<typeof spawn>;
      try {
        // Its own process group, so the timeout can stop the agent and everything it started.
        child = spawn(program, args, {
          cwd,
          env,
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          detached: true,
        });
      } catch (error) {
        fail(
          `the agent could not be started: ${error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'unknown error'}`,
        );
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = '';
      let settled = false;
      const settle = (act: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The group has already gone.
        }
        // A surviving grandchild may still hold the pipes: let go of them so we can return.
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        act();
      };
      const timer = setTimeout(
        () => settle(() => fail(`the agent timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );

      child.on('error', (error: NodeJS.ErrnoException) =>
        settle(() =>
          fail(
            error.code === 'ENOENT'
              ? `the agent command "${program}" was not found`
              : `the agent could not be started: ${error.code ?? error.name}`,
          ),
        ),
      );
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutputBytes)
          settle(() => fail(`the agent wrote more output than the ${maxOutputBytes} byte limit`));
        else chunks.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_REASON) stderr += chunk.toString('utf8');
      });
      // "exit", not "close": the agent has answered when it ends, even if something it started lingers.
      child.on('exit', (code, signal) =>
        // Give the last of its output a moment to arrive.
        setImmediate(() =>
          settle(() => {
            const output = Buffer.concat(chunks).toString('utf8');
            // Asked first: a harness that says it failed has failed, whatever code it exits with,
            // and its own words say more than the code does.
            const reported = reportedError(output);
            if (reported !== null) fail(`the agent reported an error: ${reported}`);
            else if (code === 0) resolve(output);
            else
              fail(
                `the agent exited with ${code === null ? `signal ${signal}` : `code ${code}`}: ${printable(stderr).slice(0, MAX_REASON)}`,
              );
          }),
        ),
      );
      // An agent may never read its input, or exit before we finish writing: neither is our failure.
      child.stdin?.on('error', () => {});
      child.stdin?.end(stdin ?? '');
    });
  }
}

/** One line, with nothing in it that could redraw a terminal. */
const oneLine = (text: string): string => printable(text).replace(/\s+/g, ' ');

/**
 * What a harness said went wrong, when its output is its own JSON envelope reporting a failure
 * (`is_error: true`, or a `subtype` starting "error", as Claude Code writes them). Null otherwise.
 * The envelope's text is then an error message, and must never be read as the model's answer.
 */
export function reportedError(output: string): string | null {
  const whole = output.trim();
  // A stream of JSON lines ends with the result, so the last line is tried when the whole is not one value.
  for (const candidate of [whole, whole.slice(whole.lastIndexOf('\n') + 1)]) {
    if (!candidate.startsWith('{')) continue;
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (typeof value !== 'object' || value === null) continue;
    const { is_error: isError, subtype, result } = value as Record<string, unknown>;
    const failedSubtype = typeof subtype === 'string' && subtype.startsWith('error');
    if (isError !== true && !failedSubtype) return null;
    const said = typeof result === 'string' ? oneLine(result) : '';
    return (said || (failedSubtype ? oneLine(subtype) : '') || 'it gave no reason').slice(0, MAX_REPORTED);
  }
  return null;
}

const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();

/** Removes a directory tree even if parts of it were made unreadable. Never throws. */
async function removeTree(dir: string): Promise<void> {
  const open = async (path: string, depth: number): Promise<void> => {
    if (depth > 20) return;
    await chmod(path, 0o700).catch(() => {});
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isDirectory()) await open(join(path, entry.name), depth + 1);
  };
  await open(dir, 0);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
