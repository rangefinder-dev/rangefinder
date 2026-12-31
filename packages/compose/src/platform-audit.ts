import {
  appendFileSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { z } from 'zod';
import { ConfigError } from './config.js';
import { TENANT_ID } from './tenant.js';

/**
 * The platform's own audit log: acts on tenants (created, suspended, host changed) and on the
 * platform (an admin signed in), and who did them. It is separate from each tenant's own history
 * and holds nothing of any tenant's work: no slice, setting value or secret. An entry names the
 * tenant by id and carries only short plain facts.
 */

const MAX_TEXT = 200;
const MAX_DETAIL_KEYS = 10;
/** Most entries one `list` call returns. */
export const PLATFORM_AUDIT_MAX_LISTED = 500;
/** Entries an in-memory log keeps; the oldest go first. */
export const PLATFORM_AUDIT_MEMORY_LIMIT = 5000;
/** Entries in one page of the log, at most; a page asked for with more is cut to this. */
export const PLATFORM_AUDIT_MAX_PAGE = 200;
export const PLATFORM_AUDIT_DEFAULT_PAGE = 50;
/** How long entries are kept unless the platform file says otherwise. 0 keeps them for ever. */
export const PLATFORM_AUDIT_DEFAULT_RETENTION_DAYS = 365;
/** A line longer than this in the file is not an entry (an entry is a few hundred bytes); it is skipped, never held. */
const MAX_LINE_BYTES = 64 * 1024;
const READ_CHUNK = 64 * 1024;
const DAY_MS = 86_400_000;

/** What can be done, fixed, so that the log can be read and filtered by a machine. */
export const PLATFORM_AUDIT_ACTIONS = [
  'tenant.created',
  'tenant.renamed',
  'tenant.suspended',
  'tenant.resumed',
  'tenant.deleted',
  'tenant.restored',
  'tenant.purged',
  'tenant.hosts-changed',
  'tenant.config-changed',
  'tenant.admins-changed',
  'tenant.imported',
  'tenant.key-rotated',
  'tenant.limits-changed',
  'signup.requested',
  'signup.created',
  'signup.approved',
  'signup.rejected',
  'signup.expired',
  'tenant.settings-saved',
  'tenant.settings-reverted',
  'platform.signed-in',
  'platform.key-rotated',
  'telemetry.exporter-set',
  'telemetry.exporter-changed',
  'telemetry.exporter-removed',
  'telemetry.exporter-suspended',
  'telemetry.exporter-resumed',
] as const;
export type PlatformAuditAction = (typeof PLATFORM_AUDIT_ACTIONS)[number];

/** Short single-line text. A value a person typed is cut, never trusted to be small. */
const Text = z
  .string()
  .transform((value) => {
    // Control characters (a new line would break a line-based file) become spaces.
    const plain = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return plain.length <= MAX_TEXT ? plain : `${plain.slice(0, MAX_TEXT - 1)}…`;
  })
  .pipe(z.string().min(1));

const Detail = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,30}$/), z.union([Text, z.number(), z.boolean()]))
  .refine((detail) => Object.keys(detail).length <= MAX_DETAIL_KEYS, 'too many detail keys');

export const PlatformAuditInputSchema = z.strictObject({
  /** The platform admin who did it, as their sign-in named them. */
  by: z.strictObject({ name: Text, email: Text }),
  action: z.enum(PLATFORM_AUDIT_ACTIONS),
  /** The tenant acted on, or null for an act on the platform itself. */
  tenant: z.string().regex(TENANT_ID).nullable().default(null),
  /** Counts, ids and short words only. Never a setting value, a secret or anything of a tenant's work. */
  detail: Detail.default({}),
});
export type PlatformAuditInput = z.input<typeof PlatformAuditInputSchema>;

export interface PlatformAuditEntry extends z.output<typeof PlatformAuditInputSchema> {
  id: number;
  /** ISO 8601, UTC. */
  at: string;
}

export interface PlatformAuditQuery {
  tenant?: string;
  action?: PlatformAuditAction;
  /** Newest first; at most `PLATFORM_AUDIT_MAX_LISTED`. Default 100. */
  limit?: number;
  /** Only entries older than this one (an `id` from an earlier page). */
  before?: number;
}

