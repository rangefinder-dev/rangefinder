import { compareRank, rankOf, type TrackerProblem } from '@rangefinder-dev/core';
import { PortUnavailableError, type RankSource } from '@rangefinder-dev/ports';
import { z } from 'zod';
import { describeFailure, failureWords, readJson } from './http.js';

/**
 * Finding the field Jira Software keeps its board ranking in, and reading it. Its id differs on
 * every site, so it is looked for once in the site's list of fields, unless the config names it.
 *
 * The rule behind the reading: a slice is given a rank only on evidence that comparing ranks as
 * text gives Jira's own order. Where that evidence is missing, the slices of the answer carry no
 * rank and one line says why, so that a page falls back on key order and says so.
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

/** The fields request is given up on sooner than a search: a list must not wait long for an order it can do without. */
export const FIELDS_TIMEOUT_MS = 5_000;

/** How long the fields request may take: its own short limit, or the configured one when that is shorter. */
export const fieldsTimeout = (timeoutMs: number): number => Math.min(FIELDS_TIMEOUT_MS, timeoutMs);

const unavailable = (why: string) => new PortUnavailableError('tracker', new Error(why));

/**
 * Asks the site for its list of fields: one GET, by the rules of every request of this adapter.
 * A failure says the status and nothing Jira wrote, a refused request included: unlike a refused
 * search, there is nothing of ours in this request for Jira's words to explain.
 */
