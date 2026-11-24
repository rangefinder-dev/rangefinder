import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  opendir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, parse } from 'node:path';
import { cloneKey, cloneUrl, isRepoRef, type RepoId, type RepoPattern, repoAllowed } from './repo-id.js';

/**
 * The server's own copies of repos: shallow clones kept under one directory, made and refreshed by
 * running `git` as a child process.
 *
 * What holds whatever a repo contains and whoever asks:
 * - git is run with a fixed list of arguments and never through a shell. The only values that vary
 *   are the address and the ref, each built or checked here, each after `--`.
 * - the token is in git's environment and nowhere else: not in an argument, not in the address, not
 *   in any file. A credential helper, itself a fixed text, hands it to git only for the one host
 *   being cloned from, over https.
 * - no configuration but what is passed here is read, no hook runs, no filter runs, no submodule is
 *   fetched, no protocol but https is spoken, and no redirect is followed.
 */

export type CheckoutFailure =
  /** The repo is not one the allowed-repos patterns permit, or its ref is not a plain name. */
  | 'not_allowed'
  /** git could not clone it: not found, no access, the network, or the time limit. */
  | 'clone_failed'
  /** It is larger than the cap, or holds more files than are counted. The clone was removed. */
  | 'too_big'
  /** As many clones as may be kept are all in use by drafts now running. */
  | 'full'
  /** Whoever asked went away. */
  | 'cancelled'
  /** git is not installed, or the directory for clones cannot be used. */
  | 'unusable'
  /** The token is not one line of plain characters. */
  | 'bad_token';

/** A clone could not be had. `detail` is for the operator's log: short, and with the token removed. */
export class CheckoutError extends Error {
  readonly code: CheckoutFailure;
  readonly detail: string;
  constructor(code: CheckoutFailure, detail = '') {
    super(`checkout failed: ${code}`);
    this.name = 'CheckoutError';
    this.code = code;
    this.detail = detail;
  }
}

export interface CheckoutSpec {
  id: RepoId;
  /** A branch or tag. Left out, the remote's default branch. */
  ref?: string | undefined;
}

export interface CheckoutsOptions {
  /** Where clones live. Absolute; made when absent; never the root or the home directory. */
  dir: string;
  /** The repos that may be cloned. Checked again on every call, whatever the caller checked. */
  allowed: readonly RepoPattern[];
  /** The most clones kept on disk. When full, the least recently used that is not in use goes. */
  maxRepos: number;
  /** The most one clone may take on disk, its history and its files together. */
  maxRepoBytes: number;
  /** How long one git command may run. */
  gitTimeoutMs?: number;
  /** A clone older than this is refreshed before it is used. */
  refreshAfterMs?: number;
  /** The program to run. Tests pass a stand-in. */
  git?: string;
  /**
   * For tests only: where a clone address really is, as a file:// address of a bare repo on this
   * machine. Giving this is also what lets git speak the file protocol; without it, only https.
   */
  fileRemotes?: (url: string) => string;
  now?: () => number;
  /** The environment proxies and certificates are taken from. Nothing else in it reaches git. */
  env?: Record<string, string | undefined>;
}

export interface CheckoutLease {
  /** The checked-out files. Not changed, and not removed, until `release` is called. */
  dir: string;
  /** When the files were last fetched, in milliseconds since the epoch. */
  fetchedAt: number;
  /** "kept": a refresh was tried and failed, so the files are as old as `fetchedAt` says. */
  how: 'cloned' | 'refreshed' | 'fresh' | 'kept';
  /** Call when done reading: until then the clone is not removed to make room. */
  release(): void;
}

const DEFAULT_GIT_TIMEOUT_MS = 120_000;
const DEFAULT_REFRESH_AFTER_MS = 5 * 60_000;
/** More files than this and a repo is "too big" whatever its bytes: counting must end. */
export const MAX_REPO_ENTRIES = 200_000;
const MAX_STDERR_BYTES = 16_000;
/** How often the size of what git is writing is looked at. A fetch can pass the cap by what arrives in between. */
const WATCH_EVERY_MS = 100;
const TOKEN = /^[\x21-\x7e]{1,4096}$/;

