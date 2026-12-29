import { FLAG_SERVICE_KEY } from '@rangefinder-dev/core';
import {
  badBodyCause,
  type FlagService,
  type FlagServiceChange,
  type FlagServiceEnvironment,
  type FlagServiceFlag,
  PortUnavailableError,
  type Probeable,
  type ProbeFinding,
  retryAfterWords,
  shapeCause,
  statusNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import type { LaunchDarklyConfig } from './config.js';
import { rungOf } from './rung.js';

/*
 * Flags as LaunchDarkly says they stand. Read-only: every request is a GET, and there is no method
 * that switches a flag.
 *
 * The requests and answers are written from MEMORY of LaunchDarkly's REST API v2
 * (GET /api/v2/flags/{project}/{key}, GET /api/v2/auditlog?spec=..., GET /api/v2/projects/{key})
 * and have been tested ONLY against a stand-in (test-support/fake-launchdarkly.ts). They have not
 * been checked against a real account: see docs/launchdarkly.md, "Not yet proved".
 */

const SYSTEM = 'LaunchDarkly';
/** Sent with every request, so that an answer's shape does not change under the adapter. From memory; unverified. */
const API_VERSION = '20240415';
const MAX_FLAG_BYTES = 2_000_000;
const MAX_LOG_BYTES = 1_000_000;
const MAX_ENVIRONMENTS = 20;

export interface LaunchDarklyOptions {
  /** The tenant's guarded fetch. Left out: the platform's. */
  fetch?: typeof fetch;
}

const TargetSchema = z.object({
  values: z.array(z.unknown()).max(100_000).optional(),
  variation: z.number().int().optional(),
});
const PlaceSchema = z.object({
  variation: z.number().int().optional(),
  rollout: z
    .object({ variations: z.array(z.object({ variation: z.number().int(), weight: z.number() })).optional() })
    .optional(),
});
const EnvironmentSchema = z.object({
  on: z.boolean(),
  archived: z.boolean().optional(),
  _lastModified: z.number().optional(),
  targets: z.array(TargetSchema).optional(),
  contextTargets: z.array(TargetSchema).optional(),
  rules: z.array(PlaceSchema).optional(),
  fallthrough: PlaceSchema.optional(),
  offVariation: z.number().int().optional(),
});
const FlagSchema = z.object({
  key: z.string().max(200),
  archived: z.boolean().optional(),
  variations: z
    .array(z.object({ value: z.unknown().optional() }))
    .max(1000)
    .optional(),
  environments: z.record(z.string().max(200), EnvironmentSchema),
});

const EntrySchema = z.object({
  date: z.number(),
  kind: z.string().max(60).optional(),
  titleVerb: z.string().max(200).optional(),
  shortDescription: z.string().max(2000).optional(),
  accesses: z
    .array(z.object({ action: z.string().max(100), resource: z.string().max(400) }))
    .max(100)
    .optional(),
});
const LogSchema = z.object({ items: z.array(EntrySchema).max(500) });
const ProjectSchema = z.object({
  key: z.string().max(200),
  environments: z.object({ items: z.array(z.object({ key: z.string().max(200) })).max(1000) }).optional(),
});

const unavailable = (why: string) => new PortUnavailableError('flag-service', new Error(why));

/** A short reason with nothing of the request in it: a timeout, or the network's own code. Never the message. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'the request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
    return 'the address answered with a redirect, which is never followed';
  }
  return 'the request failed';
}

/** Which way a switch went, from the words the service gives it ("turned on", "turned off"). Null where they do not say. */
export function directionOf(words: string): 'on' | 'off' | null {
  const found = /\bturned (on|off)\b/i.exec(words);
  return found ? (found[1]?.toLowerCase() as 'on' | 'off') : null;
}

const iso = (ms: number): string | null => {
  const at = new Date(ms);
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
};

type Kind = FlagServiceChange['kind'];
/** What an audit entry did, from the actions it lists (written from memory: `updateOn`, `deleteFlag`, ...). */
export function kindOf(actions: readonly string[]): Kind {
  const has = (pattern: RegExp) => actions.some((action) => pattern.test(action));
  if (has(/^deleteFlag$/)) return 'removed';
  if (has(/^(archiveFlag|updateArchived)$/)) return 'archived';
  if (has(/^createFlag$/)) return 'created';
  if (has(/^updateOn$/)) return 'switched';
  if (has(/^update(Rules|Targets|Fallthrough|OffVariation|Prerequisites|Rollout|ContextTargets)/)) {
    return 'targeting';
  }
  return 'other';
}

const environmentOf = (resources: readonly string[]): string | null => {
  for (const resource of resources) {
    const found = /:env\/([A-Za-z0-9._-]{1,100})(?::|$)/.exec(resource);
    if (found?.[1]) return found[1];
  }
  return null;
};

export class LaunchDarklyFlags implements FlagService, Probeable {
  readonly name = SYSTEM;
  readonly environment: string;
  readonly #config: LaunchDarklyConfig;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(config: LaunchDarklyConfig, token: string, options: LaunchDarklyOptions = {}) {
    this.#config = config;
    this.#token = token;
    this.#fetch = options.fetch ?? fetch;
    this.environment = config.environment;
  }

  async read(flagKey: string): Promise<FlagServiceFlag> {
    // A key LaunchDarkly cannot hold is not there, and is never put in an address.
    if (!FLAG_SERVICE_KEY.test(flagKey)) {
      return { existence: 'not-found', environments: [], removedAt: null };
    }
    const answer = await this.#get(
      `/api/v2/flags/${encodeURIComponent(this.#config.projectKey)}/${encodeURIComponent(flagKey)}`,
      MAX_FLAG_BYTES,
      [404],
    );
    if (answer.status === 404) {
      // Gone, or never there: LaunchDarkly's own history tells them apart.
      const removed = (await this.#entries(flagKey, null, 50)).find((one) => one.kind === 'removed');
      return removed
        ? { existence: 'removed', environments: [], removedAt: removed.at }
        : { existence: 'not-found', environments: [], removedAt: null };
    }
    const flag = FlagSchema.safeParse(answer.body);
    if (!flag.success) throw unavailable(shapeCause(SYSTEM, flag.error.issues));
    const variations = flag.data.variations ?? [];
    const environments: FlagServiceEnvironment[] = Object.entries(flag.data.environments)
      .slice(0, MAX_ENVIRONMENTS)
      .map(([key, env]) => {
        const { rung, audience } = rungOf(env, variations);
        return {
          key,
          on: env.on,
          rung,
          audience,
          changedAt: env._lastModified === undefined ? null : iso(env._lastModified),
        };
      });
    return {
      existence: flag.data.archived === true ? 'archived' : 'there',
      environments,
      removedAt: null,
    };
  }

  async history(flagKey: string, since: Date, limit = 50): Promise<FlagServiceChange[]> {
    if (!FLAG_SERVICE_KEY.test(flagKey)) return [];
    return this.#entries(flagKey, since, limit);
  }

  /** Whether the token can read what the adapter reads, finding by finding. Reads only; the shapes are from memory. */
  async probe(): Promise<ProbeFinding[]> {
    const { projectKey, environment } = this.#config;
    const project = await this.#get(
      `/api/v2/projects/${encodeURIComponent(projectKey)}?expand=environments`,
      MAX_FLAG_BYTES,
      [403, 404],
    );
    const findings: ProbeFinding[] = [];
    if (project.status === 404) {
      findings.push({
        feature: 'Read the project',
        verdict: 'denied',
        needed: true,
        words: 'LaunchDarkly has no project by this key, or the token cannot see it.',
        fix: 'Check flagService.projectKey against the project key in LaunchDarkly, and that the token may read it.',
      });
      return findings;
    }
    if (project.status === 403) {
      findings.push({
        feature: 'Read the project',
        verdict: 'denied',
        needed: true,
        words: 'The token is not allowed to read this project.',
        fix: 'Give the token a reader role on the project (it never needs to write).',
      });
    } else {
      const read = ProjectSchema.safeParse(project.body);
      findings.push({
        feature: 'Read flags in the project',
        verdict: 'allowed',
        needed: true,
        words: `the token can read project ${projectKey}.`,
      });
      const items = read.success ? read.data.environments?.items : undefined;
      findings.push(
        items === undefined
          ? {
              feature: 'The environment is there',
              verdict: 'unknown',
              needed: true,
              words: `LaunchDarkly did not list the project's environments, so ${environment} was not checked.`,
            }
          : items.some((one) => one.key === environment)
            ? {
                feature: 'The environment is there',
                verdict: 'allowed',
                needed: true,
                words: `environment ${environment} is in the project.`,
              }
            : {
                feature: 'The environment is there',
                verdict: 'denied',
                needed: true,
                words: `the project has no environment ${environment}.`,
                fix: 'Check flagService.environment against the environment keys in LaunchDarkly.',
              },
      );
    }
    const log = await this.#get(
      `/api/v2/auditlog?limit=1&spec=${encodeURIComponent(`proj/${projectKey}`)}`,
      MAX_LOG_BYTES,
      [403, 404],
    );
    findings.push(
      log.status === 403 || log.status === 404
        ? {
            feature: 'Read the change history',
            verdict: 'denied',
            needed: true,
            words:
              'The token cannot read the audit log, so "what changed" and when a flag was removed are not known.',
            fix: 'Give the token a reader role that includes the audit log.',
          }
        : {
            feature: 'Read the change history',
            verdict: 'allowed',
            needed: true,
            words: 'the token can read the audit log.',
          },
    );
    return findings;
  }

  /** The audit log of one flag, newest first. */
  async #entries(flagKey: string, since: Date | null, limit: number): Promise<FlagServiceChange[]> {
    const { projectKey } = this.#config;
    const spec = `proj/${projectKey}:flag/${flagKey}`;
    const count = Math.max(1, Math.min(100, Math.floor(limit)));
    const answer = await this.#get(
      `/api/v2/auditlog?limit=${count}&spec=${encodeURIComponent(spec)}${since ? `&after=${since.getTime()}` : ''}`,
      MAX_LOG_BYTES,
      [],
    );
    const log = LogSchema.safeParse(answer.body);
    if (!log.success) throw unavailable(shapeCause(SYSTEM, log.error.issues));
    const changes: FlagServiceChange[] = [];
    for (const entry of log.data.items) {
      const at = iso(entry.date);
      if (at === null) continue;
      if (since && Date.parse(at) < since.getTime()) continue;
      const actions = (entry.accesses ?? []).map((one) => one.action);
      const kind = kindOf(actions);
      // No person and no free text is kept: a change is a time, a kind, an environment and, for a switch, which way.
      changes.push({
        at,
        environment: environmentOf((entry.accesses ?? []).map((one) => one.resource)),
        kind,
        direction:
          kind === 'switched'
            ? directionOf(`${entry.titleVerb ?? ''} ${entry.shortDescription ?? ''}`)
            : null,
      });
    }
    return changes.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, count);
  }

  /**
   * One GET of a path this adapter wrote itself, under the configured address and nowhere else.
   * A status in `allow` is answered, not thrown. The token is only ever in the Authorization
   * header, and no failure's words hold it, an address, or a body.
   */
  async #get(
    path: string,
    max: number,
    allow: readonly number[],
  ): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: this.#token, 'ld-api-version': API_VERSION },
        redirect: 'error',
        signal: AbortSignal.timeout(this.#config.timeoutMs),
      });
    } catch (error) {
      throw unavailable(`${SYSTEM} could not be reached: ${describeFailure(error)}`);
    }
    if (allow.includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      // A web page where LaunchDarkly's data should be is the wrong address (or a login in the way).
      if (/text\/html/i.test(response.headers.get('content-type') ?? '')) {
        throw unavailable(
          `${SYSTEM} answered ${response.status} with a web page instead of data (flagService.baseUrl may be wrong, or a sign-in page is in front of it)`,
        );
      }
      return { status: response.status, body: null };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const note = statusNote(response);
      throw unavailable(
        response.status === 429
          ? `${SYSTEM} is limiting how often this token may ask (answered 429); ${retryAfterWords(response.headers.get('retry-after')) ?? 'retry later'}`
          : response.status === 401 || response.status === 403
            ? `${SYSTEM} refused the token, or it may not read this (answered ${response.status})${note}`
            : `${SYSTEM} answered ${response.status}${note}`,
      );
    }
    const bytes = await this.#bounded(response, max);
    try {
      return { status: response.status, body: JSON.parse(bytes.toString('utf8')) };
    } catch {
      throw unavailable(badBodyCause(SYSTEM, bytes, response.headers.get('content-type')));
    }
  }

  async #bounded(response: Response, max: number): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
          await reader.cancel().catch(() => undefined);
          throw unavailable(`${SYSTEM} answered with more than this adapter reads (${max} bytes)`);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof PortUnavailableError) throw error;
      throw unavailable(`${SYSTEM} could not be reached: ${describeFailure(error)}`);
    }
    return Buffer.concat(chunks);
  }
}
