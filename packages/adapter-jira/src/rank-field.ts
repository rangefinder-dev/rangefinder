import { compareRank, type TrackerProblem } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';

/**
 * Finding the field Jira Software keeps its board ranking in. Its id differs on every site, so it is
 * looked for once in the site's list of fields, unless the config names it.
 *
 * The custom type's name and the shape of the fields list are from memory of Jira Cloud's REST API
 * v3 and have not been checked against a real site.
 */

/** The custom type of Jira Software's rank field (LexoRank). */
export const LEXO_RANK_TYPE = 'com.pyxis.greenhopper.jira:gh-lexo-rank';

/** A rank field's id, as the config takes it and as a discovered one must look before it is sent anywhere. */
export const RANK_FIELD_ID = /^customfield_\d{1,12}$/;

/** No site has this many fields; a longer list is not looked through further. */
const MAX_FIELDS = 20_000;
const MAX_NAMED = 5;
const MAX_CAUSE = 300;

/** How long a failed look is held before the site is asked again: an outage must not cost a request per list. */
export const RANK_RETRY_MS = 60_000;

/** The field rank is read from, or why there is none. */
export type RankField = { field: string } | { field: null; why: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The rank field among a site's fields: the one whose custom type is LexoRank. None, or more than
 * one, is no answer: which of several a board uses is not said here, and a guess would put slices
 * in an order nobody chose. Entries that are not in the expected shape are passed over, and nothing
 * of the answer is quoted but ids that look like ids.
 */
export function pickRankField(body: unknown): RankField {
  if (!Array.isArray(body)) {
    return { field: null, why: 'Jira listed its fields in a shape this adapter does not understand' };
  }
  const found = new Set<string>();
  for (let i = 0; i < body.length && i < MAX_FIELDS; i += 1) {
    const entry = record(body[i]);
    const id = entry?.id;
    if (typeof id !== 'string' || !RANK_FIELD_ID.test(id)) continue;
    if (record(entry?.schema)?.custom === LEXO_RANK_TYPE) found.add(id);
  }
  const ids = [...found];
  if (ids.length === 1) return { field: ids[0] as string };
  if (ids.length === 0) {
    return {
      field: null,
      why: 'Jira lists no rank field on this site (rank is kept by Jira Software boards)',
    };
  }
  const more = ids.length - MAX_NAMED;
  const named = ids.slice(0, MAX_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
  return {
    field: null,
    why: `Jira lists ${ids.length} rank fields (${named}) and does not say which one the boards use`,
  };
}

/**
 * Finds the rank field once and holds the answer for as long as it lives. An answer from the site,
 * "there is none" included, is held for good. A look that failed is held for a while and then tried
 * again, so that one bad minute does not leave a server without rank until it is restarted.
 * It never throws: no rank is a smaller loss than no list.
 */
export class RankFinder {
  readonly #list: () => Promise<unknown>;
  readonly #now: () => number;
  #field: string | null;
  #held: { answer: Promise<RankField>; until: number | null } | null = null;

  /** `list` asks the site for its fields. It is not called when the config names the field. */
  constructor(configured: string | null, list: () => Promise<unknown>, now: () => number) {
    this.#field = configured;
    this.#list = list;
    this.#now = now;
  }

  /** The field as far as it is known now, without asking: null until `find` has found one. */
  get field(): string | null {
    return this.#field;
  }

  find(): Promise<RankField> {
    if (this.#field !== null) return Promise.resolve({ field: this.#field });
    const held = this.#held;
    if (held && (held.until === null || this.#now() < held.until)) return held.answer;
    const entry: { answer: Promise<RankField>; until: number | null } = {
      // Until it is settled it is shared, so that callers who ask together cost one request.
      until: null,
      answer: this.#look().then(({ found, failed }) => {
        if (found.field !== null) this.#field = found.field;
        if (failed) entry.until = this.#now() + RANK_RETRY_MS;
        return found;
      }),
    };
    this.#held = entry;
    return entry.answer;
  }

  async #look(): Promise<{ found: RankField; failed: boolean }> {
    try {
      return { found: pickRankField(await this.#list()), failed: false };
    } catch (error) {
      // Only an adapter's own short cause is repeated: what any other error holds is not known.
      const cause =
        error instanceof PortUnavailableError && error.cause instanceof Error
          ? error.cause.message.replace(/\s+/g, ' ').trim().slice(0, MAX_CAUSE)
          : '';
      const why = `the list of fields could not be read${cause ? ` (${cause})` : ''}`;
      return { found: { field: null, why }, failed: true };
    }
  }
}

/** The best of several ranks: the smallest token. Null when none of them is a rank. */
export function bestRank(ranks: readonly (string | null)[]): string | null {
  let best: string | null = null;
  for (const rank of ranks) if (compareRank(rank, best) < 0) best = rank;
  return best;
}

function rankUnavailable(why: string): TrackerProblem {
  return {
    code: 'rank_unavailable',
    message: `The tracker's rank is not available: ${why}. Slices are shown without an order of priority.`,
  };
}

/**
 * The list, with one more line when its slices carry no rank: there is no field to read it from, or
 * the field holds a rank on none of them (a `tracker.rankField` that names some other field looks
 * like that). Nothing else about the list changes.
 */
export function withRankProblem<
  S extends { rank: string | null },
  L extends { slices: S[]; problems: TrackerProblem[] },
>(list: L, rank: RankField): L {
  if (rank.field === null) return { ...list, problems: [...list.problems, rankUnavailable(rank.why)] };
  if (list.slices.length === 0 || list.slices.some((slice) => slice.rank !== null)) return list;
  const count = list.slices.length;
  const why =
    count === 1
      ? `the 1 slice read holds no rank in the field ${rank.field}`
      : `none of the ${count} slices read holds a rank in the field ${rank.field}`;
  return { ...list, problems: [...list.problems, rankUnavailable(why)] };
}
