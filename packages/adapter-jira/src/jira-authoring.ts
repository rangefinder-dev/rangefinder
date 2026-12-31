import {
  AuthoringRefusedError,
  checkOutcome,
  checkTitle,
  type PersonCredential,
  PortUnavailableError,
  type TrackerAuthoring,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { textToAdf } from './adf.js';
import {
  isFeatureIssueType,
  isSliceIssueType,
  issueTypesOf,
  JiraConfigError,
  type JiraTrackerConfig,
} from './config.js';
import { describeFailure, readJson } from './http.js';
import { JIRA_ID, type JiraNames } from './names.js';

/*
 * The request and response shapes in this file are written from memory of Jira Cloud's REST API v3.
 * They have NOT been checked against a real Jira site. See "Not yet proved" in docs/jira.md.
 */

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
/** What a person's credential may put in the Authorization header: one line, of a scheme Jira takes. */
const AUTHORIZATION = /^(?:Basic|Bearer) [A-Za-z0-9+/=._~-]{1,8000}$/;
/** An answer to one of these requests is small; anything larger is not read. */
const MAX_ANSWER_BYTES = 1_000_000;

const IssueSchema = z.object({
  key: z.string().min(1).max(100),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;
const CreatedSchema = z.object({ key: z.string().regex(KEY) });
const TypeSchema = z.object({ id: z.string().regex(JIRA_ID) });

export interface JiraAuthoringOptions {
  fetch?: typeof fetch;
  /**
   * The site's own names for issue types (and the rest), by id, as the configured account reads
   * them (`JiraTracker.names`). What a person's Jira says of an issue's type is matched against
   * these by id: a name read as a person is in that person's language, and is never compared.
   */
  names: () => Promise<JiraNames>;
}

interface Answer {
  status: number;
  body: unknown;
}

/**
 * The authoring object when `tracker.authoring.enabled` is set, and null otherwise: with the
 * setting off there is nothing to call.
 */
export function jiraAuthoringOf(
  config: JiraTrackerConfig,
  options: JiraAuthoringOptions,
): JiraAuthoring | null {
  return config.authoring?.enabled === true ? new JiraAuthoring(config, options) : null;
}

/**
 * Makes features and makes, edits and deletes slices in one Jira Cloud project, as the person
 * whose credential each call is given. It holds no credential of its own: the one in the config
 * is never passed to it.
 *
 * It asks Jira for exactly these, and holds no code for any other:
 *   GET    /rest/api/3/issue/{key}?fields=issuetype,<owning team field>   what it is, before anything is written
 *   POST   /rest/api/3/issue                                              a feature, or a slice under a feature
 *   PUT    /rest/api/3/issue/{key}                                        a slice's summary and description
 *   DELETE /rest/api/3/issue/{key}                                        a slice with nothing under it
 * Every act is one write, so a refusal leaves nothing behind. It never sends a status, an assignee
 * or a label, and never asks Jira to delete sub-tasks along with a slice.
 */
export class JiraAuthoring implements TrackerAuthoring {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #names: () => Promise<JiraNames>;

  /** Refuses to be built unless the config switches authoring on, and moves with it. */
  constructor(config: JiraTrackerConfig, options: JiraAuthoringOptions) {
    if (config.authoring?.enabled !== true) {
      throw new JiraConfigError('Authoring is off: set tracker.authoring.enabled to true to allow it.');
    }
    if (config.moves?.enabled !== true) {
      throw new JiraConfigError(
        "Authoring writes with each person's own connection: set tracker.moves.enabled to true as well.",
      );
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#names = options.names;
  }

  async createFeature(i: { as: PersonCredential; title: string }): Promise<{ key: string }> {
    const title = checkTitle(i.title);
    const featureType = issueTypesOf(this.#config).feature;
    // No type above a slice: there is no feature to make, and no slice could be made under one.
    if (featureType === null) throw new AuthoringRefusedError('not_a_feature');
    return this.#create(i.as, {
      project: { key: this.#config.projectKey },
      issuetype: { name: featureType },
      summary: title,
    });
  }

  async createSlice(i: {
    as: PersonCredential;
    featureKey: string;
    title: string;
    outcome: string;
  }): Promise<{ key: string }> {
    const title = checkTitle(i.title);
    const outcome = checkOutcome(i.outcome);
    const featureKey = this.#key(i.featureKey);
    const teamField = this.#config.owningTeamField;
    const feature = await this.#read(i.as, featureKey, teamField ? [teamField] : [], 'feature_not_found');
    const type = await this.#typeName(feature);
    if (type === null || !isFeatureIssueType(this.#config, type)) {
      throw new AuthoringRefusedError('not_a_feature');
    }
    const team = teamField ? teamValue(feature.fields[teamField]) : null;
    return this.#create(i.as, {
      project: { key: this.#config.projectKey },
      parent: { key: featureKey },
      issuetype: { name: issueTypesOf(this.#config).slice },
      summary: title,
      description: textToAdf(outcome),
      // Without the feature's team the slice would drop off any board that shows one team's work.
      ...(teamField && team !== null ? { [teamField]: team } : {}),
    });
  }

  async updateSlice(i: {
    as: PersonCredential;
    key: string;
    title?: string;
    outcome?: string;
  }): Promise<void> {
    const title = i.title === undefined ? undefined : checkTitle(i.title);
    const outcome = i.outcome === undefined ? undefined : checkOutcome(i.outcome);
    if (title === undefined && outcome === undefined) throw new AuthoringRefusedError('nothing_to_change');
    const key = this.#key(i.key);
    await this.#mustBeSlice(i.as, key);
    const answer = await this.#ask(i.as, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, {
      fields: {
        ...(title === undefined ? {} : { summary: title }),
        ...(outcome === undefined ? {} : { description: textToAdf(outcome) }),
      },
    });
    this.#written(answer, [200, 204]);
  }

  async deleteSlice(i: { as: PersonCredential; key: string; confirmKey: string }): Promise<void> {
    if (typeof i.key !== 'string' || typeof i.confirmKey !== 'string' || i.confirmKey !== i.key) {
      throw new AuthoringRefusedError('confirm_mismatch');
    }
    const key = this.#key(i.key);
    await this.#mustBeSlice(i.as, key);
    // No `deleteSubtasks`: a slice with tasks under it is refused by Jira, never emptied.
    const answer = await this.#ask(i.as, 'DELETE', `/rest/api/3/issue/${encodeURIComponent(key)}`);
    if (answer.status === 400) throw new AuthoringRefusedError('has_sub_tasks', 'Jira answered 400');
    this.#written(answer, [200, 204]);
  }

  #key(value: unknown): string {
    if (typeof value !== 'string' || !KEY.test(value)) throw new AuthoringRefusedError('bad_key');
    return value.toUpperCase();
  }

  /** The site's own name for an issue's type, by its id: null when the site does not list it. */
  async #typeName(issue: Issue): Promise<string | null> {
    const type = TypeSchema.safeParse(issue.fields.issuetype);
    if (!type.success) return null;
    return (await this.#names()).types.get(type.data.id) ?? null;
  }

  /** The ticket must exist (as this person sees it) and be of a slice type, before anything is written to it. */
  async #mustBeSlice(as: PersonCredential, key: string): Promise<void> {
    const issue = await this.#read(as, key, [], 'not_found');
    const type = await this.#typeName(issue);
    if (type === null || !isSliceIssueType(this.#config, type))
      throw new AuthoringRefusedError('not_a_slice');
  }

  async #read(as: PersonCredential, key: string, more: string[], missing: 'not_found' | 'feature_not_found') {
    const fields = ['issuetype', ...more].join(',');
    const answer = await this.#ask(
      as,
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${encodeURIComponent(fields)}`,
    );
    if (answer.status === 404) throw new AuthoringRefusedError(missing, 'Jira answered 404');
    if (answer.status !== 200) throw this.#refused(answer.status);
    const parsed = IssueSchema.safeParse(answer.body);
    if (!parsed.success || parsed.data.key.toUpperCase() !== key) {
      throw new PortUnavailableError(
        'tracker',
        new Error('Jira answered in a shape this adapter does not understand'),
      );
    }
    return parsed.data;
  }

  async #create(as: PersonCredential, fields: Record<string, unknown>): Promise<{ key: string }> {
    const answer = await this.#ask(as, 'POST', '/rest/api/3/issue', { fields });
    this.#written(answer, [200, 201]);
    const created = CreatedSchema.safeParse(answer.body);
    // Jira accepted the write but did not say what it made: that is not a refusal, and not retried.
    if (!created.success) {
      throw new PortUnavailableError(
        'tracker',
        new Error('Jira answered in a shape this adapter does not understand'),
      );
    }
    return { key: created.data.key };
  }

  #written(answer: Answer, ok: number[]): void {
    if (!ok.includes(answer.status)) throw this.#refused(answer.status);
  }

  /**
   * What a failing status means, in our words. Nothing Jira wrote is read for this: its text is
   * about its own fields and workflow, and is not ours to show.
   */
  #refused(status: number): Error {
    const why = `Jira answered ${status}`;
    if (status === 401) return new AuthoringRefusedError('reconnect_needed', why);
    if (status === 403) return new AuthoringRefusedError('not_allowed', why);
    if (status === 404) return new AuthoringRefusedError('not_found', why);
    if (status === 400) return new AuthoringRefusedError('missing_field', why);
    if (status === 409 || status === 422) return new AuthoringRefusedError('rejected', why);
    if (status === 429) return new AuthoringRefusedError('busy', why);
    return new PortUnavailableError('tracker', new Error(why));
  }

  /**
   * One request to the configured site, as the person. The address is the configured origin and a
   * path made in this file; redirects are refused, so the credential cannot be sent on elsewhere.
   * The credential is checked before it is used, and nothing it fails with is carried.
   */
  async #ask(
    as: PersonCredential,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<Answer> {
    let authorization: string;
    try {
      authorization = await as.authorization();
    } catch {
      // Why is not said: what a credential fails with may hold part of it.
      throw new AuthoringRefusedError('reconnect_needed');
    }
    if (typeof authorization !== 'string' || !AUTHORIZATION.test(authorization)) {
      throw new AuthoringRefusedError('reconnect_needed');
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The person's credential goes to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status === 200 || response.status === 201) {
      return { status: response.status, body: await readJson(response, MAX_ANSWER_BYTES) };
    }
    // Whatever came with a failure is not read: its text is Jira's, and a success without a body has none.
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, body: undefined };
  }
}

/**
 * The owning team as it is written back: a team or option names itself by `id`; a plain text
 * field is copied as it is. Null when the feature has none, or has it in a shape not copied.
 */
function teamValue(value: unknown): { id: string } | string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  const id = (value as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' && JIRA_ID.test(id) ? { id } : null;
}
