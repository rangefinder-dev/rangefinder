import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain JavaScript modules with no declarations
import { build } from '../scripts/build.mjs';
// @ts-expect-error plain JavaScript modules with no declarations
import { serve } from '../scripts/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Builds the site to dist/ and serves it on a port the tests are told of. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  build({ out: join(root, 'dist'), base: '/' });
  const { server, port } = await serve(join(root, 'dist'), 0);
  process.env.SITE_URL = `http://127.0.0.1:${port}`;
  return async () => {
    server.close();
  };
}
