import { z } from 'zod';
import { EnvironmentSchema, type ProofRow } from './proof.js';

/**
 * Systems you do not control: the environment map. Which of the team's environments talks to a
 * stand-in for the other system and which to the real one, how each marks its test data, who
 * owns the slot, and whether it is always there. It is config: a part of the config file, read
 * and never written, with an owner named in it. Rangefinder keeps no copy and no history.
 *
 * One answer for each environment. Where an environment reaches the real thing for one system
 * and a stand-in for another, the file says stand-in (an example proved there has not met every
 * real system) and says which in `system`.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const TALKS_TO = ['stand-in', 'real'] as const;
export const TalksToSchema = z.enum(TALKS_TO);
export type TalksTo = z.infer<typeof TalksToSchema>;

export const MAX_MAP_ENVIRONMENTS = 20;
export const MAX_MAP_TEXT = 300;
export const MAX_MAP_NAME = 120;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine((value) => value.trim() !== '', 'must not be blank');
const day = z.iso.date('must be a day, as 2026-11-20');

export const MapEnvironmentSchema = z
  .strictObject({
    /** The name evidence is reported against: one of `release.environments`. */
    name: EnvironmentSchema,
    /** A stand-in for the other system, or the real one. */
    talksTo: TalksToSchema,
    /** What it talks to, in words: which system, which of its environments, who else shares it. */
    system: line(MAX_MAP_TEXT).optional(),
    /** How this environment's test data is told from everybody else's: a prefix, a range, a pattern. */
    dataIdentifier: line(MAX_MAP_TEXT).optional(),
    /** Who owns the slot or the booking: a team, a role or a name. */
    slotOwner: line(MAX_MAP_NAME).optional(),
    /** False where it has to be booked or is only there some of the time. Left out: not said. */
    alwaysAvailable: z.boolean().optional(),
    /** A stand-in only: the day it was last checked against the real system. */
    checkedAgainstRealOn: day.optional(),
  })
  .refine((one) => one.talksTo === 'stand-in' || one.checkedAgainstRealOn === undefined, {
    path: ['checkedAgainstRealOn'],
    message: 'is for a stand-in only: this environment talks to the real system',
  });
export type MapEnvironment = z.infer<typeof MapEnvironmentSchema>;

export const EnvironmentMapSchema = z.strictObject({
  /** Who keeps the map true: a role or a name. */
  owner: line(MAX_MAP_NAME),
  /** The day the map was last changed, as whoever changed the file wrote it. */
  lastChanged: day.optional(),
  environments: z
    .array(MapEnvironmentSchema)
    .min(1)
    .max(MAX_MAP_ENVIRONMENTS)
    .refine(
      (all) => new Set(all.map((one) => one.name)).size === all.length,
      'must name each environment once',
    ),
});
export type EnvironmentMap = z.infer<typeof EnvironmentMapSchema>;

/** What a piece of evidence was proved against, by the map. Not known where the map does not say. */
export const StoodAgainstSchema = z.enum(['stand-in', 'real', 'not-known']);
export type StoodAgainst = z.infer<typeof StoodAgainstSchema>;
export const STOOD_AGAINST_WORDS: Record<StoodAgainst, string> = {
  'stand-in': 'against a stand-in',
  real: 'against the real system',
  'not-known': 'stand-in or real: not known',
};

export function stoodAgainst(map: EnvironmentMap | null | undefined, environment: string): StoodAgainst {
  return map?.environments.find((one) => one.name === environment)?.talksTo ?? 'not-known';
}

/**
 * What the map and the environments evidence is reported against do not agree on, and the
 * stand-ins that name no date of a check against the real system. `evidence` is null where
 * proof and release is off: there is then nothing to line the names up with.
 */
export function environmentMapFindings(map: EnvironmentMap, evidence: readonly string[] | null): string[] {
  const found: string[] = [];
  const mapped = new Set(map.environments.map((one) => one.name));
  if (evidence !== null) {
    for (const name of evidence) {
      if (!mapped.has(name)) {
        found.push(
          `Evidence is reported against "${name}", which is not on the environment map: its evidence says "${STOOD_AGAINST_WORDS['not-known']}". Add it to systems.environmentMap.environments.`,
        );
      }
    }
    for (const name of mapped) {
      if (!evidence.includes(name)) {
        found.push(
          `The environment map names "${name}", which is not one evidence is reported against (release.environments): no evidence will ever say it.`,
        );
      }
    }
  }
  const unchecked = map.environments
    .filter((one) => one.talksTo === 'stand-in' && one.checkedAgainstRealOn === undefined)
    .map((one) => one.name);
  if (unchecked.length > 0) {
    found.push(
      `A stand-in environment names no date it was last checked against the real system: ${unchecked.join(', ')}.`,
    );
  }
  return found;
}

