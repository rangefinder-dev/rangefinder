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
): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const files: Record<string, string> = {};
  const code = await run(args, {
    fetch: jira.fetch,
    env,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    writeNewFile: (path, text) => {
      if (path in files) throw new Error('exists');
      files[path] = text;
    },
  });
  return { code, out, err, sleeps, files, text: [...out, ...err].join('\n') };
}

export const BASE = ['--site', 'https://example.atlassian.net', '--project', 'RF'];
