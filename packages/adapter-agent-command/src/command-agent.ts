import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import type { CommandAgentConfig } from './config.js';

const ALWAYS_PASSED = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot'];
const PLACEHOLDER = /\{(prompt|promptFile|workDir)\}/g;
const MAX_REASON = 300;
/** Operating systems limit one argument to about 128 KB. */
const MAX_ARGUMENT_BYTES = 100_000;

/** Runs a headless agent as a child process: no shell, an empty working directory, a named environment. */
export class CommandAgent implements AgentRuntime {
  readonly #config: CommandAgentConfig;
  readonly #env: Record<string, string | undefined>;

  constructor(config: CommandAgentConfig, env: Record<string, string | undefined> = process.env) {
    this.#config = config;
    this.#env = env;
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const workDir = await mkdtemp(join(tmpdir(), 'rangefinder-agent-'));
    try {
      const promptFile = join(workDir, 'prompt.md');
      await writeFile(promptFile, request.prompt, { mode: 0o600 });
      const [program = '', ...template] = this.#config.command;
      const values = { prompt: request.prompt, promptFile, workDir };
      const usesPlaceholder = template.some((arg) => arg.search(PLACEHOLDER) !== -1);
      if (
        template.some((arg) => arg.includes('{prompt}')) &&
        Buffer.byteLength(request.prompt) > MAX_ARGUMENT_BYTES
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
      return { text: await this.#spawn(program, args, workDir, usesPlaceholder ? null : request.prompt) };
    } finally {
      await rm(workDir, { recursive: true, force: true });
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
      const child = spawn(program, args, {
        cwd,
        env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = '';
      let settled = false;
      const settle = (act: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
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
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutputBytes)
          settle(() => fail(`the agent wrote more output than the ${maxOutputBytes} byte limit`));
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_REASON) stderr += chunk.toString('utf8');
      });
      child.on('close', (code, signal) =>
        settle(() => {
          if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
          else
            fail(
              `the agent exited with ${code === null ? `signal ${signal}` : `code ${code}`}: ${stderr.trim().slice(0, MAX_REASON)}`,
            );
        }),
      );
      // An agent may never read its input, or exit before we finish writing: neither is our failure.
      child.stdin.on('error', () => {});
      child.stdin.end(stdin ?? '');
    });
  }
}