/** One page of the log, newest first. `nextCursor` is the `before` that asks for the page after it, or null at the end. */
export interface PlatformAuditPage {
  entries: PlatformAuditEntry[];
  nextCursor: number | null;
}

export interface PlatformAuditStats {
  entries: number;
  /** Size of the file, or null for a log kept in memory. */
  bytes: number | null;
  oldestAt: string | null;
  newestAt: string | null;
  /** How many days entries are kept; 0 is for ever. */
  retentionDays: number;
}

export interface PlatformAuditLog {
  /** Records one act. Throws `ConfigError` for an entry that does not fit; never records a partial one. */
  record(input: PlatformAuditInput): Promise<PlatformAuditEntry>;
  /** Newest first. */
  list(query?: PlatformAuditQuery): Promise<PlatformAuditEntry[]>;
}

/** A log that can also be read a page at a time, streamed out whole, measured and pruned. */
export interface PlatformAuditStore extends PlatformAuditLog {
  /** Newest first, at most `PLATFORM_AUDIT_MAX_PAGE` entries, from after the `before` cursor. Holds one page in memory, however long the log. */
  page(query?: PlatformAuditQuery): Promise<PlatformAuditPage>;
  /** Every entry that matches, oldest first, one at a time (`limit` and `before` are ignored). Nothing is held but the entry in hand. */
  export(query?: Pick<PlatformAuditQuery, 'tenant' | 'action'>): AsyncGenerator<PlatformAuditEntry>;
  stats(): Promise<PlatformAuditStats>;
  /** Removes entries older than the retention; does nothing when retention is 0. Entry numbers never repeat. */
  prune(): Promise<{ removed: number }>;
}

/** Whether a log is a `PlatformAuditStore` (a stand-in for one in a test may only list and record). */
export const isAuditStore = (log: PlatformAuditLog): log is PlatformAuditStore =>
  typeof (log as Partial<PlatformAuditStore>).page === 'function';

function parseInput(input: PlatformAuditInput): z.output<typeof PlatformAuditInputSchema> {
  const parsed = PlatformAuditInputSchema.safeParse(input);
  if (!parsed.success) throw new ConfigError('That is not a platform audit entry.');
  return parsed.data;
}

const matches = (entry: PlatformAuditEntry, query: PlatformAuditQuery): boolean =>
  (query.tenant === undefined || entry.tenant === query.tenant) &&
  (query.action === undefined || entry.action === query.action) &&
  (query.before === undefined || entry.id < query.before);

/** The matching entries from a stream in file order (oldest first), newest `limit` kept, returned newest first. */
function newestFirst(
  all: Iterable<PlatformAuditEntry>,
  query: PlatformAuditQuery,
  limit: number,
): PlatformAuditEntry[] {
  const kept: PlatformAuditEntry[] = [];
  for (const entry of all) {
    if (!matches(entry, query)) continue;
    kept.push(entry);
    if (kept.length > limit) kept.shift();
  }
  return kept.reverse();
}

const clampLimit = (value: number | undefined, fallback: number, max: number): number =>
  Math.min(max, Math.max(1, Math.floor(Number.isFinite(value) ? (value as number) : fallback)));

function pageFrom(all: Iterable<PlatformAuditEntry>, query: PlatformAuditQuery): PlatformAuditPage {
  const limit = clampLimit(query.limit, PLATFORM_AUDIT_DEFAULT_PAGE, PLATFORM_AUDIT_MAX_PAGE);
  const found = newestFirst(all, query, limit + 1);
  const more = found.length > limit;
  const entries = more ? found.slice(0, limit) : found;
  const last = entries[entries.length - 1];
  return { entries, nextCursor: more && last ? last.id : null };
}

const retentionOf = (days: number | undefined): number => {
  const given = days ?? PLATFORM_AUDIT_DEFAULT_RETENTION_DAYS;
  return Number.isFinite(given) && given > 0 ? Math.floor(given) : 0;
};

/** Yields after each batch so that a long export does not hold up the event loop. */
async function* pace<T>(items: Iterable<T>, every = 500): AsyncGenerator<T> {
  let n = 0;
  for (const item of items) {
    yield item;
    n += 1;
    if (n % every === 0) await yieldToLoop();
  }
}

