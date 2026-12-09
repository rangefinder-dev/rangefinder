import { z } from 'zod';
import { isRealDay } from './learn.js';
import { ReleaseForecastShownSchema } from './release-forecast.js';
import { LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * The release as a thing of its own (the book's chapter 13). A DEPLOYMENT is a bundle of code: a
 * fix version in the tracker, recorded as made. A RELEASE is a named business decision that holds
 * one or more slices behind ONE release flag, with an owner, a needed-by point and an outcome.
 *
 * A release is its own issue in the tracker, of a type the config names; the slices it holds are
 * linked to it there. Its state stays in the tracker. Nothing here moves, creates or links a
 * ticket: a release is read, and what a person records about it (its flag, its decision) is kept
 * as notes on the release's own issue.
 */

/** What a deployment is, said once, wherever the word could be taken for something else. */
export const DEPLOYMENT_WORDS =
  'A deployment is a bundle of code in production: a fix version in the tracker. It says nothing about whether users can see it.';
/** What a release is. */
export const RELEASE_WORDS =
  'A release is a business decision to put one or more slices in front of users, behind one release flag, with an owner, a needed-by point and an outcome.';

/**
 * What the tracker's fix version stands for. `deployment` is the book's reading and the default.
 * `release` keeps the earlier reading for a site whose fix versions mean a release users see:
 * Rangefinder then reads and writes as it did before releases were issues of their own.
 */
export const DEPLOYMENT_MEANINGS = ['deployment', 'release'] as const;
export type DeploymentMeaning = (typeof DEPLOYMENT_MEANINGS)[number];

export const MAX_RELEASE_RECORDS = 100;
export const MAX_RELEASE_RECORD_SLICES = 100;
export const MAX_RELEASE_OUTCOME = 1000;
export const MAX_RELEASE_NAME = 255;

/** One release as the tracker holds it. Untrusted text is bounded; nothing in it is ever run or drawn as markup. */
export const ReleaseRecordSchema = z.strictObject({
  /** The release issue's key. */
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/),
  /** Its title: what users get, named as they would name it. */
  name: z.string().min(1).max(MAX_RELEASE_NAME),
  url: LinkUrlSchema.nullable(),
  /** What users get, in the issue's own words. Empty when it says none. */
  outcome: z.string().max(MAX_RELEASE_OUTCOME),
  /** Who owns the release decision, as the tracker names them. Null when it names none. */
  owner: z.string().min(1).max(200).nullable(),
  /** The latest useful day, as the tracker holds it. Null when none is held. */
  neededBy: z.string().refine(isRealDay, 'must be a real date').nullable(),
  /** The slices linked to it, by key. */
  sliceKeys: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)).max(MAX_RELEASE_RECORD_SLICES),
  /** The tracker's name for where the release stands. Its state is the tracker's: nothing here changes it. */
  status: z.string().max(100),
  /** The tracker says the release is finished. */
  done: z.boolean(),
});
export type ReleaseRecord = z.infer<typeof ReleaseRecordSchema>;

/** The releases as a page reads them: who holds what, and what is out of order, in plain sentences. */
export interface ReleasesRead {
  /** For each slice, the keys of the releases that hold it, in key order. */
  holding: Map<string, string[]>;
  /** Releases that hold no slices. */
  empty: string[];
  /** Slices that two or more releases hold. */
  inTwo: Array<{ sliceKey: string; releases: string[] }>;
  /** For each slice, the needed-by point it takes from its release; the earliest where it is in two. */
  neededBy: Map<string, { release: string; name: string; date: string }>;
  /** What a person should be told, as sentences made from what was read. */
  said: string[];
}

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
const named = (record: Pick<ReleaseRecord, 'key' | 'name'>): string => `${record.name} (${record.key})`;
const listOf = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * Reads a list of releases. A release with no slices, and a slice in two releases, are each
 * handled and each said. Nothing is chosen for a person: a slice in two releases takes the
 * earlier needed-by (the one that binds first), and nothing here says which release flag
 * releases it.
 */
