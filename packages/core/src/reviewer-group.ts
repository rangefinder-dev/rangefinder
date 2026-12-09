/**
 * Whether a reviewer's name reads as more than one person: a team, a group, "anyone", two names
 * joined, or an organisation's team handle. A reviewer is one named person who knows that code
 * and has a reason to be the one: a group is nobody in particular, so nobody in it looks.
 *
 * Judged from the words alone, and only by the first 400 characters (a name is at most 120).
 * It can be wrong in both directions; where it is, the person says why nobody is named instead.
 */
const GROUP_WORDS =
  /\b(team|teams|group|groups|squad|squads|guild|chapter|committee|board|department|dept|crew|staff|everyone|everybody|anyone|anybody|someone|whoever|all|others|reviewers|developers|devs|engineers|owners)\b/i;
const TWO_NAMES = /[,;/&+]|\s(?:and|or)\s/i;
const TEAM_HANDLE = /@[^\s/]+\/[^\s]+/;

export function looksLikeGroup(name: string): boolean {
  const text = name.slice(0, 400);
  return TEAM_HANDLE.test(text) || TWO_NAMES.test(text) || GROUP_WORDS.test(text);
}
