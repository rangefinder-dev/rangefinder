import { z } from 'zod';
import { type FlagStep, RUNG_WORDS, type Rung, RungSchema } from './flags.js';

/**
 * What a flag service says of a flag, shown beside what people recorded on the slice. A flag
 * service is only ever read: nothing here switches a flag, and nothing here changes a person's
 * record. Where the two disagree, one sentence of advice says so and names both; whichever is
 * behind is for its owner to put right.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

/** A flag's key as a flag service spells it: letters, digits, dot, underscore and hyphen. */
export const FLAG_SERVICE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Whether the flag service has the flag. `there`: it does. `archived`: it has it, retired.
 * `removed`: the service's own history says it was deleted. `not-found`: it has no flag by this
 * key and no history of one (a wrong key, or a flag that was never made there).
 */
export const FLAG_EXISTENCE = ['there', 'archived', 'removed', 'not-found'] as const;
export const FlagExistenceSchema = z.enum(FLAG_EXISTENCE);
export type FlagExistence = z.infer<typeof FlagExistenceSchema>;

export const MAX_SERVICE_ENVIRONMENTS = 20;

export const FlagServiceViewSchema = z.strictObject({
  /** The service's name, as a page shows it ("LaunchDarkly"). */
  service: z.string().min(1).max(60),
  /** The key asked for: the flag's one name. Null when the slice has no name, so nothing was asked. */
  flagKey: z.string().min(1).max(120).nullable(),
  /** `read`: asked and answered. `no-name`: nothing to ask for. `unavailable`: the service could not be asked. */
  status: z.enum(['read', 'no-name', 'unavailable']),
  existence: FlagExistenceSchema.nullable(),
  /** The one environment the ladder is held against. */
  environment: z.string().min(1).max(100).nullable(),
  /** Where the flag stands in that environment, as the ladder says it. Null when it is not there to stand. */
  rung: RungSchema.nullable(),
  /** For a group: what the service says of it (such as "25% of users"), where it says. */
  audience: z.string().min(1).max(100).nullable(),
  /** Every environment's on or off, as the service says. */
  environments: z
    .array(z.strictObject({ name: z.string().min(1).max(100), on: z.boolean() }))
    .max(MAX_SERVICE_ENVIRONMENTS),
  /** When the service says the flag was last changed in that environment, or when it was removed. */
  changedAt: z.iso.datetime().nullable(),
  /** Where the service's reading and the record on the slice differ, or why nothing could be read. Advice only. */
  advice: z.array(z.string().max(600)).max(5),
});
export type FlagServiceView = z.infer<typeof FlagServiceViewSchema>;

const day = (at: string): string => at.slice(0, 10);

/** The service's reading in a few words: "on for everyone in production". */
export function serviceStands(view: Pick<FlagServiceView, 'rung' | 'audience' | 'environment'>): string {
  if (view.rung === null) return 'not known';
  const words = RUNG_WORDS[view.rung];
  const group = view.rung === 'group' && view.audience ? ` (${view.audience})` : '';
  return `${words}${group}${view.environment ? ` in ${view.environment}` : ''}`;
}

/**
 * What to point out where the record on the slice and the flag service differ. Never says the
 * record is wrong, and never replaces it: the service is shown beside it. An empty answer means
 * they agree, or that there is nothing to compare.
 *
 * The rungs are compared, not the audience: a service says "25% of users" where a person said
 * "the pilot group", and both are a group.
 */
export function flagServiceAdvice(input: {
  service: string;
  recorded: Pick<FlagStep, 'rung'> | null;
  existence: FlagExistence;
  rung: Rung | null;
  environment: string | null;
}): string[] {
  const { service, recorded, existence, rung, environment } = input;
  const where = environment ? ` in ${environment}` : '';
  if (existence === 'not-found') {
    return [
      `${service} has no flag by this name${recorded ? `, though the ladder records it as ${RUNG_WORDS[recorded.rung]}` : ''}. Check the name against the key in ${service}.`,
    ];
  }
  if (existence === 'removed' || existence === 'archived') {
    const was = existence === 'removed' ? 'removed' : 'archived';
    return recorded !== null && recorded.rung !== 'off'
      ? [
          `${service} says the flag was ${was}, but the ladder still records it as ${RUNG_WORDS[recorded.rung]}. If it is gone, the ladder is out of date.`,
        ]
      : [];
  }
  if (rung === null) return [];
  if (recorded === null) {
    return rung === 'off'
      ? []
      : [
          `${service} shows the flag as ${RUNG_WORDS[rung]}${where}, and no step is recorded on this slice. The record is behind.`,
        ];
  }
  if (recorded.rung === rung) return [];
  return [
    `The ladder records the flag as ${RUNG_WORDS[recorded.rung]}, and ${service} shows it as ${RUNG_WORDS[rung]}${where}. Whichever is behind is for its owner to put right: nothing is changed.`,
  ];
}

/** The line a page shows beside what people recorded: where it was read from, and what it says. */
export function flagServiceLine(view: FlagServiceView): string {
  if (view.status === 'no-name') {
    return `${view.service} was not asked: no name is known for this slice's flag.`;
  }
  if (view.status === 'unavailable')
    return `${view.service} could not be asked, so only the record is shown.`;
  switch (view.existence) {
    case 'there':
      return `Read from ${view.service}: ${serviceStands(view)}${view.changedAt ? `, last changed ${day(view.changedAt)}` : ''}.`;
    case 'archived':
      return `Read from ${view.service}: the flag is archived${view.changedAt ? ` (${day(view.changedAt)})` : ''}.`;
    case 'removed':
      return `Read from ${view.service}: the flag was removed${view.changedAt ? ` on ${day(view.changedAt)}` : ''}.`;
    default:
      return `Read from ${view.service}: there is no flag by this name.`;
  }
}

/** Whether the service says the flag is gone: removed, or retired. */
export const flagGoneInService = (view: Pick<FlagServiceView, 'existence'> | undefined | null): boolean =>
  view?.existence === 'removed' || view?.existence === 'archived';
