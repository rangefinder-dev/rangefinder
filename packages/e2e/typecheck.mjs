// Types of the e2e package. It imports the adapters' test support (fake Jira, GitHub), which the
// packages' own builds leave out and so never check: an error there fails this run too.
import { spawnSync } from 'node:child_process';

const run = spawnSync('pnpm', ['exec', 'tsc', '--noEmit', '-p', '.', '--pretty', 'false'], {
  encoding: 'utf8',
});
const lines = `${run.stdout}${run.stderr}`.split('\n').filter((line) => /error TS\d+/.test(line));
for (const line of lines) console.error(line);
if (lines.length > 0 || run.status !== 0) process.exit(1);
console.log('e2e types ok');
