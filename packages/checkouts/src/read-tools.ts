import { constants } from 'node:fs';
import { lstat, open, opendir, readlink, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';

/**
 * The three things a model may do with the server's clones: list a directory, search for a text,
 * read part of a file. Plain Node and nothing else: no child process, no shell, no pattern engine.
 *
 * Confinement is the point. Every path is taken apart and refused unless each part is an ordinary
 * name; what it then resolves to, with every link followed, must lie inside that one repo's clone
 * and outside its `.git`; and the repo itself is looked up by exact name among the repos of this
 * one draft. Everything returned is bounded: entries, matches, the length of a line, the bytes of
 * one answer and the bytes of all answers together.
 */

/** Why a tool would not do as asked. The words are fixed here, for the model to read: never a path on this machine. */
export class ToolRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolRefusal';
  }
}

export interface ReadLimits {
  /** Entries of one directory listing. */
  maxEntries: number;
  /** Matches of one search. */
  maxMatches: number;
  /** Files one search opens, and entries it passes over, before it stops. */
  maxFilesSearched: number;
  maxEntriesVisited: number;
  /** How long one search may take. */
  maxSearchMs: number;
  /** A file larger than this is not searched, and only this much of a file is ever read. */
  maxFileBytes: number;
  /** Lines one read returns. */
  maxLines: number;
  /** Characters of a line before it is cut. */
  maxLineChars: number;
  /** Bytes of one answer. */
  maxResultBytes: number;
  /** Bytes of all answers of one draft together. */
  maxTotalBytes: number;
  /** How deep a path, or a search, may go. */
  maxDepth: number;
}

export const DEFAULT_READ_LIMITS: ReadLimits = {
  maxEntries: 500,
  maxMatches: 100,
  maxFilesSearched: 5000,
  maxEntriesVisited: 50_000,
  maxSearchMs: 5000,
  maxFileBytes: 1_000_000,
  maxLines: 400,
  maxLineChars: 500,
  maxResultBytes: 64_000,
  // Kept in step with the model loop's limit on bytes sent, which is worked out from this.
  maxTotalBytes: 600_000,
  maxDepth: 40,
};

const MAX_PATH_CHARS = 1000;
const MAX_PATTERN_CHARS = 200;
const DEFAULT_LINES = 200;
/** How much of a file is looked at to tell whether it is text. */
const SNIFF_BYTES = 8000;

/** What each tool is, as a model API wants tools described. The names and shapes are fixed here. */
export const READ_TOOLS = [
  {
    name: 'list_files',
    description:
      'Lists the files and directories in one directory of a repo (not its subdirectories). Directories end in "/".',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'The repo, exactly as named in the prompt.' },
        dir: {
          type: 'string',
          description: 'A directory inside the repo, such as "src/api". Left out: the top.',
        },
      },
      required: ['repo'],
      additionalProperties: false,
    },
  },
  {
    name: 'search',
    description:
      'Finds lines that contain a text, exactly as given (not a pattern; letter case matters), in the files of a repo. Answers with path, line number and line.',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'The repo, exactly as named in the prompt.' },
        pattern: { type: 'string', description: 'The text to find, on one line.' },
        dir: { type: 'string', description: 'Search only under this directory. Left out: the whole repo.' },
      },
      required: ['repo', 'pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description: 'Reads lines of one text file of a repo, with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'The repo, exactly as named in the prompt.' },
        path: { type: 'string', description: 'The file, such as "src/api/claims.ts".' },
        startLine: { type: 'integer', description: 'The first line to read, from 1. Left out: 1.' },
        lines: { type: 'integer', description: 'How many lines. Left out: 200. At most 400.' },
      },
      required: ['repo', 'path'],
      additionalProperties: false,
    },
  },
] as const;
export type ReadToolName = (typeof READ_TOOLS)[number]['name'];

const isGit = (name: string): boolean => name.toLowerCase() === '.git';

/**
 * The parts of a path given by a model, or a refusal. Only ordinary names pass: nothing absolute,
 * no "..", no NUL or other control character, no backslash, no drive letter, and never `.git`.
 */
export function pathParts(given: unknown, maxDepth = DEFAULT_READ_LIMITS.maxDepth): string[] {
  if (given === undefined || given === null || given === '') return [];
  if (typeof given !== 'string') throw new ToolRefusal('A path must be text.');
  if (given.length > MAX_PATH_CHARS) throw new ToolRefusal('That path is too long.');
  if (/[\p{Cc}\\]/u.test(given))
    throw new ToolRefusal('A path may not hold control characters or backslashes.');
  if (given.startsWith('/') || given.startsWith('~') || /^[A-Za-z]:/.test(given)) {
    throw new ToolRefusal('A path must be relative to the top of the repo, such as "src/index.ts".');
  }
  const parts = given.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) throw new ToolRefusal('A path may not hold "..".');
  if (parts.some(isGit)) throw new ToolRefusal('The .git directory is not readable.');
  if (parts.length > maxDepth) throw new ToolRefusal('That path is too deep.');
  return parts;
}