export function readReleases(records: readonly ReleaseRecord[]): ReleasesRead {
  const ordered = [...records].sort((a, b) => byKey(a.key, b.key));
  const byReleaseKey = new Map(ordered.map((record) => [record.key, record]));
  const holding = new Map<string, string[]>();
  const empty: string[] = [];
  const said: string[] = [];
  for (const record of ordered) {
    const slices = [...new Set(record.sliceKeys)];
    if (slices.length === 0) {
      empty.push(record.key);
      said.push(`The release ${named(record)} holds no slices, so there is nothing behind its flag yet.`);
    }
    for (const sliceKey of slices) holding.set(sliceKey, [...(holding.get(sliceKey) ?? []), record.key]);
  }
  const inTwo: ReleasesRead['inTwo'] = [];
  for (const [sliceKey, releases] of [...holding].sort(([a], [b]) => byKey(a, b))) {
    if (releases.length < 2) continue;
    inTwo.push({ sliceKey, releases });
    const names = releases.map((key) => named(byReleaseKey.get(key) as ReleaseRecord));
    said.push(
      `${sliceKey} is in ${releases.length === 2 ? 'two' : releases.length} releases, ${listOf(names)}. Which one it goes out with is for people to settle: its needed-by is taken from the earlier release and nothing says it is released from either flag alone.`,
    );
  }
  const neededBy: ReleasesRead['neededBy'] = new Map();
  for (const [sliceKey, releases] of holding) {
    let best: { release: string; name: string; date: string } | null = null;
    for (const key of releases) {
      const record = byReleaseKey.get(key);
      if (!record || record.neededBy === null) continue;
      if (best === null || record.neededBy < best.date) {
        best = { release: record.key, name: record.name, date: record.neededBy };
      }
    }
    if (best !== null) neededBy.set(sliceKey, best);
  }
  return { holding, empty, inTwo, neededBy, said };
}

// --- the HTTP contract ---

/** One slice a release holds, as its page shows it. */
export const ReleaseSliceLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  /** Untrusted text. Empty when the slice was not among those read. */
  title: z.string().max(500),
  url: LinkUrlSchema.nullable(),
  stage: StageSchema.nullable(),
  /** The team that owns it, as the tracker names it. */
  team: z.string().min(1).max(200).nullable(),
  /** False when the slice is linked to the release and is not among the slices read (out of scope, or finished long ago). */
  read: z.boolean(),
});
export type ReleaseSliceLine = z.infer<typeof ReleaseSliceLineSchema>;

/** One release as a page shows it: what the tracker holds, and its slices with where each stands. */
export const ReleaseRecordShownSchema = ReleaseRecordSchema.omit({ sliceKeys: true }).extend({
  slices: z.array(ReleaseSliceLineSchema).max(MAX_RELEASE_RECORD_SLICES),
  /** Of those slices, how many are proved or beyond (team done). */
  proved: z.number().int().min(0),
  /** The release's forecast against its needed-by point. Absent from a server from before it. */
  forecast: ReleaseForecastShownSchema.optional(),
});
export type ReleaseRecordShown = z.infer<typeof ReleaseRecordShownSchema>;

export const ReleaseRecordsResponseSchema = z.object({
  /** When the page was drawn, and what from. */
  drawn: z.object({ at: z.iso.datetime(), from: z.string().max(300) }),
  /** What a fix version means here: see `release.deploymentMeaning`. */
  deploymentMeaning: z.enum(DEPLOYMENT_MEANINGS),
  /** Whether the config says which issue type a release is. */
  typeSet: z.boolean(),
  releases: z.array(ReleaseRecordShownSchema).max(MAX_RELEASE_RECORDS),
  /** Out of order, in plain sentences: a release with no slices, a slice in two releases. */
  said: z.array(z.string().max(600)).max(MAX_RELEASE_RECORDS * 2),
  /** What could not be read, in plain sentences. */
  notes: z.array(z.string().max(600)).max(20),
});
export type ReleaseRecordsResponse = z.infer<typeof ReleaseRecordsResponseSchema>;

/** The words that say where releases are read from, beside every page of them. */
export const RELEASE_RECORDS_DRAWN_FROM =
  'the release issues in the tracker with the slices linked to them, and the slices as the tracker lists them';
