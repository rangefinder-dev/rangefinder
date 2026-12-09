import { z } from 'zod';

/**
 * Two small pieces of advice for the Team board, both worked out by rule alone (no model) and
 * both only offers: a team for a defect nobody owns, and a word where defects take more of the
 * team's attention than slices do. Neither moves, sets or blocks anything, and neither is by person.
 */

/** The shortest repo name, or last part of one, that can be told from an ordinary word. */
const MIN_REPO_NAME = 4;
/** A repo's last part with no mark in it (a plain word such as "core") is taken alone only from this length. */
const MIN_LONE_NAME = 7;
/** How much of a title is read for a repo name: tracker text is untrusted and of any length. */
const MAX_TITLE_READ = 2000;

export const DefectSuggestionSchema = z.strictObject({
  team: z.string().min(1).max(200),
  repo: z.string().min(1).max(200),
  /** One sentence, written by the rule, naming the repo. */
  why: z.string().max(400),
});
export type DefectSuggestion = z.infer<typeof DefectSuggestionSchema>;

/** Repos by lower-case name: the teams whose slices have a task in each. */
export type RepoOwners = Map<string, { repo: string; teams: Set<string> }>;

/** A character that can be in a repo's name: letters, digits and the few marks a name holds. */
const inName = (char: string): boolean =>
  (char >= 'a' && char <= 'z') ||
  (char >= '0' && char <= '9') ||
  char === '-' ||
  char === '_' ||
  char === '.' ||
  char === '/';

/** The words of a title, lower case, cut at anything a name cannot hold. No pattern is run on the text. */
function words(title: string): string[] {
  const found: string[] = [];
  let word = '';
  const flush = (): void => {
    let start = 0;
    let end = word.length;
    const edge = (char: string | undefined): boolean =>
      char === '.' || char === '/' || char === '-' || char === '_';
    while (start < end && edge(word[start])) start += 1;
    while (end > start && edge(word[end - 1])) end -= 1;
    if (end > start) found.push(word.slice(start, end));
    word = '';
  };
  for (const char of title.slice(0, MAX_TITLE_READ).toLowerCase()) {
    if (inName(char)) word += char;
    else flush();
  }
  flush();
  return found;
}

const lastPart = (repo: string): string => repo.slice(repo.lastIndexOf('/') + 1);

/**
 * Which teams work in which repo: a team works in a repo when a slice it owns has a task there.
 * A slice no team owns, and a task with no repo, say nothing.
 */
export function repoOwners(
  slices: readonly { key: string; owningTeam: string | null }[],
  tasks: readonly { sliceKey: string; repo: string | null }[],
): RepoOwners {
  const team = new Map(slices.map((slice) => [slice.key, slice.owningTeam]));
  const owners: RepoOwners = new Map();
  for (const task of tasks) {
    const owner = team.get(task.sliceKey);
    if (task.repo === null || owner === undefined || owner === null) continue;
    const name = task.repo.toLowerCase();
    const held = owners.get(name) ?? { repo: task.repo, teams: new Set<string>() };
    held.teams.add(owner);
    owners.set(name, held);
  }
  return owners;
}

/**
 * The team to offer for a defect that no team owns: the one team whose slices have tasks in a
 * repo the title names, as a whole word (by its full name or its last part, such as `quote-service`
 * for `acme/quote-service`). Nothing is suggested when a repo has more than one team, when the
 * title names repos of different teams, or when no repo is named. A person sets the team in the tracker.
 */
export function suggestTeam(title: string, owners: RepoOwners): DefectSuggestion | null {
  const named = new Map<string, string>();
  // A word, and the parts of a path it begins: "acme/quote-service/src/x" holds "acme/quote-service".
  const seen = new Set<string>();
  for (const word of words(title)) {
    seen.add(word);
    const parts = word.split('/');
    for (let end = 1; end < parts.length; end += 1) seen.add(parts.slice(0, end).join('/'));
    for (const part of parts) seen.add(part);
  }
  for (const [name, held] of owners) {
    const part = lastPart(name);
    // The last part alone must look like a name, not a word: it has a mark in it, or is long enough.
    const nameLike =
      part.length >= MIN_LONE_NAME || [...part].some((c) => c === '-' || c === '_' || c === '.');
    const full = name.includes('/') && seen.has(name);
    if (full || (part.length >= MIN_REPO_NAME && nameLike && seen.has(part))) named.set(name, held.repo);
  }
  if (named.size === 0) return null;
  const teams = new Set<string>();
  for (const name of named.keys()) {
    for (const team of owners.get(name)?.teams ?? []) teams.add(team);
  }
  const [only] = [...teams];
  if (teams.size !== 1 || only === undefined) return null;
  const repos = [...named.values()].sort();
  const first = repos[0] ?? '';
  return {
    team: only,
    repo: first.slice(0, 200),
    why: `The title names the repo ${first.slice(0, 100)}, which only ${only.slice(0, 100)} has tasks in.`,
  };
}

/** The advice line: advice, never a rule. */
export const DEFECT_SHARE_ADVICE = (defects: number, slices: number): string =>
  `Defects in progress (${defects}) exceed slices in progress (${slices}). More of the team's attention is going to unplanned work than to planned: it may be worth looking at where the defects come from.`;

export const DefectShareSchema = z.strictObject({
  defects: z.number().int().min(0),
  slices: z.number().int().min(0),
  /** Null unless defects in progress exceed slices in progress. */
  advice: z.string().max(500).nullable(),
});
export type DefectShare = z.infer<typeof DefectShareSchema>;

/** The defects and slices in progress, and the line to say when defects are more. */
export function defectShareAdvice(counts: { defects: number; slices: number }): DefectShare {
  return {
    defects: counts.defects,
    slices: counts.slices,
    advice: counts.defects > counts.slices ? DEFECT_SHARE_ADVICE(counts.defects, counts.slices) : null,
  };
}
