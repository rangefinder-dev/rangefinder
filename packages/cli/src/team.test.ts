import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { contextCommand, InputError, planCheckCommand, planTasksCommand } from './plan-commands.js';
import { reviewCommand } from './review-command.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
/** An instance set up for a team that owns none of the sample slices. */
const otherTeam = (): Deps => compose({ ...loadConfig(DEMO), owningTeam: 'Some Other Team' });
const planFile = (): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-team-')), 'plan.json');
  writeFileSync(
    path,
    JSON.stringify({ version: 1, sliceKey: 'CLAIM-2', approach: 'a', examples: [], tasks: [], flag: null }),
  );
  return path;
};

test("another team's slice does not exist for the commands, as it does not for the web app", async () => {
  const deps = otherTeam();
  const before = (await deps.tracker.listTasks('CLAIM-2')).tasks.length;
  await expect(contextCommand(deps, 'CLAIM-2', [])).rejects.toThrow(InputError);
  await expect(
    planCheckCommand(deps, 'CLAIM-2', {
      file: planFile(),
      guidanceDirs: [],
      useModel: false,
      json: false,
      record: true,
    }),
  ).rejects.toThrow(/not found/);
  await expect(planTasksCommand(deps, 'CLAIM-2', { file: planFile(), apply: true })).rejects.toThrow(
    /not found/,
  );
  expect((await deps.tracker.listTasks('CLAIM-2')).tasks.length).toBe(before);
});

test("a review never takes in another team's slice, named or mentioned", async () => {
  const deps = otherTeam();
  const options = { useModel: false, publish: false, json: true };
  await expect(
    reviewCommand(deps, 'insurer/claims-service#42', { ...options, slice: 'CLAIM-1' }),
  ).rejects.toThrow(/not found/);
  const lines = await reviewCommand(deps, 'insurer/claims-service#42', options);
  expect(JSON.parse(lines.out.join('\n')).sliceKey).toBeNull();
});
