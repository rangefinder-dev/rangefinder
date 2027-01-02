import { z } from 'zod';

export interface Args {
  /** The site's origin, such as https://name.atlassian.net. */
  site: string;
  project: string;
  apply: boolean;
  sampleIssues: boolean;
  /** Replace the --config-out file where it exists. */
  forceConfig: boolean;
  configOut: string | null;
  /** The NAMES of the variables that hold the credentials used here. */
  emailEnv: string;
  tokenEnv: string;
  teams: string[];
  versions: string[];
  /** How features, slices and tasks lie on the issue types: the book's (slice-epic) unless told otherwise. */
  mapping: 'slice-epic' | 'feature-epic' | 'feature-link';
}

export type ParsedArgs = { ok: true; args: Args } | { ok: false; problem: string };

export const USAGE = `Usage: rangefinder-jira-bootstrap --site https://NAME.atlassian.net --project KEY [options]

Prepares a Jira project for Rangefinder. A dry run unless --apply is given.

  --site URL            the site, https, no path (required)
  --project KEY         the project key (required)
  --apply               make the changes (without it, nothing is changed)
  --team NAME           an owning team; repeat for each
  --version NAME        a project version to create; repeat for each
  --sample-issues       create a few labelled sample issues, once
  --mapping NAME        slice-epic (default, the book's: Initiative = feature, Epic = slice, Task = task) or
                        feature-epic (Epic = feature, Story = slice, Sub-task = task) or
                        feature-link (Epic = feature, Story = slice, Task = task tied to its slice by a link); written to the config
  --config-out PATH     write the config fragment here (with --apply; a dry run only prints it);
                        an existing file is not replaced unless --force-config is given
  --force-config        replace the --config-out file if it is there
  --email-env NAME      the variable holding the admin's email (default JIRA_BOOTSTRAP_EMAIL)
  --token-env NAME      the variable holding the admin's API token (default JIRA_BOOTSTRAP_TOKEN)
  --help                this text`;

const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const ProjectKey = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
/** A name that goes into Jira: one line, as it will be shown. */
const Name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/);

const VALUE_FLAGS = new Set([
  '--site',
  '--project',
  '--team',
  '--version',
  '--config-out',
  '--email-env',
  '--token-env',
  '--mapping',
]);
const SWITCHES = new Set(['--apply', '--sample-issues', '--force-config']);

/**
 * The command line, checked. A refusal names the flag and what is wrong, and never repeats a value
 * that may be a secret pasted in the wrong place.
 */
export function parseArgs(argv: string[]): ParsedArgs {
  const values = new Map<string, string[]>();
  const on = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] as string;
    if (SWITCHES.has(flag)) {
      on.add(flag);
    } else if (VALUE_FLAGS.has(flag)) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || (value.startsWith('--') && VALUE_FLAGS.has(value))) {
        return { ok: false, problem: `${flag} needs a value` };
      }
      i += 1;
      values.set(flag, [...(values.get(flag) ?? []), value]);
    } else {
      return { ok: false, problem: `unknown option ${flag.slice(0, 40).replace(/[^\x21-\x7e]/g, '?')}` };
    }
  }
  const one = (flag: string): string | undefined => {
    const all = values.get(flag);
    return all ? all[all.length - 1] : undefined;
  };

  const siteText = one('--site');
  if (siteText === undefined) return { ok: false, problem: '--site is required' };
  let site: URL;
  try {
    site = new URL(siteText);
  } catch {
    return { ok: false, problem: '--site must be a URL such as https://NAME.atlassian.net' };
  }
  if (site.protocol !== 'https:') return { ok: false, problem: '--site must use https' };
  if (site.username || site.password) return { ok: false, problem: '--site must not contain credentials' };
  if (site.pathname !== '/' || site.search || site.hash) {
    return { ok: false, problem: '--site must be the site address only, with no path' };
  }

  const project = one('--project');
  if (project === undefined) return { ok: false, problem: '--project is required' };
  if (!ProjectKey.safeParse(project).success) {
    return { ok: false, problem: '--project must be a Jira project key such as CLAIM (capital letters)' };
  }

  const emailEnv = one('--email-env') ?? 'JIRA_BOOTSTRAP_EMAIL';
  const tokenEnv = one('--token-env') ?? 'JIRA_BOOTSTRAP_TOKEN';
  for (const [flag, value] of [
    ['--email-env', emailEnv],
    ['--token-env', tokenEnv],
  ] as const) {
    if (!EnvName.safeParse(value).success) {
      return { ok: false, problem: `${flag} must be the name of an environment variable, not its value` };
    }
  }

  const mapping = one('--mapping') ?? 'slice-epic';
  if (mapping !== 'slice-epic' && mapping !== 'feature-epic' && mapping !== 'feature-link') {
    return { ok: false, problem: '--mapping must be slice-epic, feature-epic or feature-link' };
  }

  const teams: string[] = [];
  const versions: string[] = [];
  for (const [flag, list] of [
    ['--team', teams],
    ['--version', versions],
  ] as const) {
    for (const value of values.get(flag) ?? []) {
      const name = Name.safeParse(value);
      if (!name.success) return { ok: false, problem: `${flag} must be one line of 1 to 100 characters` };
      if (!list.some((seen) => seen.toLowerCase() === name.data.toLowerCase())) list.push(name.data);
    }
  }

  return {
    ok: true,
    args: {
      site: site.origin,
      project,
      apply: on.has('--apply'),
      sampleIssues: on.has('--sample-issues'),
      forceConfig: on.has('--force-config'),
      configOut: one('--config-out') ?? null,
      emailEnv,
      tokenEnv,
      teams,
      versions,
      mapping,
    },
  };
}
