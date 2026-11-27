import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Every temporary directory a test makes goes under one directory for the run, which is removed when the
 * run ends. Without this a full run leaves hundreds of `rf-*` directories behind in the system temporary
 * directory, and they add up to gigabytes on a machine that runs the suite often.
 */
export default function setup(): () => void {
  const before = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  const run = mkdtempSync(join(tmpdir(), 'rangefinder-test-run-'));
  // Workers are started after this and inherit it; os.tmpdir() reads TMPDIR (TMP and TEMP on Windows).
  process.env.TMPDIR = run;
  process.env.TMP = run;
  process.env.TEMP = run;
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(run, { recursive: true, force: true, maxRetries: 3 });
  };
}
