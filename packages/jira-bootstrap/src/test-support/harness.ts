import { run } from '../run.js';
import { EMAIL, type FakeJira, SENTINEL_TOKEN } from './fake-jira.js';

export interface Ran {
  code: number;
  out: string[];
  err: string[];
  sleeps: number[];
  files: Record<string, string>;
  text: string;
}

/** Runs the script against a fake site, with the sentinel credentials in the default variables. */
export async function runAgainst(
  jira: FakeJira,
  args: string[],
  env: Record<string, string | undefined> = {
    JIRA_BOOTSTRAP_EMAIL: EMAIL,
    JIRA_BOOTSTRAP_TOKEN: SENTINEL_TOKEN,
  },
  /** Files that exist already, and keep what is written to them across runs. */
  files: Record<string, string> = {},
): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const code = await run(args, {
    fetch: jira.fetch,
    env,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    writeFile: (path, text, overwrite) => {
      if (path in files && !overwrite) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files[path] = text;
    },
  });
  return { code, out, err, sleeps, files, text: [...out, ...err].join('\n') };
}

/** The classic mapping, which these tests were written for; the book's has its own tests. */
export const BASE = [
  '--site',
  'https://example.atlassian.net',
  '--project',
  'RF',
  '--mapping',
  'feature-epic',
];
