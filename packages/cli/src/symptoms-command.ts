import type { Deps } from '@rangefinder-dev/compose';
import { readSymptoms } from '@rangefinder-dev/server';
import type { Lines } from './plan-commands.js';

/**
 * `rangefinder check --symptoms`: what the data shows of the book's symptoms, and n/a where it
 * cannot tell. Read-only and made without a model. It is the walk's
 * own list, from the same reading: nothing is written and no person is named.
 */
export async function symptomsCommand(
  deps: Deps,
  options: { team: string | undefined; json: boolean },
): Promise<Lines> {
  const { symptoms, warnings: err } = await readSymptoms(deps, { team: options.team });
  if (options.json) return { out: [JSON.stringify(symptoms, null, 2)], err };
  return {
    out: [
      'Symptoms seen in your data',
      '',
      ...symptoms.rows.map((row) => `- ${row.label}: ${row.says}`),
      '',
      symptoms.note,
    ],
    err,
  };
}
