// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('.', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('what the web app imports from core', () => {
  // The web app is built and tested against core's browser-safe entry only. The package root resolves
  // on a machine that has built core, and fails on one that has not (as in the build's test step).
  it('is only the model entry, never the package root', () => {
    const offenders = files(src).filter((path) =>
      /from\s+['"]@rangefinder-dev\/core['"]/.test(readFileSync(path, 'utf8')),
    );
    expect(offenders.map((path) => path.slice(src.length))).toEqual([]);
  });
});
