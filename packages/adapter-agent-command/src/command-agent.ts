import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  AgentFailure,
  type AgentFailureCode,
  type AgentFailureDetail,
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  type EditRequest,
  type ExploreRequest,
  MAX_EXPLORE_DIRS,
  PortUnavailableError,
  shownLine,
  withoutValues,
} from '@rangefinder-dev/ports';
import type { CommandAgentConfig } from './config.js';
import { canEdit, canExplore, resolveCommand, resolveEditCommand, resolveExploreCommand } from './presets.js';

/**
 * What every agent is given besides the variables the config names. None of it is a secret of
 * Rangefinder's: it is who the agent runs as and where that person keeps things (a harness that
 * stores its sign-in in the system keychain looks it up by user name), and how to reach the network
 * from here (a sign-in is renewed over it, through the company's proxy and with its certificates).
 * Without these, a harness that works when run by hand reports an expired sign-in when run from here.
 */
const WHO = ['USER', 'LOGNAME', 'USERNAME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];
const WHERE = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'];
/** A proxy's address can hold a password, so these values are also taken out of anything shown. */
const PROXIES = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy'];
const NETWORK = [...PROXIES, 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const ALWAYS_PASSED = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SystemRoot',
  ...WHO,
  ...WHERE,
  ...NETWORK,
];
const PLACEHOLDER = /\{(prompt|promptFile|workDir)\}/g;
const MAX_REASON = 300;
/**
 * How much of standard error is kept to make that reason from. Far more than is shown: secrets are
 * taken out of the whole before it is made one line and cut, and a cut made first could split one.
 */
const MAX_STDERR_BYTES = 64_000;
/** A named value shorter than this is not searched for: replacing it would garble the words and protect nothing. */
const MIN_SECRET_CHARS = 8;
/** How much of a harness's own account of its failure is passed on. */
const MAX_REPORTED = 200;
/** Operating systems limit one argument to about 128 KB. */
const MAX_ARGUMENT_BYTES = 100_000;
/** Reading repos takes longer than answering a prompt; a caller may ask for up to this. */
const MAX_EXPLORE_TIMEOUT_MS = 1_800_000;

const WITHDRAWN = 'the request was withdrawn before the agent answered, so the agent was stopped';

const unavailable = (code: AgentFailureCode, why: string, detail?: AgentFailureDetail) =>
  new PortUnavailableError('agent', new AgentFailure(code, why, detail));

/**
 * Runs a headless agent as a child process: no shell, a private working directory holding only the
 * prompt, a named environment, a timeout that stops the agent and anything it started.
 */
export class CommandAgent implements AgentRuntime {
  readonly #config: CommandAgentConfig;
  readonly #env: Record<string, string | undefined>;
  /**
   * The values of the variables the config names: a harness's key, most often. A harness may repeat
   * one in what it prints, and a failure's cause is written to tickets and pull requests, so they
   * are taken out here, where every caller is covered.
   */
  readonly #secrets: string[];

  /**
   * There only when the config has a command meant to read and nothing more: the claude-code
   * preset's, or an `exploreCommand` a person wrote out and so vouches for.
   */
  readonly explore?: (request: ExploreRequest) => Promise<AgentResult>;

  /**
   * There only when the config has a command made for editing a worktree: the claude-code
   * preset's, or an `editCommand` a person wrote out and so vouches for.
   */
  readonly edit?: (request: EditRequest) => Promise<AgentResult>;

  constructor(config: CommandAgentConfig, env: Record<string, string | undefined> = process.env) {
    this.#config = config;
    this.#env = env;
    if (canExplore(config)) this.explore = (request) => this.#explore(request);
    if (canEdit(config)) this.edit = (request) => this.#edit(request);
    this.#secrets = [...config.env, ...PROXIES]
      .map((name) => env[name])
      .filter((value): value is string => value !== undefined && value.length >= MIN_SECRET_CHARS);
  }

  /** Text the agent wrote, fit to pass on: secrets out first, then one line, then the cut. */
  #shown(text: string, max: number): string {
    // Again after the line is made: taking characters out could bring the two halves of one together.
    return withoutValues(shownLine(withoutValues(text, this.#secrets)), this.#secrets).slice(0, max);
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    if (request.signal?.aborted) throw unavailable('cancelled', WITHDRAWN);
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
        const { preset } = this.#config;
        throw unavailable(
          'prompt_too_long',
          preset === undefined
            ? 'the prompt is too long to pass as a command argument: use {promptFile} in the agent command instead of {prompt}'
            : // Someone using a preset has no {prompt} to change: say what is theirs to do.
              `the prompt is too long for the ${preset} preset, which passes it as a command argument: in place of the preset, write the agent's "command" out with {promptFile} where the preset has the prompt (docs/agents.md shows what the preset stands for), or use an agent that takes the prompt another way`,
        );
      }
      const args = template.map((arg) =>
        arg.replace(PLACEHOLDER, (_, name: keyof typeof values) => values[name]),
      );
      return {
        text: await this.#spawn(
          program,
          args,
          workDir,
          usesPlaceholder ? null : prompt,
          this.#config.timeoutMs,
          request.signal,
        ),
      };
    } finally {
      // Whatever the agent left behind, clearing up must never replace its answer with an error.
      await removeTree(workDir);
    }
  }

  /**
   * Runs the harness to read the given directories, with the prompt on standard input. Like `run`,
   * it starts in a private, empty temporary directory, removed afterwards: never in a checkout,
   * because a harness takes settings, hooks and instructions from where it starts, and a checkout's
   * files are not the operator's. The directories reach the harness only as arguments.
   *
   * Everything else is as `run`: no shell, the same named environment, the same bounds on output,
   * the same reading of a harness's own failure, the same removal of secrets. What keeps it
   * read-only is the command itself; this adds no way to write, and no sandbox.
   */
  async #explore(request: ExploreRequest): Promise<AgentResult> {
    const dirs = [...request.dirs];
    // The caller resolves these from its own config. Checked again here because they become
    // arguments: a relative path would be read against some other directory, and one starting with
    // a dash as a flag.
    if (
      dirs.length === 0 ||
      dirs.length > MAX_EXPLORE_DIRS ||
      dirs.some((dir) => !isAbsolute(dir) || dir.includes('\u0000') || dir.startsWith('-'))
    ) {
      throw unavailable(
        'not_started',
        'the directories to read must be absolute paths, at least one and no more than 20',
      );
    }
    const [program = '', ...args] = resolveExploreCommand(this.#config, dirs) ?? [];
    if (program === '') throw unavailable('not_started', 'this agent has no command for reading repos');
    const timeoutMs = Math.min(
      MAX_EXPLORE_TIMEOUT_MS,
      Math.max(1, Math.trunc(request.timeoutMs ?? this.#config.timeoutMs)),
    );
    const prompt = request.prompt.replaceAll('\u0000', '');
    if (request.signal?.aborted) throw unavailable('cancelled', WITHDRAWN);
    const workDir = await mkdtemp(join(tmpdir(), 'rangefinder-explore-'));
    try {
      return {
        text: answerOf(await this.#spawn(program, args, workDir, prompt, timeoutMs, request.signal)),
      };
    } finally {
      // Whatever the agent left behind, clearing up must never replace its answer with an error.
      await removeTree(workDir);
    }
  }

  /**
   * Runs the harness to change files in a worktree, with the prompt on standard input. Like
   * exploring, it starts in a private, empty temporary directory, removed afterwards: never in a
   * checkout or in the worktree. The worktree reaches the harness only as an argument. What the
   * agent printed has the values of the variables it was given taken out, and control characters
   * removed; the caller bounds how much is shown. What keeps it to the worktree is the command
   * itself: this adds no sandbox.
   */
  async #edit(request: EditRequest): Promise<AgentResult> {
    const { worktree } = request;
    if (
      !isAbsolute(worktree) ||
      worktree.includes('\u0000') ||
      worktree.startsWith('-') ||
      worktree.length > 1000
    ) {
      throw unavailable('not_started', 'the worktree to change must be an absolute path');
    }
    const [program = '', ...args] = resolveEditCommand(this.#config, worktree) ?? [];
    if (program === '') throw unavailable('not_started', 'this agent has no command for editing a worktree');
    const timeoutMs = Math.min(
      MAX_EXPLORE_TIMEOUT_MS,
      Math.max(1, Math.trunc(request.timeoutMs ?? this.#config.timeoutMs)),
    );
    const prompt = request.prompt.replaceAll('\u0000', '');
    if (request.signal?.aborted) throw unavailable('cancelled', WITHDRAWN);
    const workDir = await mkdtemp(join(tmpdir(), 'rangefinder-edit-'));
    try {
      const output = await this.#spawn(program, args, workDir, prompt, timeoutMs, request.signal);
      const text = withoutValues(answerOf(output), this.#secrets).replace(
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,
        '',
      );
      return { text: withoutValues(text, this.#secrets) };
    } finally {
      await removeTree(workDir);
    }
  }

  #spawn(
    program: string,
    args: string[],
    cwd: string,
    stdin: string | null,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const { maxOutputBytes } = this.#config;
    const env: Record<string, string> = {};
    for (const name of [...ALWAYS_PASSED, ...this.#config.env]) {
      const value = this.#env[name];
      if (value !== undefined) env[name] = value;
    }

    return new Promise((resolve, reject) => {
      const fail = (code: AgentFailureCode, why: string, detail?: AgentFailureDetail) =>
        reject(unavailable(code, why, detail));
      // Asked again here, where nothing can come between the question and the start.
      if (signal?.aborted) {
        fail('cancelled', WITHDRAWN);
        return;
      }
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
          'not_started',
          `the agent could not be started: ${error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'unknown error'}`,
        );
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const complaints: Buffer[] = [];
      let complaintBytes = 0;
      let complaintsCut = false;
      let settled = false;
      const settle = (act: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', withdrawn);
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
        () => settle(() => fail('timeout', `the agent timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );
      // Whoever asked has gone: nobody will read the answer, so the agent stops spending on it.
      const withdrawn = () => settle(() => fail('cancelled', WITHDRAWN));
      signal?.addEventListener('abort', withdrawn, { once: true });

      child.on('error', (error: NodeJS.ErrnoException) =>
        settle(() =>
          error.code === 'ENOENT'
            ? fail('program_not_found', `the agent command "${program}" was not found`)
            : fail('not_started', `the agent could not be started: ${error.code ?? error.name}`),
        ),
      );
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutputBytes)
          settle(() =>
            fail('bad_answer', `the agent wrote more output than the ${maxOutputBytes} byte limit`),
          );
        else chunks.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const room = MAX_STDERR_BYTES - complaintBytes;
        if (chunk.length > room) complaintsCut = true;
        if (room <= 0) return;
        const kept = chunk.subarray(0, room);
        complaints.push(kept);
        complaintBytes += kept.length;
      });
      // "exit", not "close": the agent has answered when it ends, even if something it started lingers.
      child.on('exit', (code, signal) =>
        // Give the last of its output a moment to arrive.
        setImmediate(() =>
          settle(() => {
            const output = Buffer.concat(chunks).toString('utf8');
            // Asked first: a harness that says it failed has failed, whatever code it exits with,
            // and its own words say more than the code does.
            const reported = reportedError(output, this.#secrets);
            if (reported !== null) {
              fail('reported', `the agent reported an error: ${reported}`, { said: reported });
            } else if (code === 0) resolve(output);
            else {
              let complaint = Buffer.concat(complaints).toString('utf8');
              // Where the keeping stopped, part of a secret may be the last thing kept: let go of
              // as much as the longest of them, since no search for the whole would find the part.
              if (complaintsCut) {
                const longest = Math.max(0, ...this.#secrets.map((secret) => secret.length));
                complaint = complaint.slice(0, Math.max(0, complaint.length - longest));
              }
              const said = this.#shown(complaint, MAX_REASON);
              fail(
                'exit',
                `the agent exited with ${code === null ? `signal ${signal}` : `code ${code}`}${said ? `: ${said}` : ''}`,
              );
            }
          }),
        ),
      );
      // An agent may never read its input, or exit before we finish writing: neither is our failure.
      child.stdin?.on('error', () => {});
      child.stdin?.end(stdin ?? '');
    });
  }
}

/** The harness's own envelope saying it failed, as Claude Code writes one. */
function failedEnvelope(value: unknown): { result: unknown; subtype: string | null } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { type, is_error: isError, subtype, result } = value as Record<string, unknown>;
  // Only the harness's envelope counts. A model may be asked for JSON of its own, and an object in
  // its answer that happens to say "is_error" is an answer, not a failure of the harness.
  if (type !== 'result') return null;
  const failedSubtype = typeof subtype === 'string' && subtype.startsWith('error');
  if (isError !== true && !failedSubtype) return null;
  return { result, subtype: failedSubtype ? subtype : null };
}

/**
 * What a harness said went wrong, when its output is its own JSON envelope reporting a failure
 * (`type: "result"` with `is_error: true`, or with a `subtype` starting "error", as Claude Code
 * writes them). Null otherwise. The envelope's text is then an error message, and must never be
 * read as the model's answer.
 *
 * `secrets` are taken out of the words before they are made one line and cut to length.
 */
export function reportedError(output: string, secrets: readonly string[] = []): string | null {
  const whole = output.trim();
  const candidates = [whole];
  // A stream of JSON lines ends with the result, perhaps with a plain line or two after it: the
  // last line that opens an object is tried when the whole is not the envelope.
  const at = whole.lastIndexOf('\n{');
  if (at !== -1) {
    const end = whole.indexOf('\n', at + 1);
    candidates.push(whole.slice(at + 1, end === -1 ? undefined : end));
  }
  for (const candidate of candidates) {
    if (!candidate.startsWith('{') && !candidate.startsWith('[')) continue;
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    // The same stream written as one array: the result is its last element.
    const envelope = failedEnvelope(Array.isArray(value) ? value.at(-1) : value);
    if (envelope === null) continue;
    const shown = (text: string) =>
      withoutValues(shownLine(withoutValues(text, secrets, 1)), secrets, 1).slice(0, MAX_REPORTED);
    const said = typeof envelope.result === 'string' ? shown(envelope.result) : '';
    return said || (envelope.subtype === null ? '' : shown(envelope.subtype)) || 'it gave no reason';
  }
  return null;
}

/**
 * What the model wrote, taken out of the harness's own envelope when the output is one (as Claude
 * Code writes them: `type: "result"` with the answer in `result`). Anything else is passed on whole.
 */
function answerOf(output: string): string {
  const whole = output.trim();
  if (!whole.startsWith('{') && !whole.startsWith('[')) return output;
  let value: unknown;
  try {
    value = JSON.parse(whole);
  } catch {
    return output;
  }
  const last: unknown = Array.isArray(value) ? value.at(-1) : value;
  if (typeof last !== 'object' || last === null) return output;
  const { type, result } = last as Record<string, unknown>;
  return type === 'result' && typeof result === 'string' ? result : output;
}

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