/**
 * Hands git the token, and only when git asks for the host being cloned from, over https. A fixed
 * text: the token, the user name and the host reach it through the environment. git runs it with
 * "get" and what it wants credentials for on standard input.
 */
export const CREDENTIAL_HELPER =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text, not a template
  '!f() { test "$1" = get || return 0; h=; p=; while IFS= read -r l; do case "$l" in host=*) h=${l#host=};; protocol=*) p=${l#protocol=};; esac; done; test "$p" = https && test -n "$RANGEFINDER_GIT_TOKEN" && test "$h" = "$RANGEFINDER_GIT_HOST" && printf \'username=%s\\npassword=%s\\n\' "$RANGEFINDER_GIT_USER" "$RANGEFINDER_GIT_TOKEN"; return 0; }; f';

/** Passed to every git command, before the command's own name. */
function hardening(allowFile: boolean): string[] {
  const settings = [
    'protocol.allow=never',
    'protocol.https.allow=always',
    ...(allowFile ? ['protocol.file.allow=always'] : []),
    'core.hooksPath=/dev/null',
    'core.symlinks=false',
    'core.fsmonitor=false',
    'core.askPass=',
    'core.protectHFS=true',
    'core.protectNTFS=true',
    'fetch.fsckObjects=true',
    'transfer.fsckObjects=true',
    'fetch.recurseSubmodules=false',
    'submodule.recurse=false',
    'http.followRedirects=false',
    // A filter needs a command from configuration, and none is read; these say so of the one
    // filter a system-wide install would add.
    'filter.lfs.smudge=',
    'filter.lfs.process=',
    'filter.lfs.required=false',
    'gc.auto=0',
    'maintenance.auto=false',
    'advice.detachedHead=false',
    // An empty value forgets every helper named before it; then the one helper there is.
    'credential.helper=',
    `credential.helper=${CREDENTIAL_HELPER}`,
  ];
  return settings.flatMap((setting) => ['-c', setting]);
}

const PASSED_ON = [
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSL_CAINFO',
];

interface Meta {
  key: string;
  fetchedAt: number;
  usedAt: number;
  /** The directory, inside the clone's slot, that holds the files now. */
  tree: string;
}
const TREE_NAME = /^t-[0-9a-f]{12}$/;

interface Ran {
  how: 'ok' | 'exit' | 'timeout' | 'cancelled' | 'not_started' | 'too_big';
  stderr: string;
}

/** How big a directory is, counted no further than it takes to know it is over a limit. */
export async function dirSize(
  dir: string,
  maxBytes: number,
  maxEntries = MAX_REPO_ENTRIES,
): Promise<{ bytes: number; entries: number; over: boolean }> {
  let bytes = 0;
  let entries = 0;
  const todo = [dir];
  while (todo.length > 0) {
    const at = todo.pop() as string;
    let handle: Awaited<ReturnType<typeof opendir>>;
    try {
      handle = await opendir(at);
    } catch {
      continue;
    }
    for await (const entry of handle) {
      entries += 1;
      const path = join(at, entry.name);
      if (entry.isDirectory()) todo.push(path);
      else {
        // Never followed: a link counts as itself.
        bytes += await lstat(path).then(
          (info) => info.size,
          () => 0,
        );
      }
      // Leaving the loop closes the directory.
      if (bytes > maxBytes || entries > maxEntries) return { bytes, entries, over: true };
    }
  }
  return { bytes, entries, over: false };
}