/** Kept in memory: for tests, and for a platform that has no file yet. Lost on restart. */
export class InMemoryPlatformAuditLog implements PlatformAuditStore {
  readonly #entries: PlatformAuditEntry[] = [];
  readonly #retentionDays: number;
  #next = 1;
  constructor(
    private readonly now: () => Date = () => new Date(),
    options: { retentionDays?: number } = {},
  ) {
    this.#retentionDays = retentionOf(options.retentionDays);
  }

  async record(input: PlatformAuditInput): Promise<PlatformAuditEntry> {
    const entry: PlatformAuditEntry = { ...parseInput(input), id: this.#next, at: this.now().toISOString() };
    this.#next += 1;
    this.#entries.push(entry);
    if (this.#entries.length > PLATFORM_AUDIT_MEMORY_LIMIT) this.#entries.shift();
    return entry;
  }

  async list(query: PlatformAuditQuery = {}): Promise<PlatformAuditEntry[]> {
    return newestFirst(this.#entries, query, clampLimit(query.limit, 100, PLATFORM_AUDIT_MAX_LISTED));
  }

  async page(query: PlatformAuditQuery = {}): Promise<PlatformAuditPage> {
    return pageFrom(this.#entries, query);
  }

  async *export(
    query: Pick<PlatformAuditQuery, 'tenant' | 'action'> = {},
  ): AsyncGenerator<PlatformAuditEntry> {
    for await (const entry of pace([...this.#entries])) if (matches(entry, query)) yield entry;
  }

  async stats(): Promise<PlatformAuditStats> {
    return {
      entries: this.#entries.length,
      bytes: null,
      oldestAt: this.#entries[0]?.at ?? null,
      newestAt: this.#entries[this.#entries.length - 1]?.at ?? null,
      retentionDays: this.#retentionDays,
    };
  }

  async prune(): Promise<{ removed: number }> {
    if (this.#retentionDays === 0) return { removed: 0 };
    const cutoff = this.now().getTime() - this.#retentionDays * DAY_MS;
    const before = this.#entries.length;
    const kept = this.#entries.filter((entry) => Date.parse(entry.at) >= cutoff);
    this.#entries.splice(0, before, ...kept);
    return { removed: before - kept.length };
  }
}

/** The lines of a file, one at a time, read in chunks: the file is never held whole. A line past `MAX_LINE_BYTES` is skipped. */
function* fileLines(path: string): Generator<string> {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return;
    throw new ConfigError('The platform audit log could not be read.');
  }
  try {
    const chunk = Buffer.allocUnsafe(READ_CHUNK);
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let skipping = false;
    for (;;) {
      let read: number;
      try {
        read = readSync(fd, chunk, 0, READ_CHUNK, null);
      } catch {
        throw new ConfigError('The platform audit log could not be read.');
      }
      if (read === 0) break;
      let from = 0;
      while (from < read) {
        const newline = chunk.indexOf(0x0a, from);
        const end = newline === -1 || newline >= read ? read : newline;
        if (!skipping) {
          pendingBytes += end - from;
          if (pendingBytes > MAX_LINE_BYTES) {
            skipping = true;
            pending = [];
            pendingBytes = 0;
          } else pending.push(Buffer.from(chunk.subarray(from, end)));
        }
        if (end === newline) {
          if (!skipping && pendingBytes > 0) yield Buffer.concat(pending).toString('utf8');
          pending = [];
          pendingBytes = 0;
          skipping = false;
          from = end + 1;
        } else from = end;
      }
    }
    if (!skipping && pendingBytes > 0) yield Buffer.concat(pending).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** A line written by a prune: the next entry number, so that numbers never repeat after every entry was removed. */
const FLOOR_LINE = z.strictObject({ floor: z.number().int().min(1) });

function parseLine(line: string): PlatformAuditEntry | null {
  try {
    const { id, at, ...rest } = JSON.parse(line) as { id?: unknown; at?: unknown };
    const parsed = PlatformAuditInputSchema.safeParse(rest);
    if (parsed.success && typeof id === 'number' && typeof at === 'string') return { ...parsed.data, id, at };
  } catch {
    // Not an entry.
  }
  return null;
}

function* fileEntries(path: string): Generator<PlatformAuditEntry> {
  for (const line of fileLines(path)) {
    const entry = parseLine(line);
    if (entry) yield entry;
  }
}

export interface FilePlatformAuditOptions {
  now?: () => Date;
  /** Days entries are kept; 0 for ever. Default 365. */
  retentionDays?: number;
  /** The least time between two prunes that a write starts. Default one hour. */
  pruneEveryMs?: number;
}

/**
 * Kept in a file, one JSON entry a line, appended. A line that cannot be read back (a torn write, a
 * hand edit) is skipped when listing, and does not stop the rest. Reading is by chunks, so a long
 * file costs time and not memory. Entries older than the retention are removed by a prune: the file
 * is rewritten beside itself and moved into place, so a crash leaves the old file whole; a prune
 * is started by a write at most once in `pruneEveryMs` and can be run by hand.
 */
export class FilePlatformAuditLog implements PlatformAuditStore {
  #next: number | null = null;
  #lastPrune: number | null = null;
  #statsCache: {
    size: number;
    mtimeMs: number;
    value: Omit<PlatformAuditStats, 'bytes' | 'retentionDays'>;
  } | null = null;
  readonly #now: () => Date;
  readonly #retentionDays: number;
  readonly #pruneEveryMs: number;

  constructor(
    private readonly path: string,
    options: (() => Date) | FilePlatformAuditOptions = {},
  ) {
    const given = typeof options === 'function' ? { now: options } : options;
    this.#now = given.now ?? (() => new Date());
    this.#retentionDays = retentionOf(given.retentionDays);
    this.#pruneEveryMs = given.pruneEveryMs ?? 3_600_000;
  }

  #nextNumber(): number {
    let high = 0;
    for (const line of fileLines(this.path)) {
      const entry = parseLine(line);
      if (entry) {
        high = Math.max(high, entry.id);
        continue;
      }
      try {
        const floor = FLOOR_LINE.safeParse(JSON.parse(line));
        if (floor.success) high = Math.max(high, floor.data.floor - 1);
      } catch {
        // Not a floor line.
      }
    }
    return high + 1;
  }

  async record(input: PlatformAuditInput): Promise<PlatformAuditEntry> {
    const data = parseInput(input);
    if (this.#next === null) this.#next = this.#nextNumber();
    const entry: PlatformAuditEntry = { ...data, id: this.#next, at: this.#now().toISOString() };
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // The cause can carry a path: it is not repeated.
      throw new ConfigError('The platform audit log could not be written.');
    }
    this.#next += 1;
    this.#pruneIfDue();
    return entry;
  }

  /** A prune started by a write. Its failure is not the write's: the entry is already kept. */
  #pruneIfDue(): void {
    if (this.#retentionDays === 0) return;
    const at = this.#now().getTime();
    if (this.#lastPrune !== null && at - this.#lastPrune < this.#pruneEveryMs) return;
    this.#lastPrune = at;
    try {
      this.#prune();
    } catch {
      // Tried again at the next due write.
    }
  }

  async list(query: PlatformAuditQuery = {}): Promise<PlatformAuditEntry[]> {
    return newestFirst(
      fileEntries(this.path),
      query,
      clampLimit(query.limit, 100, PLATFORM_AUDIT_MAX_LISTED),
    );
  }

  async page(query: PlatformAuditQuery = {}): Promise<PlatformAuditPage> {
    return pageFrom(fileEntries(this.path), query);
  }

  async *export(
    query: Pick<PlatformAuditQuery, 'tenant' | 'action'> = {},
  ): AsyncGenerator<PlatformAuditEntry> {
    for await (const entry of pace(fileEntries(this.path))) if (matches(entry, query)) yield entry;
  }

  async stats(): Promise<PlatformAuditStats> {
    let size = 0;
    try {
      const found = statSync(this.path);
      size = found.size;
      const cached = this.#statsCache;
      if (cached && cached.size === found.size && cached.mtimeMs === found.mtimeMs) {
        return { ...cached.value, bytes: size, retentionDays: this.#retentionDays };
      }
      const value = { entries: 0, oldestAt: null as string | null, newestAt: null as string | null };
      for (const entry of fileEntries(this.path)) {
        value.entries += 1;
        value.oldestAt ??= entry.at;
        value.newestAt = entry.at;
      }
      this.#statsCache = { size: found.size, mtimeMs: found.mtimeMs, value };
      return { ...value, bytes: size, retentionDays: this.#retentionDays };
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { entries: 0, bytes: 0, oldestAt: null, newestAt: null, retentionDays: this.#retentionDays };
      }
      throw new ConfigError('The platform audit log could not be read.');
    }
  }

  async prune(): Promise<{ removed: number }> {
    this.#lastPrune = this.#now().getTime();
    return this.#prune();
  }

  #prune(): { removed: number } {
    if (this.#retentionDays === 0) return { removed: 0 };
    const cutoff = this.#now().getTime() - this.#retentionDays * DAY_MS;
    const expired = (line: string): boolean | 'junk' => {
      try {
        const at = (JSON.parse(line) as { at?: unknown }).at;
        if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) return Date.parse(at) < cutoff;
        return FLOOR_LINE.safeParse(JSON.parse(line)).success ? false : 'junk';
      } catch {
        return 'junk';
      }
    };
    // Cheap exit: the first dated line is the oldest, and when it is kept there is nothing to remove.
    let any = false;
    for (const line of fileLines(this.path)) {
      const verdict = expired(line);
      if (verdict === true) {
        any = true;
        break;
      }
      if (verdict === false) break;
    }
    if (!any) return { removed: 0 };

    const temp = `${this.path}.pruning`;
    let removed = 0;
    let floor = 1;
    let fd: number | null = null;
    try {
      // Whatever is at the temporary name (a file a crash left, or a link someone put there) is
      // removed, and the new file is made exclusively: a link is never written through.
      try {
        unlinkSync(temp);
      } catch {
        // Nothing there.
      }
      fd = openSync(temp, 'wx', 0o600);
      const kept: string[] = [];
      let keptBytes = 0;
      const flush = () => {
        if (kept.length === 0 || fd === null) return;
        writeSync(fd, kept.join(''));
        kept.length = 0;
        keptBytes = 0;
      };
      for (const line of fileLines(this.path)) {
        const entry = parseLine(line);
        if (entry) floor = Math.max(floor, entry.id + 1);
        else {
          try {
            const seen = FLOOR_LINE.safeParse(JSON.parse(line));
            if (seen.success) floor = Math.max(floor, seen.data.floor);
          } catch {
            // Junk.
          }
        }
        // A floor line is written again at the end; a line that is out of date, or is no JSON at all, goes.
        if (FLOOR_LINE.safeParse(safeJson(line)).success) continue;
        if (expired(line) !== false) {
          removed += 1;
          continue;
        }
        kept.push(`${line}\n`);
        keptBytes += line.length + 1;
        if (keptBytes >= READ_CHUNK) flush();
      }
      // The next entry number, so that numbers never repeat when every entry went. The reader takes
      // the highest number it sees, wherever the line is.
      kept.push(`${JSON.stringify({ floor })}\n`);
      flush();
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(temp, this.path);
    } catch {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // Already closed.
        }
      }
      try {
        unlinkSync(temp);
      } catch {
        // Not there.
      }
      throw new ConfigError('The platform audit log could not be pruned.');
    }
    this.#next = null;
    this.#statsCache = null;
    return { removed };
  }
}

function safeJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell. Quoted when it needs it; a cell a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(value: string | number | boolean | null): string {
  let text = value === null ? '' : String(value);
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) || text.startsWith("'") ? `"${text.replace(/"/g, '""')}"` : text;
}

export const AUDIT_CSV_HEADER = 'id,at,by_name,by_email,action,tenant,detail\r\n';

/** One entry as a CSV row, ending in CRLF. The detail is JSON in one cell. */
export function auditCsvRow(entry: PlatformAuditEntry): string {
  return `${[
    csvCell(entry.id),
    csvCell(entry.at),
    csvCell(entry.by.name),
    csvCell(entry.by.email),
    csvCell(entry.action),
    csvCell(entry.tenant),
    csvCell(JSON.stringify(entry.detail)),
  ].join(',')}\r\n`;
}
