// Types of the e2e package. It imports the adapters' test support (fake Jira, GitHub), which the
// packages' own builds leave out and so never check; where that code has type errors of its own
// they are listed, not failed on. Errors in this package fail the run.
import { spawnSync } from 'node:child_process';

const run = spawnSync('pnpm', ['exec', 'tsc', '--noEmit', '-p', '.', '--pretty', 'false'], {
  encoding: 'utf8',
});
const lines = `${run.stdout}${run.stderr}`.split('\n').filter((line) => /error TS\d+/.test(line));
const own = lines.filter((line) => !line.includes('/test-support/'));
const borrowed = lines.filter((line) => line.includes('/test-support/'));
for (const line of borrowed) console.warn(`(not ours, not failing) ${line}`);
for (const line of own) console.error(line);
if (own.length > 0) process.exit(1);
console.log(
  `e2e types ok (${borrowed.length} error${borrowed.length === 1 ? '' : 's'} in the adapters' test support, which is not checked elsewhere)`,
);