export async function listFields(site: {
  fetch: typeof fetch;
  baseUrl: string;
  authorization: string;
  timeoutMs: number;
}): Promise<unknown> {
  let response: Response;
  try {
    response = await site.fetch(`${site.baseUrl}/rest/api/3/field`, {
      method: 'GET',
      headers: { Authorization: site.authorization, Accept: 'application/json' },
      signal: AbortSignal.timeout(fieldsTimeout(site.timeoutMs)),
      // Credentials go to the configured site and nowhere else.
      redirect: 'error',
    });
  } catch (error) {
    throw unavailable(`Jira could not be reached: ${describeFailure(error)}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw unavailable(failureWords(response));
  }
  return await readJson(response);
}

/** The fields list: a list, of anything. What each entry is, is looked at one by one. */
const FieldListSchema = z.array(z.unknown());

/** An entry that is a rank field. Nothing else of an entry is read, so nothing else is asked of it. */
const RankFieldEntrySchema = z.object({
  id: z.string().regex(RANK_FIELD_ID),
  schema: z.object({ custom: z.literal(LEXO_RANK_TYPE) }),
});

/** An answer that is no list of fields: Jira said something else, which is a failed look and not "none". */
const NOT_UNDERSTOOD: RankField = {
  field: null,
  why: 'Jira listed its fields in a shape this adapter does not understand',
};

/**
 * The rank field among a site's fields: the one whose custom type is LexoRank. None, or more than
 * one, is no answer: which of several a board uses is not said here, and a guess would put slices
 * in an order nobody chose. Entries that are not in the expected shape are passed over, and nothing
 * of the answer is quoted but ids that look like ids.
 */
export function pickRankField(body: unknown): RankField {
  const list = FieldListSchema.safeParse(body);
  if (!list.success) return NOT_UNDERSTOOD;
  const found = new Set<string>();
  for (let i = 0; i < list.data.length && i < MAX_FIELDS; i += 1) {
    const entry = RankFieldEntrySchema.safeParse(list.data[i]);
    if (entry.success) found.add(entry.data.id);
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
 * Finds the rank field once and holds the answer for as long as it lives. Three answers are held
 * for good: the field, "there is none" and "there are several". A look that failed, or that was
 * answered with something that is no list of fields, is held for a while and then tried again, so
 * that one bad minute does not leave a server without rank until it is restarted.
 * It never throws: no rank is a smaller loss than no list.
 */
export class RankFinder {
  readonly #list: () => Promise<unknown>;
  readonly #now: () => number;
  #field: string | null;
  #held: { answer: Promise<RankField>; until: number | null } | null = null;
  /** What the list read last showed of its ranks: one slice opened by its key is held to the same. */
  #last: Seen | null = null;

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

  /** The field as it stands now, to read one answer with: taken once, at the start of the answer. */
  async take(): Promise<RankReading> {
    return new RankReading(
      await this.find(),
      () => this.#last,
      (seen) => {
        this.#last = seen;
      },
    );
  }

  /**
   * Where rank is read from, or why the slices carry none: no field, or a field whose ranks in the
   * list read last could not be used.
   */
  async source(): Promise<RankSource> {
    const rank = await this.find();
    if (rank.field === null) return { from: null, why: rank.why };
    const none = this.#last?.none;
    if (!none) return { from: rank.field };
    return none.settable ? { from: null, why: none.why } : { from: null, why: none.why, settable: false };
  }

  async #look(): Promise<{ found: RankField; failed: boolean }> {
    try {
      const found = pickRankField(await this.#list());
      return { found, failed: found === NOT_UNDERSTOOD };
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

/**
 * A rank as Jira Software writes it (LexoRank): the bucket, a digit from 0 to 2; a bar; the rank in
 * lower-case base 36; a colon; and a sub-rank in the same letters, or none. From memory of Jira
 * Cloud, not verified against a real site.
 */
const LEXO_RANK = /^([0-2])\|([0-9a-z]+):[0-9a-z]*$/;

/** Whether the text has the shape of a LexoRank. Anything else in the field is not a rank. */
export const isLexoRank = (text: string): boolean => LEXO_RANK.test(text);

/** Why the slices of an answer carry no rank, and whether naming another field could change that. */
interface NoRank {
  why: string;
  settable: boolean;
}

/** What one answer showed of the ranks it read. */
interface Seen {
  buckets: ReadonlySet<string>;
  lengths: ReadonlySet<number>;
  /** Why its slices were left without a rank, when they were. */
  none: NoRank | null;
}

const without = <S extends { rank: string | null }>(slice: S): S =>
  slice.rank === null ? slice : { ...slice, rank: null };

function rankUnavailable({ why, settable }: NoRank): TrackerProblem {
  return {
    code: 'rank_unavailable',
    // Where no setting is at fault the reason already says what order the board is in.
    message: `The tracker's rank is not available: ${why}.${settable ? ' Slices are shown without an order of priority.' : ''}`,
  };
}

/**
 * One answer's reading of rank: the field as it stood when the answer was begun, and what the
 * values read from it showed. One of these is made at the start of a list, or of one slice, and
 * handed down to everything that reads an issue for it, so an answer is read with one field
 * throughout whatever is found or lost meanwhile.
 */
export class RankReading {
  /** The field this answer reads rank from. Null when there is none: `settle` then says why. */
  readonly field: string | null;
  readonly #noField: NoRank | null;
  readonly #last: () => Seen | null;
  readonly #keep: (seen: Seen) => void;
  readonly #buckets = new Set<string>();
  readonly #lengths = new Set<number>();
  /** How many values were read that are no rank: something is in the field, and it is not one. */
  #odd = 0;

  constructor(rank: RankField, last: () => Seen | null = () => null, keep: (seen: Seen) => void = () => {}) {
    this.field = rank.field;
    this.#noField = rank.field === null ? { why: rank.why, settable: true } : null;
    this.#last = last;
    this.#keep = keep;
  }

  /**
   * The rank among an issue's fields, or null: no field, no value, or a value that is not a
   * LexoRank. What it reads is remembered for `settle`, and none of it is ever quoted.
   */
  of(fields: Readonly<Record<string, unknown>>): string | null {
    if (this.field === null) return null;
    const value = fields[this.field];
    if (value === null || value === undefined) return null;
    const rank = rankOf(value);
    const parts = rank === null ? null : LEXO_RANK.exec(rank);
    if (rank === null || !parts) {
      this.#odd += 1;
      return null;
    }
    this.#buckets.add(parts[1] as string);
    this.#lengths.add((parts[2] as string).length);
    return rank;
  }

  /**
   * The rank of several stories shown as one slice: the best among the stories that are not yet
   * released, since the slice stands where the work still to do stands, and a released story's rank
   * is only where it stood when it went out. When every story is released, the best among them all.
   * Every story's rank is read either way: a released one in another bucket is still evidence.
   */
  best(stories: readonly { fields: Readonly<Record<string, unknown>>; released: boolean }[]): string | null {
    const ranks = stories.map((story) => ({ rank: this.of(story.fields), released: story.released }));
    const done = ranks.every((story) => story.released);
    return bestRank(ranks.filter((story) => done || !story.released).map((story) => story.rank));
  }

  /**
   * The list as it may be given out. When its ranks cannot be stood behind, every slice loses its
   * rank and one line says why; nothing else about the list changes.
   */
  settle<S extends { rank: string | null }, L extends { slices: S[]; problems: TrackerProblem[] }>(
    list: L,
  ): L {
    const none = this.#noField ?? this.#verdict(list.slices);
    if (this.#noField === null) this.#keep({ buckets: this.#buckets, lengths: this.#lengths, none });
    if (none === null) return list;
    return { ...list, slices: list.slices.map(without), problems: [...list.problems, rankUnavailable(none)] };
  }

  /**
   * One slice opened by its key, as it may be given out: without its rank when the list read last
   * had none to give, or when the two do not agree on a bucket or a length. A page and the list it
   * was opened from then say the same.
   */
  settleOne<S extends { rank: string | null }>(slice: S | null): S | null {
    if (slice === null || slice.rank === null) return slice;
    const last = this.#last();
    if (this.field === null || last?.none) return without(slice);
    const buckets = new Set([...this.#buckets, ...(last?.buckets ?? [])]);
    const lengths = new Set([...this.#lengths, ...(last?.lengths ?? [])]);
    return buckets.size > 1 || lengths.size > 1 ? without(slice) : slice;
  }

  #verdict(slices: readonly { rank: string | null }[]): NoRank | null {
    const field = this.field ?? '';
    // LexoRank moves every issue to the next bucket when it rebalances, and until all have moved a
    // rank in one bucket says nothing about one in the other.
    if (this.#buckets.size > 1) {
      return { why: 'Jira is rebalancing its ranks, so the board is in key order for now', settable: false };
    }
    // "0|i1:" is before "0|i:" as text and after it as a number. Jira's ranks are of one length as
    // far as is known; where they are not, the text order is not Jira's.
    if (this.#lengths.size > 1) {
      return {
        why: `the ranks in the field ${field} are not all of one length, so they cannot be compared as text and the board is in key order`,
        settable: false,
      };
    }
    if (slices.length === 0 || slices.some((slice) => slice.rank !== null)) return null;
    if (this.#odd > 0) {
      return {
        why: `the field ${field} does not hold ranks (what it holds does not look like one): tracker.rankField must name the field Jira Software ranks its boards in`,
        settable: true,
      };
    }
    // Empty on every slice: what a `tracker.rankField` that names some other field looks like.
    const count = slices.length;
    return {
      why:
        count === 1
          ? `the 1 slice read holds no rank in the field ${field}`
          : `none of the ${count} slices read holds a rank in the field ${field}`,
      settable: true,
    };
  }
}
