import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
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
  'signup.requested',
  'signup.created',
  'signup.approved',
  'signup.rejected',
  'signup.expired',
  'tenant.settings-saved',
  'tenant.settings-reverted',
  'platform.signed-in',
  'platform.key-rotated',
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
}

export interface PlatformAuditLog {
  /** Records one act. Throws `ConfigError` for an entry that does not fit; never records a partial one. */
  record(input: PlatformAuditInput): Promise<PlatformAuditEntry>;
  /** Newest first. */
  list(query?: PlatformAuditQuery): Promise<PlatformAuditEntry[]>;
}

function parseInput(input: PlatformAuditInput): z.output<typeof PlatformAuditInputSchema> {
  const parsed = PlatformAuditInputSchema.safeParse(input);
  if (!parsed.success) throw new ConfigError('That is not a platform audit entry.');
  return parsed.data;
}

function select(all: readonly PlatformAuditEntry[], query: PlatformAuditQuery): PlatformAuditEntry[] {
  const limit = Math.min(PLATFORM_AUDIT_MAX_LISTED, Math.max(1, Math.floor(query.limit ?? 100)));
  const out: PlatformAuditEntry[] = [];
  for (let i = all.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const entry = all[i];
    if (!entry) continue;
    if (query.tenant !== undefined && entry.tenant !== query.tenant) continue;
    if (query.action !== undefined && entry.action !== query.action) continue;
    out.push(entry);
  }
  return out;
}

/** Kept in memory: for tests, and for a platform that has no file yet. Lost on restart. */
export class InMemoryPlatformAuditLog implements PlatformAuditLog {
  readonly #entries: PlatformAuditEntry[] = [];
  #next = 1;
  constructor(private readonly now: () => Date = () => new Date()) {}

  async record(input: PlatformAuditInput): Promise<PlatformAuditEntry> {
    const entry: PlatformAuditEntry = { ...parseInput(input), id: this.#next, at: this.now().toISOString() };
    this.#next += 1;
    this.#entries.push(entry);
    if (this.#entries.length > PLATFORM_AUDIT_MEMORY_LIMIT) this.#entries.shift();
    return entry;
  }

  async list(query: PlatformAuditQuery = {}): Promise<PlatformAuditEntry[]> {
    return select(this.#entries, query);
  }
}

/**
 * Kept in a file, one JSON entry a line, appended and never rewritten. A line that cannot be read
 * back (a torn write, a hand edit) is skipped when listing, and does not stop the rest.
 */
export class FilePlatformAuditLog implements PlatformAuditLog {
  #next: number | null = null;
  constructor(
    private readonly path: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  #read(): PlatformAuditEntry[] {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw new ConfigError('The platform audit log could not be read.');
    }
    const entries: PlatformAuditEntry[] = [];
    for (const line of text.split('\n')) {
      if (line === '') continue;
      try {
        const { id, at, ...rest } = JSON.parse(line) as { id?: unknown; at?: unknown };
        const parsed = PlatformAuditInputSchema.safeParse(rest);
        if (parsed.success && typeof id === 'number' && typeof at === 'string') {
          entries.push({ ...parsed.data, id, at });
        }
      } catch {
        // Skipped.
      }
    }
    return entries;
  }

  async record(input: PlatformAuditInput): Promise<PlatformAuditEntry> {
    const data = parseInput(input);
    if (this.#next === null) this.#next = Math.max(0, ...this.#read().map((entry) => entry.id)) + 1;
    const entry: PlatformAuditEntry = { ...data, id: this.#next, at: this.now().toISOString() };
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // The cause can carry a path: it is not repeated.
      throw new ConfigError('The platform audit log could not be written.');
    }
    this.#next += 1;
    return entry;
  }

  async list(query: PlatformAuditQuery = {}): Promise<PlatformAuditEntry[]> {
    return select(this.#read(), query);
  }
}
