import { ConfigError, chooseTeam, type Deps } from '@rangefinder-dev/compose';
import type { Symptoms, SymptomsInput } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { buildBoard } from './board.js';
import { boardLearn } from './learn-undecided.js';
import { Reporting } from './reporting.js';

/**
 * The symptoms from the book that the data shows, and n/a where it cannot tell: what
 * "rangefinder check --symptoms" prints and the Setup check page lists. Read-only, made without a
 * model, and it names no person. Throws a ConfigError when the board is switched off, because the
 * symptoms are read from the board.
 */
export async function readSymptoms(
  deps: Deps,
  options: { team: string | undefined },
): Promise<{ symptoms: Symptoms; warnings: string[] }> {
  if (deps.config.modules.boardSummary !== true) {
    throw new ConfigError(
      'The board is switched off here: set modules.boardSummary to true in the config, because the symptoms are read from it (docs/board.md).',
    );
  }
  const warnings: string[] = [];
  const team = chooseTeam(deps.config, options.team);
  const reporting =
    deps.config.modules.reporting === true
      ? new Reporting({ keptMs: 0, logError: () => warnings.push('Warning: the history could not be read.') })
      : null;
  const board = await buildBoard(deps, team, {
    logError: () => warnings.push('Warning: part of the board could not be read.'),
    ...(deps.config.modules.release === true
      ? {
          learn: (of: string | null) =>
            boardLearn(deps, of).catch((error: unknown) => {
              if (!(error instanceof PortUnavailableError)) throw error;
              return undefined;
            }),
        }
      : {}),
    symptoms: {
      ...(reporting
        ? {
            unplanned: async (): Promise<SymptomsInput['unplanned']> => {
              const read = await reporting.flow(deps, team);
              const trend = read.flow?.trends.find((one) => one.id === 'defects-raised');
              return trend && trend.word !== 'n/a' ? trend.word : 'n/a';
            },
          }
        : {}),
    },
  });
  return { symptoms: board.symptoms as Symptoms, warnings };
}
