import { ConfigError, chooseTeam, type Deps } from '@rangefinder-dev/compose';
import type { Symptoms, SymptomsInput } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { boardLearn, buildBoard, Reporting } from '@rangefinder-dev/server';
import type { Lines } from './plan-commands.js';

/**
 * `rangefinder check --symptoms`: what the data shows of the book's symptoms (chapter 25), each with
 * its chapter, and n/a where it cannot tell. Read-only and made without a model. It is the walk's
 * own list, from the same reading: nothing is written and no person is named.
 */
export async function symptomsCommand(
  deps: Deps,
  options: { team: string | undefined; json: boolean },
): Promise<Lines> {
  if (deps.config.modules.boardSummary !== true) {
    throw new ConfigError(
      'The board is switched off here: set modules.boardSummary to true in the config, because the symptoms are read from it (docs/board.md).',
    );
  }
  const err: string[] = [];
  const team = chooseTeam(deps.config, options.team);
  const reporting =
    deps.config.modules.reporting === true
      ? new Reporting({ keptMs: 0, logError: () => err.push('Warning: the history could not be read.') })
      : null;
  const board = await buildBoard(deps, team, {
    logError: () => err.push('Warning: part of the board could not be read.'),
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
  const symptoms = board.symptoms as Symptoms;
  if (options.json) return { out: [JSON.stringify(symptoms, null, 2)], err };
  return {
    out: [
      'Symptoms seen in your data',
      '',
      ...symptoms.rows.map((row) => `- ${row.label} (chapter ${row.chapter}): ${row.says}`),
      '',
      symptoms.note,
    ],
    err,
  };
}