export const EnvironmentMapPageSchema = z.object({
  owner: z.string(),
  /** When the map was last changed, in the file's own terms, and that nothing else is kept. */
  changed: z.string(),
  environments: z.array(
    z.object({
      name: z.string(),
      talksTo: z.string(),
      system: z.string(),
      dataIdentifier: z.string(),
      slotOwner: z.string(),
      available: z.string(),
      /** A stand-in only: when it was last checked against the real system, or that no date is given. */
      standInChecked: z.string().nullable(),
    }),
  ),
  findings: z.array(z.string()),
});
export type EnvironmentMapPage = z.infer<typeof EnvironmentMapPageSchema>;

/** The answer of `GET /api/systems`: the map as the page shows it, or null where the file has none. */
export const SystemsResponseSchema = z.object({ environmentMap: EnvironmentMapPageSchema.nullable() });
export type SystemsResponse = z.infer<typeof SystemsResponseSchema>;

const NOT_SAID = 'not said';
const KEPT = 'The map is part of the config file: Rangefinder keeps no history of it.';

/** The map as a page or a command line shows it: every field in words, "not said" where the file is silent. */
export function environmentMapPage(
  map: EnvironmentMap,
  evidence: readonly string[] | null,
): EnvironmentMapPage {
  return {
    owner: map.owner,
    changed:
      map.lastChanged !== undefined
        ? `The config file says the map was last changed on ${map.lastChanged}. ${KEPT}`
        : `The config file does not say when the map was last changed (systems.environmentMap.lastChanged). ${KEPT}`,
    environments: map.environments.map((one) => ({
      name: one.name,
      talksTo: one.talksTo === 'stand-in' ? 'A stand-in' : 'The real system',
      system: one.system ?? NOT_SAID,
      dataIdentifier: one.dataIdentifier ?? NOT_SAID,
      slotOwner: one.slotOwner ?? NOT_SAID,
      available:
        one.alwaysAvailable === undefined
          ? NOT_SAID
          : one.alwaysAvailable
            ? 'Always available'
            : 'Not always available: it has to be booked',
      standInChecked:
        one.talksTo !== 'stand-in'
          ? null
          : one.checkedAgainstRealOn !== undefined
            ? `Checked against the real system on ${one.checkedAgainstRealOn}, as the config file says.`
            : 'No date is given for when this stand-in was last checked against the real system.',
    })),
    findings: environmentMapFindings(map, evidence),
  };
}

/**
 * The examples proved only against a stand-in: each stands proved (passed, or overridden) in at
 * least one environment, and every environment it stands proved in is a stand-in by the map.
 * An example proved somewhere the map does not name is not said to be: it is not known. Where
 * the evidence of an environment that is no stand-in could not be read (`unread`), nothing is
 * said of any example: a pass may be there. With no map, nothing.
 */
export function provedOnlyAgainstStandIn(
  grid: readonly ProofRow[],
  map: EnvironmentMap | null | undefined,
  unread: readonly string[] = [],
): string[] {
  if (!map) return [];
  if (unread.some((environment) => stoodAgainst(map, environment) !== 'stand-in')) return [];
  return grid
    .filter((row) => {
      const proving = row.cells.filter((cell) => cell.state === 'passed' || cell.state === 'overridden');
      return (
        proving.length > 0 && proving.every((cell) => stoodAgainst(map, cell.environment) === 'stand-in')
      );
    })
    .map((row) => row.exampleId);
}

/** The line that points it out, on a slice's proof and on a release's page. Advice: no gate reads it. */
export function standInOnlyAdvice(exampleIds: readonly string[]): string | null {
  if (exampleIds.length === 0) return null;
  const shown = exampleIds.slice(0, 10).join(', ');
  const more = exampleIds.length > 10 ? ` and ${exampleIds.length - 10} more` : '';
  return `Evidence only against a stand-in: ${shown}${more}. No environment that talks to the real system holds a pass for it. Advice only: nothing is held for this.`;
}

/** One environment's data identifier convention, as a context pack carries it. */
export interface DataIdentifier {
  environment: string;
  talksTo: TalksTo;
  convention: string;
}

/** The conventions the map gives, in the map's order. None where there is no map or it gives none. */
export function dataIdentifiersOf(map: EnvironmentMap | null | undefined): DataIdentifier[] {
  return (map?.environments ?? []).flatMap((one) =>
    one.dataIdentifier === undefined
      ? []
      : [{ environment: one.name, talksTo: one.talksTo, convention: one.dataIdentifier }],
  );
}
