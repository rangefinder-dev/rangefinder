import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

export interface GuidanceFile {
  repo: string;
  name: string;
  text: string;
}

export interface Guidance {
  files: GuidanceFile[];
  /** What could not be read or had to be cut. Shown to the person, never hidden. */
  problems: string[];
}

export const GUIDANCE_DIR = '.rangefinder';
const MAX_FILES = 20;
const MAX_CHARS = 64_000;

/**
 * Standing guidance lives in each repo, under .rangefinder/, as markdown: architecture rules, the
 * simplest-approach default, what to reuse. The agent and the checks read the same files.
 * Links are not followed, so a repo cannot point the reader at files outside itself.
 */
export async function readGuidance(repoDirs: readonly string[]): Promise<Guidance> {
  const files: GuidanceFile[] = [];
  const problems: string[] = [];
  for (const dir of repoDirs) {
    const repo = basename(resolve(dir));
    let names: string[];
    try {
      const entries = await readdir(join(dir, GUIDANCE_DIR), { withFileTypes: true });
      names = entries
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
        .map((e) => e.name)
        .sort();
    } catch {
      names = [];
    }
    if (names.length === 0) {
      problems.push(`${repo} has no ${GUIDANCE_DIR} guidance.`);
      continue;
    }
    if (names.length > MAX_FILES) {
      problems.push(
        `${repo} has more than ${MAX_FILES} guidance files; only the first ${MAX_FILES} are used.`,
      );
    }
    for (const name of names.slice(0, MAX_FILES)) {
      try {
        let text = await readFile(join(dir, GUIDANCE_DIR, name), 'utf8');
        if (text.length > MAX_CHARS) {
          problems.push(`${repo}: ${name} is longer than ${MAX_CHARS} characters and was cut.`);
          text = text.slice(0, MAX_CHARS);
        }
        files.push({ repo, name, text });
      } catch {
        problems.push(`${repo}: ${name} could not be read.`);
      }
    }
  }
  return { files, problems };
}
