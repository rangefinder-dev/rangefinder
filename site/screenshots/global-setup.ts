import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

/** Builds the packages and the web app the shots are taken of. SHOTS_SKIP_BUILD=1 reuses what is built. */
export default function globalSetup(): void {
  if (process.env.SHOTS_SKIP_BUILD === '1' && existsSync(join(root, 'packages/web/dist/index.html'))) return;
  execFileSync('pnpm', ['exec', 'tsc', '-b'], { cwd: root, stdio: 'inherit' });
  execFileSync('pnpm', ['--filter', '@rangefinder-dev/web', 'build'], { cwd: root, stdio: 'inherit' });
}