export class Checkouts {
  readonly #options: CheckoutsOptions;
  readonly #now: () => number;
  /** The last operation on each clone: the next waits for it, so there is one at a time per repo. */
  readonly #queue = new Map<string, Promise<unknown>>();
  /** How many askers hold each clone now, waiting for it or reading it: such a clone is never removed to make room. */
  readonly #inUse = new Map<string, number>();
  /** How many leases are out on each tree, by its directory. A leased tree is never changed or removed. */
  readonly #leases = new Map<string, number>();
  /** Trees that have been superseded or condemned while leased: each goes when its last lease is released. */
  readonly #doomed = new Set<string>();
  /** Making room, one repo at a time across all repos, so that the count of clones is exact. */
  #room: Promise<unknown> = Promise.resolve();
  /** Removals under way, for `settled`. */
  readonly #removals = new Set<Promise<unknown>>();
  #prepared: Promise<void> | null = null;

  constructor(options: CheckoutsOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The directory a clone is kept in: a hash of its key, never the name itself. */
  static dirName(key: string): string {
    return createHash('sha256').update(key).digest('hex').slice(0, 32);
  }

  #home(): string {
    return join(this.#options.dir, 'home');
  }
  #repos(): string {
    return join(this.#options.dir, 'repos');
  }
  #slot(key: string): string {
    return join(this.#repos(), Checkouts.dirName(key));
  }

  /** Makes the directories, each for this user alone, and refuses a place that is far more than a place for clones. */
  async #prepare(): Promise<void> {
    const { dir } = this.#options;
    try {
      if (!isAbsolute(dir)) throw new Error('not absolute');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if ((await lstat(dir)).isSymbolicLink()) throw new Error('a link');
      const real = await realpath(dir);
      const home = await realpath(homedir()).catch(() => null);
      if (parse(real).root === real || real === home) throw new Error('root or home');
      for (const made of [this.#home(), this.#repos()]) {
        await mkdir(made, { recursive: true, mode: 0o700 });
        await chmod(made, 0o700);
      }
    } catch {
      throw new CheckoutError('unusable', 'the directory for clones cannot be used');
    }
  }

  #ready(): Promise<void> {
    this.#prepared ??= this.#prepare().catch((error) => {
      this.#prepared = null;
      throw error;
    });
    return this.#prepared;
  }

  /** The record of a clone, provided the tree it names is there. */
  async #meta(key: string): Promise<Meta | null> {
    try {
      const slot = this.#slot(key);
      const read: unknown = JSON.parse(await readFile(join(slot, 'meta.json'), 'utf8'));
      const meta = read as Partial<Meta> | null;
      if (
        meta === null ||
        typeof meta !== 'object' ||
        meta.key !== key ||
        typeof meta.fetchedAt !== 'number' ||
        !Number.isFinite(meta.fetchedAt) ||
        typeof meta.tree !== 'string' ||
        !TREE_NAME.test(meta.tree)
      ) {
        return null;
      }
      if (!(await lstat(join(slot, meta.tree))).isDirectory()) return null;
      return {
        key,
        fetchedAt: meta.fetchedAt,
        usedAt: typeof meta.usedAt === 'number' ? meta.usedAt : 0,
        tree: meta.tree,
      };
    } catch {
      return null;
    }
  }

  async #writeMeta(key: string, meta: Meta): Promise<void> {
    const slot = this.#slot(key);
    const tmp = join(slot, `meta.${randomBytes(6).toString('hex')}.tmp`);
    await writeFile(tmp, JSON.stringify(meta), { mode: 0o600 });
    await rename(tmp, join(slot, 'meta.json'));
  }

  /** When the clone of this repo was last fetched, or null when there is none. Runs nothing. */
  async fetchedAt(spec: CheckoutSpec): Promise<number | null> {
    if (!this.#permitted(spec)) return null;
    return (await this.#meta(cloneKey(spec.id, spec.ref)))?.fetchedAt ?? null;
  }

  #permitted(spec: CheckoutSpec): boolean {
    return repoAllowed(spec.id, this.#options.allowed) && (spec.ref === undefined || isRepoRef(spec.ref));
  }

  /** Resolves once every removal begun so far has finished. For tests, and for a tidy shutdown. */
  async settled(): Promise<void> {
    while (this.#removals.size > 0) await Promise.allSettled([...this.#removals]);
  }

  #remove(path: string): void {
    const going = rm(path, { recursive: true, force: true })
      .catch(() => undefined)
      .finally(() => this.#removals.delete(going));
    this.#removals.add(going);
  }

  /** A tree that is no longer the clone: removed now when nobody reads it, and otherwise when its last reader has done. */
  async #retire(tree: string): Promise<void> {
    if ((this.#leases.get(tree) ?? 0) > 0) this.#doomed.add(tree);
    else await rm(tree, { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * The clone of a repo, made if there is none and refreshed if it is old. A refresh that fails to
   * fetch keeps the files there were. The tree a lease names is never changed while the lease is
   * held: a refresh makes a new tree beside it, and the old one goes when its last lease is released.
   */
  async ensure(
    spec: CheckoutSpec,
    token: string | undefined,
    options: {
      signal?: AbortSignal | undefined;
      /** Fetch again even when the clone is not old yet: for a test of whether the repo can be reached. */
      refresh?: boolean;
    } = {},
  ): Promise<CheckoutLease> {
    // Here as well as wherever the caller looked: nothing is cloned that the patterns do not allow.
    if (!this.#permitted(spec)) throw new CheckoutError('not_allowed');
    const secret = token?.trim();
    if (secret !== undefined && !TOKEN.test(secret)) throw new CheckoutError('bad_token');
    const key = cloneKey(spec.id, spec.ref);
    // Held from now, so that making room for another repo cannot remove this one while it waits.
    this.#inUse.set(key, (this.#inUse.get(key) ?? 0) + 1);
    const letGo = () => {
      const left = (this.#inUse.get(key) ?? 1) - 1;
      if (left <= 0) this.#inUse.delete(key);
      else this.#inUse.set(key, left);
    };
    const before = this.#queue.get(key) ?? Promise.resolve();
    const run = async () => {
      const got = await this.#ensure(key, spec, secret, options.signal, options.refresh === true);
      // Before anything else can run for this repo: the tree is leased from the moment it is given.
      this.#leases.set(got.dir, (this.#leases.get(got.dir) ?? 0) + 1);
      return got;
    };
    const work = before.then(run, run);
    this.#queue.set(
      key,
      work.catch(() => undefined),
    );
    let got: Omit<CheckoutLease, 'release'>;
    try {
      got = await work;
    } catch (error) {
      letGo();
      throw error;
    }
    let released = false;
    return {
      ...got,
      release: () => {
        if (released) return;
        released = true;
        letGo();
        const left = (this.#leases.get(got.dir) ?? 1) - 1;
        if (left > 0) this.#leases.set(got.dir, left);
        else {
          this.#leases.delete(got.dir);
          if (this.#doomed.delete(got.dir)) this.#remove(got.dir);
        }
      },
    };
  }

  async #ensure(
    key: string,
    spec: CheckoutSpec,
    token: string | undefined,
    signal: AbortSignal | undefined,
    refresh: boolean,
  ): Promise<Omit<CheckoutLease, 'release'>> {
    if (signal?.aborted) throw new CheckoutError('cancelled');
    await this.#ready();
    const slot = this.#slot(key);
    const url = cloneUrl(spec.id);
    const host = new URL(url).hostname;
    const now = this.#now();
    let meta = await this.#meta(key);
    await this.#sweep(slot, meta?.tree);

    if (meta !== null) {
      const tree = join(slot, meta.tree);
      // A tree with git's lock left in it, or with no repo in it, was left half done by something
      // that died. It is not read and not mended: it is dropped, and the repo cloned afresh.
      if (await this.#wedged(tree)) {
        await rm(join(slot, 'meta.json'), { force: true });
        await this.#retire(tree);
        meta = null;
      }
    }
    if (meta !== null) {
      const tree = join(slot, meta.tree);
      const current = meta;
      const touch = () => this.#writeMeta(key, { ...current, usedAt: now }).catch(() => undefined);
      if (!refresh && now - meta.fetchedAt < (this.#options.refreshAfterMs ?? DEFAULT_REFRESH_AFTER_MS)) {
        await touch();
        return { dir: tree, fetchedAt: meta.fetchedAt, how: 'fresh' };
      }
      // Into a new tree beside the old one, which is not touched: whoever is reading it reads on.
      const made = await this.#cloneInto(slot, url, host, spec.ref, token, signal);
      if (made.ok) {
        await this.#writeMeta(key, { key, fetchedAt: now, usedAt: now, tree: made.name });
        await this.#retire(tree);
        return { dir: join(slot, made.name), fetchedAt: now, how: 'refreshed' };
      }
      if (made.ran.how === 'too_big') {
        // The repo has outgrown the cap: there is no clone of it any more. Its old tree goes now,
        // or when whoever is reading it has done.
        await rm(join(slot, 'meta.json'), { force: true });
        await this.#retire(tree);
        // The slot too, when nothing is left in it.
        await rmdir(slot).catch(() => undefined);
        throw new CheckoutError('too_big');
      }
      if (made.stage !== 'fetch' || made.ran.how === 'cancelled') throw this.#failure(made.ran, token);
      // Only this: the fetch failed, and the tree there was is whole, since nothing wrote to it.
      await touch();
      return { dir: tree, fetchedAt: meta.fetchedAt, how: 'kept' };
    }

    await this.#makeRoom(key, slot);
    const made = await this.#cloneInto(slot, url, host, spec.ref, token, signal);
    if (!made.ok) {
      // Only when nothing is left in it: a condemned tree someone still reads may be.
      await rmdir(slot).catch(() => undefined);
      throw this.#failure(made.ran, token);
    }
    try {
      await this.#writeMeta(key, { key, fetchedAt: now, usedAt: now, tree: made.name });
    } catch {
      await rm(join(slot, made.name), { recursive: true, force: true }).catch(() => undefined);
      throw new CheckoutError('unusable', 'the directory for clones cannot be written to');
    }
    return { dir: join(slot, made.name), fetchedAt: now, how: 'cloned' };
  }

  /** Whether a tree was left half done: git's own lock is in it, or its repo is not. */
  async #wedged(tree: string): Promise<boolean> {
    const there = (path: string) =>
      lstat(path).then(
        () => true,
        () => false,
      );
    return (await there(join(tree, '.git', 'index.lock'))) || !(await there(join(tree, '.git', 'HEAD')));
  }

  /** Removes trees in a slot that are neither the clone nor leased: what a crash mid-clone leaves behind. */
  async #sweep(slot: string, current: string | undefined): Promise<void> {
    let names: string[];
    try {
      names = await readdir(slot);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === current || name === 'meta.json') continue;
      const path = join(slot, name);
      if ((this.#leases.get(path) ?? 0) > 0) continue;
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * A whole new shallow clone in a new directory of the slot. Nothing that exists is written to.
   * A reset that fails or is killed leaves a tree that cannot be trusted: it is dropped and the
   * clone made once more from nothing; a fetch that fails is simply reported.
   */
  async #cloneInto(
    slot: string,
    url: string,
    host: string,
    ref: string | undefined,
    token: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ ok: true; name: string } | { ok: false; stage: 'init' | 'fetch' | 'reset'; ran: Ran }> {
    const remote = this.#options.fileRemotes ? this.#options.fileRemotes(url) : url;
    for (let attempt = 1; ; attempt += 1) {
      const name = `t-${randomBytes(6).toString('hex')}`;
      const tree = join(slot, name);
      const fail = async (stage: 'init' | 'fetch' | 'reset', ran: Ran) => {
        await rm(tree, { recursive: true, force: true }).catch(() => undefined);
        return { ok: false as const, stage, ran };
      };
      const init = await this.#git(['init', '--quiet', '--template=', '--', tree], {
        cwd: slot,
        host,
        token: undefined,
        signal,
      });
      if (init.how !== 'ok') return fail('init', init);
      const inRepo = { cwd: tree, host, signal, repo: tree, watch: tree };
      const fetched = await this.#git(
        [
          'fetch',
          '--quiet',
          '--depth=1',
          '--no-tags',
          '--no-recurse-submodules',
          '--',
          remote,
          ref ?? 'HEAD',
        ],
        { ...inRepo, token },
      );
      if (fetched.how !== 'ok') return fail('fetch', fetched);
      // The token is not needed to write files out, so it is not given.
      const reset = await this.#git(
        ['reset', '--hard', '--quiet', '--no-recurse-submodules', 'FETCH_HEAD', '--'],
        { ...inRepo, token: undefined },
      );
      if (reset.how === 'ok') {
        const size = await dirSize(tree, this.#options.maxRepoBytes);
        if (size.over) return fail('reset', { how: 'too_big', stderr: '' });
        if (await this.#wedged(tree)) return fail('reset', { how: 'exit', stderr: '' });
        return { ok: true, name };
      }
      const failed = await fail('reset', reset);
      // Once more from nothing, unless it was stopped on purpose or for its size.
      if (
        attempt >= 2 ||
        reset.how === 'cancelled' ||
        reset.how === 'too_big' ||
        reset.how === 'not_started'
      ) {
        return failed;
      }
    }
  }

  #failure(ran: Ran, token: string | undefined): CheckoutError {
    // git's own words are for the operator alone, and never with the token in them: neither the
    // whole of a "name:token" secret nor its token part on its own.
    const secrets = token === undefined ? [] : [token, /^[^:]{1,100}:(.+)$/.exec(token)?.[1] ?? token];
    const without = (text: string) =>
      secrets.reduce((kept, secret) => kept.split(secret).join('[removed]'), text);
    const said = without(ran.stderr)
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
      .trim();
    // Again after the line is made: taking characters out can bring the halves of a secret together.
    const detail = without(said).slice(0, 300);
    switch (ran.how) {
      case 'too_big':
        return new CheckoutError('too_big');
      case 'cancelled':
        return new CheckoutError('cancelled');
      case 'not_started':
        return new CheckoutError('unusable', 'git could not be started: is it installed?');
      case 'timeout':
        return new CheckoutError('clone_failed', 'git did not finish within the time limit');
      default:
        return new CheckoutError('clone_failed', detail);
    }
  }

  /**
   * Makes the slot for a new clone, first removing the least recently used clones that nobody
   * holds until there is room. One at a time across every repo: two new repos arriving together
   * each see the other's slot, so the number of clones never passes the limit.
   */
  #makeRoom(forKey: string, slot: string): Promise<void> {
    const work = this.#room.then(
      () => this.#makeRoomNow(forKey, slot),
      () => this.#makeRoomNow(forKey, slot),
    );
    this.#room = work.catch(() => undefined);
    return work;
  }

  async #makeRoomNow(forKey: string, slot: string): Promise<void> {
    let names: string[];
    try {
      names = (await readdir(this.#repos())).filter((name) => /^[0-9a-f]{32}$/.test(name));
    } catch {
      throw new CheckoutError('unusable', 'the directory for clones cannot be read');
    }
    const mine = Checkouts.dirName(forKey);
    const held = new Set([...this.#inUse.keys()].map((key) => Checkouts.dirName(key)));
    const others: { name: string; usedAt: number; free: boolean }[] = [];
    for (const name of names) {
      if (name === mine) continue;
      let usedAt = 0;
      try {
        const meta = JSON.parse(
          await readFile(join(this.#repos(), name, 'meta.json'), 'utf8'),
        ) as Partial<Meta>;
        if (typeof meta.usedAt === 'number') usedAt = meta.usedAt;
      } catch {
        // No readable record: a clone that was never finished. First to go.
      }
      others.push({ name, usedAt, free: !held.has(name) });
    }
    others.sort((a, b) => a.usedAt - b.usedAt);
    let count = others.length;
    for (const other of others) {
      if (count < this.#options.maxRepos) break;
      if (!other.free) continue;
      await rm(join(this.#repos(), other.name), { recursive: true, force: true });
      count -= 1;
    }
    if (count >= this.#options.maxRepos) throw new CheckoutError('full');
    try {
      // Made here, inside the one-at-a-time step: the next repo to ask counts this one.
      await mkdir(slot, { recursive: true, mode: 0o700 });
    } catch {
      throw new CheckoutError('unusable', 'the directory for clones cannot be written to');
    }
  }

  /** How many clones are on disk now. */
  async count(): Promise<number> {
    try {
      return (await readdir(this.#repos())).filter((name) => /^[0-9a-f]{32}$/.test(name)).length;
    } catch {
      return 0;
    }
  }

  /** One git command: fixed arguments, a made-up environment, a time limit, and a watch on the size of what it writes. */
  #git(
    args: readonly string[],
    run: {
      cwd: string;
      host: string;
      token: string | undefined;
      signal: AbortSignal | undefined;
      /** The repo the command works in. Named outright, so git never goes looking for one. */
      repo?: string;
      /** The directory whose size is watched while the command runs. */
      watch?: string;
    },
  ): Promise<Ran> {
    const from = this.#options.env ?? process.env;
    const env: Record<string, string> = {
      PATH: from.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: this.#home(),
      LANG: 'C',
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_CEILING_DIRECTORIES: this.#options.dir,
      RANGEFINDER_GIT_HOST: run.host,
    };
    for (const name of PASSED_ON) {
      const value = from[name];
      if (value) env[name] = value;
    }
    if (run.repo !== undefined) {
      env.GIT_DIR = join(run.repo, '.git');
      env.GIT_WORK_TREE = run.repo;
    }
    if (run.token !== undefined) {
      // "name:token" is a user name and its token, for hosts whose tokens have one; otherwise the
      // user name is one every large host takes with a token.
      const named = /^([^:]{1,100}):(.+)$/.exec(run.token);
      env.RANGEFINDER_GIT_USER = named?.[1] ?? 'x-access-token';
      env.RANGEFINDER_GIT_TOKEN = named?.[2] ?? run.token;
    }
    const argv = [...hardening(this.#options.fileRemotes !== undefined), ...args];
    const timeoutMs = this.#options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
    const { maxRepoBytes } = this.#options;

    return new Promise<Ran>((resolve) => {
      if (run.signal?.aborted) {
        resolve({ how: 'cancelled', stderr: '' });
        return;
      }
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(this.#options.git ?? 'git', argv, {
          cwd: run.cwd,
          env,
          shell: false,
          // Its own process group, so that the helper programs git starts are stopped with it.
          detached: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch {
        resolve({ how: 'not_started', stderr: '' });
        return;
      }
      let why: Ran['how'] | null = null;
      let stderr = '';
      let done = false;
      const kill = (reason: Ran['how']) => {
        if (done || why !== null) return;
        why = reason;
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };
      const timer = setTimeout(() => kill('timeout'), timeoutMs);
      const onAbort = () => kill('cancelled');
      run.signal?.addEventListener('abort', onAbort, { once: true });
      let watching = false;
      const watcher =
        run.watch === undefined
          ? undefined
          : setInterval(() => {
              if (watching || done) return;
              watching = true;
              void dirSize(run.watch as string, maxRepoBytes)
                .then((size) => {
                  if (size.over) kill('too_big');
                })
                .finally(() => {
                  watching = false;
                });
            }, WATCH_EVERY_MS);
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES);
      });
      const finish = (how: Ran['how']) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (watcher) clearInterval(watcher);
        run.signal?.removeEventListener('abort', onAbort);
        resolve({ how: why ?? how, stderr });
      };
      child.on('error', () => finish('not_started'));
      child.on('close', (code) => finish(code === 0 ? 'ok' : 'exit'));
    });
  }
}
