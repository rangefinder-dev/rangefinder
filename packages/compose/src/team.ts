import type { RangefinderConfig } from './config.js';

/** Asked for in place of a team name, it means every team. No team can be called this. */
export const ALL_TEAMS = '*';

/** A team name as a person could have typed it: one bounded line. */
const TEAM = /^[^\p{Cc}]{1,200}$/u;

export class BadTeamError extends Error {
  constructor() {
    super('That is not a team name.');
    this.name = 'BadTeamError';
  }
}

/**
 * Which team to show: the one asked for, every team when asked for `*`, and otherwise the
 * configured default (null meaning every team). A team is a way of looking at the work, never a
 * limit on what a person may see, so there is nothing to check a name against beyond its shape.
 */
export function chooseTeam(
  config: Pick<RangefinderConfig, 'defaultTeam'>,
  asked: string | undefined,
): string | null {
  if (asked === undefined) return config.defaultTeam;
  if (asked === ALL_TEAMS) return null;
  if (!TEAM.test(asked) || asked.trim() !== asked) throw new BadTeamError();
  return asked;
}
