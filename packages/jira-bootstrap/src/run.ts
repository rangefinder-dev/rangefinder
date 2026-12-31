import { type Args, parseArgs, USAGE } from './args.js';
import { Client, NotAllowed, Unreachable } from './client.js';
import { buildFragment, type Facts } from './fragment.js';
import {
  type Ctx,
  guard,
  issueTypesStep,
  linkTypesStep,
  neededByStep,
  openingStep,
  owningTeamStep,
  sampleIssuesStep,
  statusesStep,
  versionsStep,
} from './steps.js';

export interface RunDeps {
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Writes a file. Without `overwrite` it must not exist yet, and throws with code EEXIST where it does. */
  writeFile: (path: string, text: string, overwrite: boolean) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** Removes the credentials from a line, should one ever reach it. A last guard: nothing prints them. */
function scrubber(secrets: string[]): (line: string) => string {
  const worth = secrets.filter((s) => s.length >= 4);
  return (line) => worth.reduce((text, secret) => text.split(secret).join('[removed]'), line);
}

/** The whole run. Returns the exit code: 0 done (manual steps are not failures), 1 could not start or finish, 2 usage. */
export async function run(argv: string[], deps: RunDeps): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.out(USAGE);
    return 0;
  }
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    deps.err(`rangefinder-jira-bootstrap: ${parsed.problem}`);
    deps.err('Run with --help for the options.');
    return 2;
  }
  const args = parsed.args;
  const email = deps.env[args.emailEnv];
  const token = deps.env[args.tokenEnv];
  const missing = [
    ...(email === undefined || email === '' ? [args.emailEnv] : []),
    ...(token === undefined || token === '' ? [args.tokenEnv] : []),
  ];
  if (missing.length > 0 || email === undefined || token === undefined) {
    deps.err(
      `rangefinder-jira-bootstrap: set the environment variable${missing.length > 1 ? 's' : ''} ${missing.join(' and ')} (their names are given here; the values are never printed).`,
    );
    return 1;
  }
  const scrub = scrubber([token, email, Buffer.from(`${email}:${token}`).toString('base64')]);
  const say = (line: string) => deps.out(scrub(line));
  try {
    return await bootstrap(args, email, token, say, deps, scrub);
  } catch (error) {
    // Anything unexpected: one line, with no request and no secret in it.
    const why =
      error instanceof NotAllowed || error instanceof Unreachable ? error.message : 'an unexpected error';
    deps.err(scrub(`rangefinder-jira-bootstrap stopped: ${why}`));
    return 1;
  }
}

async function bootstrap(
  args: Args,
  email: string,
  token: string,
  say: (line: string) => void,
  deps: RunDeps,
  scrub: (line: string) => string,
): Promise<number> {
  const client = new Client({
    site: args.site,
    email,
    token,
    fetch: deps.fetch,
    readOnly: !args.apply,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  const facts: Facts = {
    baseUrl: args.site,
    projectKey: args.project,
    mapping: args.mapping,
    issueTypes: {},
    statusMap: [],
    manual: [],
    dryRun: !args.apply,
  };
  const ctx: Ctx = {
    client,
    args,
    say,
    facts,
    project: { id: '', key: args.project, teamManaged: null },
    counts: { created: 0, wouldCreate: 0, manual: 0 },
  };

  say(
    args.apply
      ? `Rangefinder Jira bootstrap: APPLY. Changes are made, each one read back.`
      : `Rangefinder Jira bootstrap: DRY RUN. Nothing is changed. Add --apply to make the changes listed as "would create".`,
  );
  say(`Site ${args.site}, project ${args.project}. It makes only the requests it needs, to this site alone.`);
  say('');

  const opening = await openingStep(ctx);
  if (opening === null) return 1;

  await guard(ctx, '2. Issue types', () => issueTypesStep(ctx, opening));
  await guard(ctx, '3. The owning team field', () => owningTeamStep(ctx, opening));
  await guard(ctx, '4. The needed-by date field', () => neededByStep(ctx, opening));
  await guard(ctx, '5. Statuses', () => statusesStep(ctx));
  await guard(ctx, '6. Link types', () => linkTypesStep(ctx));
  await guard(ctx, '7. Versions', () => versionsStep(ctx));
  await guard(ctx, '8. Sample issues', () => sampleIssuesStep(ctx, opening));

  say('');
  say('9. The config');
  const fragment = buildFragment(facts);
  let code = 0;
  const printFragment = () => {
    say('');
    for (const line of fragment.trimEnd().split('\n')) say(line);
  };
  if (args.configOut === null) {
    say(
      '   Put this under the top of a config file in config/local/ (it is git-ignored). It holds no secret.',
    );
    printFragment();
  } else if (!args.apply) {
    // A dry run changes nothing, and that includes the file.
    say(`   A dry run does not write ${args.configOut}. The fragment as it stands now:`);
    printFragment();
  } else {
    try {
      deps.writeFile(args.configOut, scrub(fragment), args.forceConfig);
      say(`   Written to ${args.configOut}${args.forceConfig ? ' (replacing it)' : ''}. It holds no secret.`);
    } catch (error) {
      const exists = (error as { code?: unknown } | undefined)?.code === 'EEXIST';
      deps.err(
        exists
          ? `rangefinder-jira-bootstrap: ${args.configOut} already exists and was not changed. Run again with --force-config to replace it, or give another --config-out. The fragment follows.`
          : `rangefinder-jira-bootstrap: ${args.configOut} could not be written. The fragment follows.`,
      );
      printFragment();
      code = 1;
    }
  }

  say('');
  say(
    args.apply
      ? `Done: ${ctx.counts.created} created, ${ctx.counts.manual} to do by hand.`
      : `Dry run done: ${ctx.counts.wouldCreate} would be created, ${ctx.counts.manual} to do by hand. Nothing was changed.`,
  );
  return code;
}
