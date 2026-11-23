import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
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

/** A checked-out repo and the name it goes by, which is what its guidance is labelled with. */
export interface NamedRepoDir {
  name: string;
  dir: string;
}

export const GUIDANCE_DIR = '.rangefinder';
const MAX_FILES = 20;
const MAX_CHARS = 64_000;
/** Bytes read from any one file: enough for MAX_CHARS of any text, and no more. */
const MAX_READ_BYTES = 4 * MAX_CHARS;
/** Across every repo named: guidance is read by people and sent to a model. */
const MAX_TOTAL_CHARS = 1_000_000;

/** A name fit to show in a message or a label: one line, no control characters. */
const plain = (name: string): string =>
  name
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()
    .slice(0, 100) || 'repo';

/**
 * Standing guidance lives in each repo, under .rangefinder/, as markdown: architecture rules, the
 * simplest-approach default, what to reuse. The agent and the checks read the same files.
 * Links are never followed, neither the folder nor a file in it, so a repo cannot point the reader
 * at anything outside itself.
 */
export async function readGuidance(repoDirs: readonly (string | NamedRepoDir)[]): Promise<Guidance> {
  const files: GuidanceFile[] = [];
  const problems: string[] = [];
  let total = 0;

  for (const given of repoDirs) {
    const dir = typeof given === 'string' ? given : given.dir;
    // The name the caller knows the repo by, when it has one: a folder can be called anything, and
    // two checkouts can share a folder name.
    const repo = plain(typeof given === 'string' ? basename(resolve(dir)) : given.name);
    const folder = join(dir, GUIDANCE_DIR);
    let names: string[] = [];
    try {
      if ((await lstat(folder)).isDirectory()) {
        const entries = await readdir(folder, { withFileTypes: true });
        names = entries
          .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
          .map((e) => e.name)
          .sort();
      }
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
      if (total >= MAX_TOTAL_CHARS) {
        problems.push(
          `The guidance limit of ${MAX_TOTAL_CHARS} characters was reached; ${repo} and anything after it was left out in part.`,
        );
        return { files, problems };
      }
      const read = await readStart(join(folder, name));
      if (read === null) {
        problems.push(`${repo}: ${plain(name)} could not be read.`);
        continue;
      }
      let text = read.text;
      if (read.more || text.length > MAX_CHARS) {
        problems.push(`${repo}: ${plain(name)} is longer than ${MAX_CHARS} characters and was cut.`);
        text = text.slice(0, MAX_CHARS);
      }
      text = text.slice(0, MAX_TOTAL_CHARS - total);
      total += text.length;
      files.push({ repo, name: plain(name), text });
    }
  }
  return { files, problems };
}

/** The start of a regular file, without following a link and without loading the rest. */
async function readStart(path: string): Promise<{ text: string; more: boolean } | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const buffer = Buffer.allocUnsafe(Math.min(MAX_READ_BYTES, info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return { text: buffer.subarray(0, bytesRead).toString('utf8'), more: info.size > bytesRead };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}
