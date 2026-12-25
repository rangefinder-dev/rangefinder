import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Builds what the server runs from (the packages, then the web app) so the tests are of the code
 * as it stands. E2E_SKIP_BUILD=1 reuses what is already built, for a quick re-run.
 */
export default function globalSetup(): void {
  const dist = join(root, 'packages/web/dist/index.html');
  if (process.env.E2E_SKIP_BUILD === '1' && existsSync(dist)) return;
  execFileSync('pnpm', ['exec', 'tsc', '-b'], { cwd: root, stdio: 'inherit' });
  execFileSync('pnpm', ['--filter', '@rangefinder-dev/web', 'build'], { cwd: root, stdio: 'inherit' });
}