interface Found {
  /** The real path, inside the repo. */
  real: string;
  /** The path as the model named it, tidied: what answers are labelled with. */
  shown: string;
}

export interface RepoReaderOptions {
  /** The repos of this one draft: the name a model knows each by, to its clone's directory. */
  repos: ReadonlyMap<string, string>;
  limits?: Partial<ReadLimits>;
  now?: () => number;
  /** For tests: called with a path after it has been checked and before it is opened. */
  beforeOpen?: (real: string) => void | Promise<void>;
}

export class RepoReader {
  readonly #repos: ReadonlyMap<string, string>;
  readonly #limits: ReadLimits;
  readonly #now: () => number;
  readonly #roots = new Map<string, string>();
  readonly #beforeOpen: RepoReaderOptions['beforeOpen'];
  #returned = 0;

  constructor(options: RepoReaderOptions) {
    this.#repos = options.repos;
    this.#limits = { ...DEFAULT_READ_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
    this.#beforeOpen = options.beforeOpen;
  }

  /** Bytes handed back so far, by every tool together. */
  get bytesReturned(): number {
    return this.#returned;
  }

  /** Runs the tool of that name. Anything it will not do is a ToolRefusal; it throws nothing else. */
  async call(name: string, args: unknown): Promise<string> {
    try {
      if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        throw new ToolRefusal('The arguments must be one JSON object.');
      }
      const given = args as Record<string, unknown>;
      switch (name) {
        case 'list_files':
          return this.#account(await this.#listFiles(only(given, ['repo', 'dir'])));
        case 'search':
          return this.#account(await this.#search(only(given, ['repo', 'pattern', 'dir'])));
        case 'read_file':
          return this.#account(await this.#readFile(only(given, ['repo', 'path', 'startLine', 'lines'])));
        default:
          throw new ToolRefusal('There is no such tool. The tools are list_files, search and read_file.');
      }
    } catch (error) {
      if (error instanceof ToolRefusal) throw error;
      // Whatever went wrong underneath, the model is told nothing of this machine.
      throw new ToolRefusal('That could not be read.');
    }
  }

  #account(text: string): string {
    const cut = clip(text, this.#limits.maxResultBytes);
    const bytes = Buffer.byteLength(cut, 'utf8');
    if (this.#returned + bytes > this.#limits.maxTotalBytes) {
      throw new ToolRefusal(
        'The limit on how much may be read for one draft has been reached. Write the plan now, from what you have read.',
      );
    }
    this.#returned += bytes;
    return cut;
  }

  /** The clone of a repo of this draft, as its real path. By exact name, among this draft's repos and no others. */
  async #root(repo: unknown): Promise<string> {
    const dir = typeof repo === 'string' ? this.#repos.get(repo) : undefined;
    if (typeof repo !== 'string' || dir === undefined) {
      throw new ToolRefusal(
        `There is no such repo here. The repos are: ${[...this.#repos.keys()].map((name) => JSON.stringify(name)).join(', ')}.`,
      );
    }
    let root = this.#roots.get(repo);
    if (root === undefined) {
      root = await realpath(dir);
      this.#roots.set(repo, root);
    }
    return root;
  }

  /**
   * Where a path really is, provided that is inside the repo and outside its `.git`. A link that
   * leads out of the repo resolves to somewhere else and is refused here, however it was reached.
   */
  async #inside(root: string, given: unknown): Promise<Found> {
    const parts = pathParts(given, this.#limits.maxDepth);
    let real: string;
    try {
      real = await realpath(join(root, ...parts));
    } catch {
      throw new ToolRefusal('There is no such file or directory in the repo.');
    }
    if (real !== root && !real.startsWith(root + sep)) {
      throw new ToolRefusal('That path leads outside the repo, so it is not readable.');
    }
    if (real.slice(root.length).split(sep).some(isGit))
      throw new ToolRefusal('The .git directory is not readable.');
    return { real, shown: parts.join('/') };
  }

  async #listFiles(args: Record<string, unknown>): Promise<string> {
    const root = await this.#root(args.repo);
    const { real, shown } = await this.#inside(root, args.dir);
    if (!(await lstat(real)).isDirectory())
      throw new ToolRefusal('That is a file, not a directory: use read_file.');
    const names: string[] = [];
    let more = false;
    // Read one entry at a time: a directory of a million entries costs no more than the limit.
    const listing = await opendir(real);
    // A directory has no descriptor to ask, so the path is resolved again once it is open: it
    // must still be where it was checked to be.
    if ((await realpath(real).catch(() => null)) !== real) {
      await listing.close().catch(() => undefined);
      throw new ToolRefusal('That path leads outside the repo, so it is not readable.');
    }
    for await (const entry of listing) {
      if (isGit(entry.name)) continue;
      if (names.length >= this.#limits.maxEntries) {
        more = true;
        break;
      }
      names.push(`${shownName(entry.name)}${entry.isDirectory() ? '/' : ''}`);
    }
    names.sort();
    if (names.length === 0) return `${shown || '(the top of the repo)'} is empty.`;
    return [
      ...names,
      ...(more ? [`(more entries, not listed: the limit is ${this.#limits.maxEntries})`] : []),
    ].join('\n');
  }

  async #search(args: Record<string, unknown>): Promise<string> {
    const root = await this.#root(args.repo);
    const { pattern } = args;
    if (typeof pattern !== 'string' || pattern === '')
      throw new ToolRefusal('"pattern" must be the text to find.');
    if (pattern.length > MAX_PATTERN_CHARS) throw new ToolRefusal('That text is too long to search for.');
    if (/[\p{Cc}]/u.test(pattern)) throw new ToolRefusal('The text to find must be on one line.');
    const start = await this.#inside(root, args.dir);
    const limits = this.#limits;
    const deadline = this.#now() + limits.maxSearchMs;
    const matches: string[] = [];
    let files = 0;
    let visited = 0;
    let stopped: string | null = null;
    // Directories still to look in, each with its path as shown and its depth. Never a link: a
    // link is passed over, so the walk cannot be led out of the repo or round in a circle.
    const todo: { real: string; shown: string; depth: number }[] = [];
    const first = await lstat(start.real);
    if (first.isDirectory())
      todo.push({ ...start, depth: start.shown === '' ? 0 : start.shown.split('/').length });
    else if (first.isFile()) {
      await this.#searchFile(root, start.real, start.shown, pattern, matches);
    }
    walk: while (todo.length > 0) {
      const at = todo.pop() as { real: string; shown: string; depth: number };
      const entries: { name: string; dir: boolean }[] = [];
      for await (const entry of await opendir(at.real)) {
        visited += 1;
        if (visited > limits.maxEntriesVisited) {
          stopped = 'the repo has more files than one search looks through';
          break walk;
        }
        if (isGit(entry.name) || entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) entries.push({ name: entry.name, dir: true });
        else if (entry.isFile()) entries.push({ name: entry.name, dir: false });
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const entry of entries) {
        const shown = at.shown === '' ? entry.name : `${at.shown}/${entry.name}`;
        const real = join(at.real, entry.name);
        if (entry.dir) {
          if (at.depth + 1 <= limits.maxDepth) todo.push({ real, shown, depth: at.depth + 1 });
          continue;
        }
        if (this.#now() > deadline) {
          stopped = 'the search ran out of time';
          break walk;
        }
        if (files >= limits.maxFilesSearched) {
          stopped = 'the search looked through as many files as one search may';
          break walk;
        }
        files += 1;
        await this.#searchFile(root, real, shown, pattern, matches);
        if (matches.length >= limits.maxMatches) {
          stopped = `there are more matches than the ${limits.maxMatches} shown`;
          break walk;
        }
      }
    }
    const tail = stopped ? [`(stopped early: ${stopped}. Search a narrower "dir", or a longer text.)`] : [];
    if (matches.length === 0) return ['No line contains that text.', ...tail].join('\n');
    return [...matches.slice(0, limits.maxMatches), ...tail].join('\n');
  }

  /** Adds the lines of one file that hold the text. A file that is large, binary or unreadable is passed over. */
  async #searchFile(
    root: string,
    real: string,
    shown: string,
    pattern: string,
    matches: string[],
  ): Promise<void> {
    const read = await this.#text(root, real).catch(() => null);
    if (read === null || read.binary) return;
    if (!read.text.includes(pattern)) return;
    const lines = read.text.split('\n');
    for (let i = 0; i < lines.length && matches.length < this.#limits.maxMatches; i += 1) {
      const line = lines[i] ?? '';
      if (line.includes(pattern)) {
        matches.push(
          `${shownName(shown)}:${i + 1}: ${shownLine(line, Math.min(300, this.#limits.maxLineChars))}`,
        );
      }
    }
  }

  /**
   * The start of a regular file. Opened without following a link (the path is already real, so a
   * link here means something changed underneath), and never more than the limit read.
   */
  async #text(
    root: string,
    real: string,
  ): Promise<{ text: string; binary: boolean; size: number; whole: boolean }> {
    const before = await lstat(real);
    await this.#beforeOpen?.(real);
    const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new ToolRefusal('That is not a file.');
      // What was checked was a path; what will be read is this open file. Between the two a
      // directory on the way could have been swapped for a link, so the open file itself is asked
      // where it is, and that must be the place that was checked, inside the repo.
      await this.#sameFile(root, real, handle.fd, before, info);
      const length = Math.min(info.size, this.#limits.maxFileBytes);
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      const bytes = buffer.subarray(0, bytesRead);
      const binary = bytes.subarray(0, SNIFF_BYTES).includes(0);
      return {
        text: binary ? '' : bytes.toString('utf8'),
        binary,
        size: info.size,
        whole: bytesRead >= info.size,
      };
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  /**
   * Refuses unless the open file is the one that was checked. Where the system says where an open
   * file is (/proc/self/fd on Linux) that is asked and compared; elsewhere, the open file must be
   * the very same file (device and number) the path named just before it was opened, and the path
   * must still resolve to where it did.
   */
  async #sameFile(
    root: string,
    real: string,
    fd: number,
    before: { dev: number; ino: number },
    opened: { dev: number; ino: number },
  ): Promise<void> {
    const outside = new ToolRefusal('That path leads outside the repo, so it is not readable.');
    let at: string | null = null;
    try {
      at = await readlink(`/proc/self/fd/${fd}`);
    } catch {
      at = null;
    }
    if (at !== null) {
      if (at !== real || (at !== root && !at.startsWith(root + sep))) throw outside;
      if (at.slice(root.length).split(sep).some(isGit))
        throw new ToolRefusal('The .git directory is not readable.');
      return;
    }
    if (before.dev !== opened.dev || before.ino !== opened.ino) throw outside;
    if ((await realpath(real).catch(() => null)) !== real) throw outside;
  }

  async #readFile(args: Record<string, unknown>): Promise<string> {
    const root = await this.#root(args.repo);
    if (typeof args.path !== 'string' || args.path === '') throw new ToolRefusal('"path" must name a file.');
    const startLine = wholeNumber(args.startLine, 1, 'startLine');
    const lines = Math.min(wholeNumber(args.lines, DEFAULT_LINES, 'lines'), this.#limits.maxLines);
    const { real, shown } = await this.#inside(root, args.path);
    const info = await lstat(real);
    if (info.isDirectory()) throw new ToolRefusal('That is a directory, not a file: use list_files.');
    if (!info.isFile()) throw new ToolRefusal('That is not a file.');
    const read = await this.#text(root, real);
    // Named, never returned: bytes that are not text are of no use in a plan, and could be anything.
    if (read.binary)
      return `${shownName(shown)} is a binary file of ${read.size} bytes. Its contents are not shown.`;
    const all = read.text.split('\n');
    if (all.at(-1) === '') all.pop();
    if (startLine > Math.max(all.length, 1)) {
      throw new ToolRefusal(
        `The file has ${all.length} lines${read.whole ? '' : ' in the part that can be read'}.`,
      );
    }
    const chosen = all.slice(startLine - 1, startLine - 1 + lines);
    const out = chosen.map((line, i) => `${startLine + i}: ${shownLine(line, this.#limits.maxLineChars)}`);
    const last = startLine - 1 + chosen.length;
    const notes: string[] = [];
    if (last < all.length)
      notes.push(`(lines ${startLine} to ${last} of ${all.length}; ask for more with startLine)`);
    if (!read.whole) {
      notes.push(
        `(only the first ${this.#limits.maxFileBytes} bytes of this file can be read; it has ${read.size})`,
      );
    }
    return [...out, ...notes].join('\n') || '(the file is empty)';
  }
}

