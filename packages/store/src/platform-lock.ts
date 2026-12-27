import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';

/**
 * A lock file beside the platform store, so that a second server on the same store refuses to
 * start. The budgets, the rate limiters and the tenant runtimes live in the process: two servers on
 * one store would each count on their own, and each would run every tenant's scheduled work. This
 * is a guard against a mistake (a second copy started by hand, a deploy that overlaps the old one),
 * not a distributed lock: it is made for one machine and one disk.
 *
 * The lock names the process, the machine and a random token. It is old (and is taken over) when
 * it names this very process (a restart in the same container gets the same process number), when
 * it names another machine (a new container: the old one is gone), or when its process is no
 * longer running. A lock that cannot be read is taken over once it is ten seconds old.
 */

export class StoreLockedError extends Error {
  constructor(
    message: string,
    readonly lockPath: string,
  ) {
    super(message);
    this.name = 'StoreLockedError';
  }
}

export interface StoreLock {
  /** Removes the lock if it is still this process's own. Safe to call twice. */
  release(): void;
}

export interface StoreLockOptions {
  pid?: number;
  hostname?: string;
  /** Whether a process is running. For tests; default asks the operating system. */
  isAlive?: (pid: number) => boolean;
  now?: () => number;
}

const UNREADABLE_GRACE_MS = 10_000;
/** The most a process number can be on any system we run on (Linux's own ceiling, 2^22). */
const MAX_PID = 4_194_304;

const defaultAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No permission means it exists, and belongs to someone else.
    return (error as { code?: string }).code === 'EPERM';
  }
};

type Held = { pid: number; host: string; token: string };

function readHeld(path: string): Held | 'unreadable' | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const found = JSON.parse(text) as Partial<Held>;
    // A process number is a positive whole number: 0 and -1 mean "every process" to kill(), so a
    // lock naming one would always look alive.
    if (
      typeof found.pid === 'number' &&
      Number.isSafeInteger(found.pid) &&
      found.pid > 0 &&
      found.pid <= MAX_PID &&
      typeof found.host === 'string' &&
      typeof found.token === 'string'
    ) {
      return { pid: found.pid, host: found.host, token: found.token };
    }
  } catch {
    // Falls through.
  }
  return 'unreadable';
}

/**
 * Takes the lock for the platform store at `storePath` (`<storePath>.lock`), or throws
 * `StoreLockedError` in plain words. The lock is released on `release()` and when the process exits
 * by itself; a process that is killed leaves a lock that the next start sees is old.
 */
export function acquireStoreLock(storePath: string, options: StoreLockOptions = {}): StoreLock {
  const path = `${storePath}.lock`;
  const pid = options.pid ?? process.pid;
  const host = options.hostname ?? osHostname();
  const alive = options.isAlive ?? defaultAlive;
  const now = options.now ?? Date.now;
  const token = randomBytes(12).toString('hex');
  const mine = JSON.stringify({ pid, host, token, at: new Date(now()).toISOString() });

  const tryCreate = (): boolean => {
    try {
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, mine);
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') return false;
      throw new StoreLockedError('The lock file beside the platform store could not be written.', path);
    }
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (tryCreate()) break;
    // Something that is not a plain file (a link) is never a lock, and is not read through.
    let notAFile = false;
    try {
      notAFile = !lstatSync(path).isFile();
    } catch {
      // Gone since we looked: read below says so.
    }
    const held = notAFile ? 'unreadable' : readHeld(path);
    let stale: boolean;
    if (notAFile) stale = true;
    else if (held === null)
      stale = true; // gone since we looked: try again
    else if (held === 'unreadable') {
      try {
        stale = now() - lstatSync(path).mtimeMs > UNREADABLE_GRACE_MS;
      } catch {
        stale = true;
      }
    } else stale = held.pid === pid || held.host !== host || !alive(held.pid);
    if (!stale) {
      throw new StoreLockedError(
        `Another Rangefinder process (process ${held === 'unreadable' || held === null ? 'unknown' : held.pid}) is using this platform store. Two processes on one platform store are not supported: each would count its own budgets and run every tenant's scheduled work. Stop the other process first. If you are sure none is running, remove ${path}.`,
        path,
      );
    }
    try {
      unlinkSync(path);
    } catch {
      // Someone else removed it first; the next round decides.
    }
    if (attempt === 2) {
      throw new StoreLockedError('The lock file beside the platform store could not be taken.', path);
    }
  }

  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    process.removeListener('exit', release);
    const held = readHeld(path);
    if (held !== null && held !== 'unreadable' && held.token !== token) return;
    try {
      unlinkSync(path);
    } catch {
      // Already gone.
    }
  };
  process.once('exit', release);
  return { release };
}