/** Refuses an argument the tool does not have: a model is told, not humoured. */
function only(given: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(given)) {
    if (!names.includes(key)) throw new ToolRefusal(`This tool takes only: ${names.join(', ')}.`);
    out[key] = given[key];
  }
  return out;
}

function wholeNumber(value: unknown, otherwise: number, name: string): number {
  if (value === undefined || value === null) return otherwise;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000_000) {
    throw new ToolRefusal(`"${name}" must be a whole number, 1 or more.`);
  }
  return value;
}

/** A file's name as it may be shown: a name can hold anything but "/" and NUL, line ends included. */
const shownName = (name: string): string =>
  name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?').slice(0, MAX_PATH_CHARS);

function shownLine(line: string, max: number): string {
  const plain = line.replace(/\r$/, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '?');
  return plain.length > max ? `${plain.slice(0, max)} (line cut)` : plain;
}

/** At most `max` bytes of text, cut at a line end where there is one, and said to be cut. */
function clip(text: string, max: number): string {
  if (Buffer.byteLength(text, 'utf8') <= max) return text;
  let cut = Buffer.from(text, 'utf8').subarray(0, max).toString('utf8');
  // The cut may have fallen inside a character.
  if (cut.endsWith('�')) cut = cut.slice(0, -1);
  const lineEnd = cut.lastIndexOf('\n');
  return `${lineEnd > 0 ? cut.slice(0, lineEnd) : cut}\n(cut: more than one answer may hold)`;
}
