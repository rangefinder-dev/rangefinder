import { parseArgs } from 'node:util';
import {
  BadTeamError,
  CONFIG_TEXT_ENV,
  ConfigError,
  chooseTeam,
  composeLive,
  loadConfig as loadConfigFile,
  loadConfigText,
  makeTelemetryHub,
  measuredStore,
  openConfiguredStore,
  type PlatformLimits,
  type PlatformTelemetryFile,
  plainExporterFetch,
  platformLimitsFromFile,
  type RangefinderConfig,
  RangefinderConfigSchema,
  type TelemetryFile,
  type TelemetryHub,
  TenantExporterPolicy,
  telemetryRecorder,
} from '@rangefinder-dev/compose';
import { type SlicesResponse, stageWritten, workKind } from '@rangefinder-dev/core';
import {
  type AdapterKind,
  type Clock,
  formatLogLine,
  logFormatOf,
  PortUnavailableError,
  SliceStoriesRefusedError,
} from '@rangefinder-dev/ports';
import {
  boardLearn,
  boardMessage,
  buildBoard,
  buildDiagnostics,
  DEV_VERSION,
  type Diagnostics,
  ErrorJournal,
  journalOver,
  listSliceSummaries,
  type PlatformServing,
  type SignupServing,
  StartupError,
  startServer,
} from '@rangefinder-dev/server';
import {
  acquireStoreLock,
  newKey,
  type PlatformStore,
  type Store,
  type StoreLock,
  StoreLockedError,
} from '@rangefinder-dev/store';
import { auditCommand } from './audit-command.js';
import { auditLogCommand } from './audit-log-command.js';
import {
  type CheckReport,
  checkParts,
  checkSetup,
  configFailure,
  formatCheck,
  inUse,
  secretsOf,
  withoutSecrets,
} from './check.js';
import { useColour } from './check-draw.js';
import { describeSettings, exportSettings } from './check-settings.js';
import { checkTenant } from './check-tenant.js';
import { cloudHandoffCommand } from './cloud-handoff-command.js';
import { diagnoseCommand } from './diagnose-command.js';
import { EmailUsageError, emailCommand } from './email-command.js';
import { handoffCommand } from './handoff-command.js';
import { jobsCommand } from './jobs-command.js';
import { learnDueCommand } from './learn-command.js';
import {
  contextCommand,
  InputError,
  planCheckCommand,
  planDraftCommand,
  planTasksCommand,
} from './plan-commands.js';
import {
  evidenceReportCommand,
  evidenceShowCommand,
  releasePackCommand,
  releaseShowCommand,
} from './release-commands.js';
import { capitalisationCommand, flowCommand, reportCommand } from './reporting-commands.js';
import { reviewCommand } from './review-command.js';
import { roadmapCommand } from './roadmap-command.js';
import { specifyCheckCommand, specifyShowCommand } from './specify-commands.js';
import { symptomsCommand } from './symptoms-command.js';
import { TelemetryUsageError, telemetryCommand } from './telemetry-command.js';
import { openPlatform, platformDeployment, tenantsCommand, UsageError } from './tenants-command.js';
import { tokensCommand } from './tokens-command.js';

export interface Io {
  out(line: string): void;
  err(line: string): void;
  env: Record<string, string | undefined>;
  /** Whether `out` goes to a terminal. Left out, it is taken not to: nothing is coloured unasked. */
  isTTY?: boolean;
  /** Asks the person a yes or no question. Present only where there is a terminal to ask on. */
  confirm?: (question: string) => Promise<boolean>;
  /** What time it is, for the sample data and the commands read on it. Left out: the real clock. Tests pass one. */
  clock?: Clock;
}

const USAGE = `Usage: rangefinder <command> [options]

Commands:
  slices                       List the slices in flight
  check                        Try each configured integration, reading only, and say what works.
                               --platform F --tenant ID does it for one tenant of a shared server
  diagnostics                  Print what to send when something differs from the fakes: versions, the
                               shape of the config, the check's results. Secrets and addresses are taken out
  context <slice>              Print what to give your agent to get a plan for the slice
  plan draft <slice>           Have the configured agent read the checked-out repos and print a plan.
                               Needs plan.draft in the config (with plan.serverDraft, drafting is
                               started from the slice's page). Keeps, checks and approves nothing
  plan check <slice> --file F  Check a plan against the slice. Advises; changes nothing
  plan tasks <slice> --file F  Show the tasks a plan would create; --apply creates them and records your approval
  diagnose <incident>          The first ten minutes of an incident: what changed lately, when it started,
                               the errors in --file, and what it left behind, with no model. With an agent
                               configured, its hypotheses follow, marked as from a model (--no-model
                               leaves it out). --build owner/name does the same for a red main-line
                               build. Reads only; logs and measures are not read
  hand-off <ticket>            Hand a slice (or, with --slice S, one of its tasks) to your own agent, in a
                               worktree of your checkout on a branch of its own. --paste writes the
                               pack for you to give to your agent and starts none. --discard removes
                               the worktree and branch, asking first (--yes where there is no
                               terminal); commits not pushed are lost. --comment "why" answers the
                               gate; --another starts a second one. Never pushes, opens a pull request or moves a ticket
                               --cloud sends the pack to cloud-agents instead (handoff.cloud),
                               which runs it, pushes the branch and opens the draft pull request;
                               --cloud --check reads how that run stands and writes its end on the ticket
  specify show <slice>         Print the slice's specification and the eight ready conditions
  specify check <slice>        Say which of the eight ready conditions the slice meets, and why.
                               Advises; changes nothing
  review <owner/name#N>        Review a pull request. Advises; --publish leaves comments, nothing more
  board                        Print the walk-the-board summary; --send posts it to the team's chat
  audit                        Point out tickets that may not need to be open. Reads only; changes nothing
  evidence report --slice K --junit F... --environment E --flag on|off|n/a
                               For a build: read JUnit files and keep, on the slice, what the tests
                               tagged with its examples show. Writes evidence and nothing else
  evidence show <slice>        Print a slice's proof: examples against environments, flag, dark label
  release show <version>       Print a release (a fix version): proved and ready, dark and safe, neither
  release pack <version>       Print the release's three documents; --out writes them as files.
                               Decides nothing: the decision is the release owner's, in the app
  report                       Print the five-part report as Markdown: delivered, in progress, forecast,
                               decisions needed, what has changed. --out writes it to a file.
                               --since D --checkpoint prints the six weeks from D beside the six before.
                               Needs modules.reporting. Reads only
  flow                         Print the flow measures: throughput, cycle time, work in progress,
                               ageing, rework, the DORA five and a forecast. Needs modules.reporting
  capitalisation               Print where the days in progress went: by slice, by feature and by kind
                               of work, as a share. Advice only, never by person. Needs modules.reporting
  roadmap                      Print the roadmap: what is being built now, what is next and what is
                               asked for, in the tracker's order. --markdown prints it to share.
                               Reads only. On with the boards unless modules.roadmap is false
  learn due                    Print the slices released whose review date has come and that have no
                               Learn decision, with what each was expected to show. Sends nothing.
                               Needs modules.release. Reads only
  audit-log verify             Check the tenant audit log's hash chain and print the first broken row, if any. Exits 6 when
                               it does not hold. Reads only (not "audit", which looks at tickets)
  audit-log export             Print every row of the tenant audit log, oldest first (--format csv or json). Reads only
  jobs list                    List the runs of a model or an agent that a server started and keeps in its store
                               (the plan check's model pass, a long draft, the scheduled document check)
  jobs show <id>               Print one: where it stands and, when done, what it found. Reads only
  jobs cancel <id>             Cancel one that waits or runs (the server stops it within seconds). The only
                               thing the jobs commands write; they never start a job
  tokens list                  List access tokens for the read API: id, state, label, scopes, expiry, last use
                               (never a secret)
  tokens create --label <words> --scope <scope> [--scope ...] --days <1-365> [--rate <a minute>] [--cidr <range>]
                               Make one and print it ONCE (a hash is kept). Needs api.tokens: true. Read scopes only
  tokens revoke <id>           Stop one at once; the history keeps the record
  settings export              Print the settings that can be changed in the app, as in use now, as YAML
                               that could be pasted into the config file. Never a secret
  tenants import <config>      Take an existing config in as a tenant of a multi-tenant deployment, keeping its
                               store file: needs --platform, --id and --host (repeatable), and the old store
                               key in its environment variable, which is sealed under the platform key
  tenants list                 Print the tenants: id, status, hosts, where each is kept
  tenants approve <id>         Approve a tenant that someone asked for through sign-up and that waits (needs --platform)
  tenants reject <id>          Turn it down: it is removed and its address is free again (needs --platform)
  tenants expire               Remove sign-ups that waited longer than signup.pendingTtlDays for approval (needs --platform)
  tenants usage                Print each tenant's outbound and model budgets (used of limit) and the limits set
                               for it (needs --platform). Set limits from the platform admin page
  tenants suspend <id>         Make a tenant answer 503 until it is resumed. Keeps all its data
  tenants resume <id>          Let a suspended tenant answer again
  tenants rotate-key           Seal every tenant's data key again under a new platform key, in one transaction,
                               then check each opens: needs --platform and --new-key-env (--old-key-env
                               defaults to the platform file's store.keyEnv). --dry-run changes nothing
  tenants rotate-data-key <id> Change one tenant's own data key: seal what its store holds under a new one, in one
                               transaction, then make it current (needs --platform; the tenant must be suspended
                               or the server stopped). --dry-run counts what would be sealed and changes nothing
  email test --to ADDRESS      Send ONE fixed test message through the configured email sender (email, or
                               platform.email with --platform), to the address you typed, and say whether the
                               provider took it. Only when you run it. Never prints the key or the address
  telemetry test               Send ONE test metric to the collector the file names (telemetry, or
                               platform.telemetry with --platform) and say in a fixed word whether it was
                               taken. Only when you run it. Never prints the headers or the path.
                               With --platform FILE --tenant ID: the same for that tenant's own exporter
  telemetry status             What is set, and with --platform what the platform store recorded of each exporter
  store new-key                Print a fresh key for the store (docs/settings.md). Keep it somewhere safe:
                               without it the secrets in the store cannot be read
  serve                        Start the web app and API

Options:
  --config <path>    Config file (default: $RANGEFINDER_CONFIG, or the config itself as
                     YAML in $RANGEFINDER_CONFIG_YAML, which wins). "serve" requires one;
                     the others fall back to the demo in config/demo.yaml
  --platform <path>  The platform config file of a deployment serving several tenants (default:
                     $RANGEFINDER_PLATFORM). "serve" uses it in place of --config; "tenants" needs it
  --tenant <id>      With "check": check one tenant of the platform (--platform), as its Setup check page
                     does: reads only, through the tenant's own guarded fetch, never sends the agent a prompt
  --to <address>     With "email test": the one address to send the test message to
  --id <id>          With "tenants import": the new tenant's id (lower case letters, digits, hyphens)
  --host <name>      With "tenants import": a host name for the tenant. Repeatable
  --name <text>      With "tenants import": a display name for the tenant (default: the id)
  --old-key-env <NAME>  With "tenants rotate-key": the variable holding the current platform key
  --new-key-env <NAME>  With "tenants rotate-key": the variable holding the new platform key
  --dry-run          With "tenants rotate-key": do and check everything, then roll it back.
                     With "tenants rotate-data-key": count and check, change nothing
  --guidance <dir>   A checked-out repo whose .rangefinder/ guidance to include. Repeatable
  --file <path>      With "plan check" and "review": the plan, or the agent's reply containing it
  --since <day>      With "report": the first day of the period, as YYYY-MM-DD. Default: the start
                     of the last whole week (a Monday, in UTC). With --checkpoint: the day the team began
  --checkpoint       With "report" and --since: the six whole weeks from that day beside the six before:
                     cycle time, throughput, weeks over a limit, rework, defects and the unplanned share.
                     Report only: no score, and never per person
  --team <name>      With "slices", "board", "audit", "report", "flow", "capitalisation", "roadmap" and "learn due": the team to show; "*" for every team.
                     Default: defaultTeam from the config
  --slice <key>      With "review": the slice the change belongs to, when it cannot be found.
                     With "evidence report": the slice the evidence is for
  --junit <path>     With "evidence report": a JUnit XML file, a directory of them, or a pattern.
                     Repeatable, or several after one
  --environment <e>  With "evidence report": where the tests ran, one of release.environments
  --flag on|off|n/a  With "evidence report": the slice's flag during the run. Required. n/a is
                     for a slice that has no flag, and proves only where release.flagLevel is none
  --whole-suite      With "evidence report" and --flag off: these files are the whole suite, so
                     how the tests outside the slice's examples did is recorded as the system's
  --at <time>        With "evidence report": when the tests ran, if not now. Never in the future
  --commit <sha>     With "evidence report": the commit that was tested
  --run-url <url>    With "evidence report": an https link to the run
  --publish          With "review": leave the summary and inline findings on the pull request
  --record           With "plan check": leave the report as a note on the slice's ticket
  --apply            With "plan tasks": create the tasks
  --reviewer T=NAME  With "plan tasks --apply": the reviewer you name for a medium or high task
  --no-reviewer T=WHY  With "plan tasks --apply": why a task is left without a named reviewer
  --reviewer-why T=WHY  With "plan tasks --apply": why the person named for a task is the one
  --second-reviewer T=NAME  With "plan tasks --apply": a second reviewer for a high task
  --one-person T     With "plan tasks --apply": the name given for task T is one person, though it reads as a group
  --no-model         With "plan check" and "review": run the rules only
  --format <csv|json>  With "audit-log export": the file format (csv by default).
  --out <dir>        With "audit": also write audit.csv and audit.md there. Not inside a repository.
                     With "report": the FILE to write the report to instead of printing it
                     With "release pack": write the three documents there instead of printing them
  --no-source-control  With "audit": read the tracker only, not pull requests
  --markdown         With "roadmap": print it as Markdown, as the app's "Copy as Markdown" does
  --send             With "board": post the summary through the configured notifier
  --agent            With "check": send the agent one small prompt. Costs a little money and time
  --symptoms         With "check": list the symptoms from the book that your data shows, each with its
                     chapter, and nothing else. Read-only; asks no model
  --color, --no-color  With "check": colour the report, or do not, whatever the terminal and the
                     environment say. Otherwise: coloured for a terminal, plain when piped,
                     and NO_COLOR, FORCE_COLOR and TERM=dumb are honoured
  --json             With "slices", "check", "board", "audit", "flow", "plan check", "specify" and "review":
                     print JSON
  --help             Show this help
  --version          Show the version`;

const EXIT = { ok: 0, config: 1, usage: 2, unavailable: 3, startup: 4, input: 5, broken: 6 } as const;
const DEMO_CONFIG = 'config/demo.yaml';

/** Runs one command. Returns the exit code; "serve" resolves once the server is listening. */
/** The lines a running server writes, in the format RANGEFINDER_LOG_FORMAT asks for (plain, unless it says otherwise). */
const errorLines = (io: Io) => (line: string) =>
  io.err(formatLogLine('error', line, { format: logFormatOf(io.env) }));
const infoLine = (io: Io, line: string) => formatLogLine('info', line, { format: logFormatOf(io.env) });

/** What stands in for a config that would not load: it names nothing, so the bundle holds nothing of it. */
const NOTHING_CONFIGURED = RangefinderConfigSchema.parse({
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'none' },
  identity: { kind: 'local', user: { id: 'none', name: 'none', email: 'none@example.invalid' } },
});

export async function run(argv: string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    io.err(USAGE);
    return EXIT.usage;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return EXIT.ok;
  }
  if (values.version) {
    io.out(io.env.RANGEFINDER_VERSION ?? DEV_VERSION);
    return EXIT.ok;
  }
  const usage = (problem?: string): number => {
    if (problem) io.err(problem);
    io.err(USAGE);
    return EXIT.usage;
  };
  const [command, ...rest] = positionals;
  const emit = (lines: { out: string[]; err: string[] }): number => {
    for (const line of lines.out) io.out(line);
    for (const line of lines.err) io.err(line);
    return EXIT.ok;
  };
  const guidanceDirs = values.guidance ?? [];

  try {
    // The config itself, as text in a variable, for a host that sets variables more easily than it
    // mounts files. A flag still wins; an empty value is as if it were not set.
    const inline = values.config === undefined ? io.env[CONFIG_TEXT_ENV]?.trim() || undefined : undefined;
    const given = values.config ?? (inline !== undefined ? `$${CONFIG_TEXT_ENV}` : io.env.RANGEFINDER_CONFIG);
    const loadConfig = (path: string) =>
      inline !== undefined && path === `$${CONFIG_TEXT_ENV}`
        ? loadConfigText(inline, `The config in ${CONFIG_TEXT_ENV}`)
        : loadConfigFile(path);
    // A command reads the settings as the server would serve them: the file's, with what was
    // changed in the app. The store is only read, so no key is needed and nothing is made; one
    // that cannot be read stops the command, as it stops the server.
    const liveFor = (config: RangefinderConfig, clock?: Clock) =>
      composeLive(config, io.env, { mode: 'read', ...(clock ? { now: () => clock.now().getTime() } : {}) });
    const demoDeps = () => {
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      const live = liveFor(loadConfig(given ?? DEMO_CONFIG), io.clock);
      return io.clock ? { ...live.deps(), clock: io.clock } : live.deps();
    };

    if (command === 'store') {
      // Needs no config: the key is made before there is a store to configure.
      if (rest.length !== 1 || rest[0] !== 'new-key') return usage('store has one sub-command: new-key.');
      io.out(newKey());
      return EXIT.ok;
    }
    if (command === 'tenants') {
      const platformPath = values.platform ?? (io.env.RANGEFINDER_PLATFORM?.trim() || undefined);
      try {
        return emit(
          await tenantsCommand({
            sub: rest[0],
            rest: rest.slice(1),
            platformPath,
            id: values.id,
            hosts: values.host ?? [],
            name: values.name,
            env: io.env,
            oldKeyEnv: values['old-key-env'],
            newKeyEnv: values['new-key-env'],
            dryRun: values['dry-run'],
          }),
        );
      } catch (error) {
        if (error instanceof UsageError) return usage(error.message);
        throw error;
      }
    }
    if (command === 'email') {
      const platformPath = values.platform ?? (io.env.RANGEFINDER_PLATFORM?.trim() || undefined);
      if (rest.length > 1) return usage('email has one sub-command: test.');
      const usePlatform = platformPath !== undefined && (values.platform !== undefined || !given);
      try {
        return emit(
          await emailCommand({
            sub: rest[0],
            to: values.to,
            // A platform file names its own sender; a config file is read only without one.
            config: usePlatform || !given ? null : loadConfig(given),
            platformPath: usePlatform ? platformPath : undefined,
            env: io.env,
          }),
        );
      } catch (error) {
        if (error instanceof EmailUsageError) return usage(error.message);
        throw error;
      }
    }
    if (command === 'telemetry') {
      const platformPath = values.platform ?? (io.env.RANGEFINDER_PLATFORM?.trim() || undefined);
      const usePlatform = platformPath !== undefined && (values.platform !== undefined || !given);
      try {
        const result = await telemetryCommand({
          sub: rest[0],
          config: usePlatform || !given ? null : loadConfig(given),
          platformPath: usePlatform ? platformPath : undefined,
          tenantId: values.tenant,
          env: io.env,
        });
        emit(result);
        return result.failed ? EXIT.unavailable : EXIT.ok;
      } catch (error) {
        if (error instanceof TelemetryUsageError) return usage(error.message);
        throw error;
      }
    }
    if (command === 'settings') {
      if (rest.length !== 1 || rest[0] !== 'export') return usage('settings has one sub-command: export.');
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      return emit(exportSettings(liveFor(loadConfig(given ?? DEMO_CONFIG)).settings()));
    }

    if (command === 'audit-log') {
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      const result = auditLogCommand(loadConfig(given ?? DEMO_CONFIG), {
        sub: rest[0],
        rest: rest.slice(1),
        json: values.json,
        format: values.format,
        env: io.env,
      });
      emit(result);
      return result.broken ? EXIT.broken : EXIT.ok;
    }
    if (command === 'jobs') {
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      return emit(
        await jobsCommand(loadConfig(given ?? DEMO_CONFIG), {
          sub: rest[0],
          rest: rest.slice(1),
          json: values.json,
          env: io.env,
          ...(io.clock ? { now: () => io.clock?.now() ?? new Date() } : {}),
        }),
      );
    }
    if (command === 'tokens') {
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      return emit(
        await tokensCommand(loadConfig(given ?? DEMO_CONFIG), {
          sub: rest[0],
          rest: rest.slice(1),
          json: values.json,
          label: values.label,
          scopes: values.scope,
          days: values.days,
          rate: values.rate,
          cidrs: values.cidr,
          env: io.env,
          ...(io.clock ? { now: () => io.clock?.now() ?? new Date() } : {}),
        }),
      );
    }
    if (command === 'context') {
      const [sliceKey, ...extra] = rest;
      if (!sliceKey || extra.length > 0) return usage('context needs exactly one slice key.');
      return emit(await contextCommand(demoDeps(), sliceKey, guidanceDirs));
    }
    if (command === 'plan') {
      const [sub, sliceKey, ...extra] = rest;
      if (sub !== 'check' && sub !== 'tasks' && sub !== 'draft')
        return usage(
          sub ? `Unknown plan command: ${sub}` : 'plan needs a sub-command: draft, check or tasks.',
        );
      if (!sliceKey || extra.length > 0) return usage(`plan ${sub} needs exactly one slice key.`);
      if (sub === 'draft') return emit(await planDraftCommand(demoDeps(), sliceKey));
      if (!values.file) return usage(`plan ${sub} needs --file <path>.`);
      if (sub === 'tasks') {
        return emit(
          await planTasksCommand(demoDeps(), sliceKey, {
            file: values.file,
            apply: values.apply,
            reviewers: values.reviewer,
            noReviewers: values['no-reviewer'],
            reviewerWhys: values['reviewer-why'],
            secondReviewers: values['second-reviewer'],
            onePerson: values['one-person'],
          }),
        );
      }
      return emit(
        await planCheckCommand(demoDeps(), sliceKey, {
          file: values.file,
          guidanceDirs,
          useModel: !values['no-model'],
          json: values.json,
          record: values.record,
        }),
      );
    }
    if (command === 'diagnose') {
      const [key, ...extra] = rest;
      if (extra.length > 0 || (key === undefined) === (values.build === undefined)) {
        return usage('diagnose needs an incident key, or --build <owner/name>, and not both.');
      }
      return emit(
        await diagnoseCommand(demoDeps(), {
          incident: key,
          build: values.build,
          file: values.file,
          noModel: values['no-model'],
        }),
      );
    }
    if (command === 'hand-off') {
      const [key, ...extra] = rest;
      if (!key || extra.length > 0) return usage('hand-off needs exactly one ticket key.');
      if (values.check && !values.cloud) return usage('--check is for a cloud hand-off: add --cloud.');
      if (values.cloud) {
        if (values.paste || values.discard) return usage('--cloud cannot be used with --paste or --discard.');
        return emit(
          await cloudHandoffCommand(demoDeps(), {
            key,
            slice: values.slice,
            check: values.check,
            another: values.another,
            comment: values.comment,
          }),
        );
      }
      return emit(
        await handoffCommand(demoDeps(), {
          key,
          slice: values.slice,
          paste: values.paste,
          discard: values.discard,
          yes: values.yes,
          ...(io.isTTY === true && io.confirm !== undefined ? { confirm: io.confirm } : {}),
          another: values.another,
          comment: values.comment,
        }),
      );
    }
    if (command === 'specify') {
      const [sub, sliceKey, ...extra] = rest;
      if (sub !== 'show' && sub !== 'check')
        return usage(sub ? `Unknown specify command: ${sub}` : 'specify needs a sub-command: show or check.');
      if (!sliceKey || extra.length > 0) return usage(`specify ${sub} needs exactly one slice key.`);
      const command_ = sub === 'show' ? specifyShowCommand : specifyCheckCommand;
      return emit(await command_(demoDeps(), sliceKey, { json: values.json }));
    }
    if (command === 'review') {
      const [target, ...extra] = rest;
      if (!target || extra.length > 0)
        return usage('review needs exactly one pull request, as owner/name#123.');
      return emit(
        await reviewCommand(demoDeps(), target, {
          slice: values.slice,
          file: values.file,
          useModel: !values['no-model'],
          publish: values.publish,
          json: values.json,
        }),
      );
    }
    if (command === 'evidence') {
      const [sub, ...more] = rest;
      if (sub === 'show') {
        const [sliceKey, ...extra] = more;
        if (!sliceKey || extra.length > 0) return usage('evidence show needs exactly one slice key.');
        return emit(await evidenceShowCommand(demoDeps(), sliceKey, { json: values.json }));
      }
      if (sub !== 'report') {
        return usage(
          sub ? `Unknown evidence command: ${sub}` : 'evidence needs a sub-command: report or show.',
        );
      }
      // A shell glob after one --junit gives the first file to the option and the rest as arguments.
      const junit = [...(values.junit ?? []), ...more];
      if (!values.slice) return usage('evidence report needs --slice <key>.');
      if (junit.length === 0) return usage('evidence report needs --junit <file>.');
      if (!values.environment) return usage('evidence report needs --environment <name>.');
      // Never assumed: a run that does not say the flag state is refused, so that a failing run
      // can never be filed where it dents nothing.
      if (values.flag !== 'on' && values.flag !== 'off' && values.flag !== 'n/a') {
        return usage(
          'evidence report needs --flag on, --flag off, or --flag n/a (only for a slice that has no flag).',
        );
      }
      const settle = Number(io.env.RANGEFINDER_EVIDENCE_SETTLE_MS);
      return emit(
        await evidenceReportCommand(demoDeps(), {
          slice: values.slice,
          junit,
          environment: values.environment,
          flag: values.flag,
          commit: values.commit,
          runUrl: values['run-url'],
          wholeSuite: values['whole-suite'],
          at: values.at,
          ...(Number.isFinite(settle) && settle >= 0 && io.env.RANGEFINDER_EVIDENCE_SETTLE_MS
            ? { settleMs: settle }
            : {}),
        }),
      );
    }
    if (command === 'release') {
      const [sub, version, ...extra] = rest;
      if (sub !== 'show' && sub !== 'pack') {
        return usage(sub ? `Unknown release command: ${sub}` : 'release needs a sub-command: show or pack.');
      }
      if (!version || extra.length > 0)
        return usage(`release ${sub} needs exactly one release, by name or id.`);
      if (sub === 'show') return emit(await releaseShowCommand(demoDeps(), version, { json: values.json }));
      const lines = await releasePackCommand(demoDeps(), version, { out: values.out });
      emit(lines);
      return lines.writeFailed ? EXIT.input : EXIT.ok;
    }
    if (command === 'check') {
      if (rest.length > 0) return usage('check takes no arguments.');
      if (values.color && values['no-color']) return usage('Give --color or --no-color, not both.');
      // The walk's own symptoms, alone: nothing of the setup is tried.
      if (values.symptoms && values.tenant !== undefined) {
        return usage('--symptoms reads the demo or the config given; it does not take --tenant.');
      }
      if (values.symptoms)
        return emit(await symptomsCommand(demoDeps(), { team: values.team, json: values.json }));
      let report: CheckReport;
      if (values.tenant !== undefined) {
        // One tenant of a shared server, by its id. Reads only, through the tenant's own guarded fetch.
        const platformPath = values.platform ?? (io.env.RANGEFINDER_PLATFORM?.trim() || undefined);
        if (platformPath === undefined) {
          return usage(
            '--tenant needs the platform config file: give --platform, or set RANGEFINDER_PLATFORM.',
          );
        }
        if (given) {
          return usage(
            "Give --config or --platform with --tenant, not both: a platform config lists its tenants' own config files.",
          );
        }
        if (values.agent) {
          return usage(
            'check --tenant does not take --agent: a tenant is checked as its Setup check page does, which never sends the agent a prompt.',
          );
        }
        let opened: ReturnType<typeof openPlatform> | undefined;
        try {
          opened = openPlatform(platformPath, io.env, 'needed');
          report = await checkTenant(opened, values.tenant, limitsPart(opened.platform.file).limits, (line) =>
            io.err(line),
          );
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          report = configFailure(error.message);
        } finally {
          opened?.close();
        }
      } else {
        if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
        const path = given ?? DEMO_CONFIG;
        try {
          const config = loadConfig(path);
          report = withoutSecrets(
            await checkSetup({
              ...checkParts(inUse(config, io.env), path, io.env),
              // Told the file's own config: it works out for itself what the store changes, and why not.
              settings: () => describeSettings(config, io.env),
              testAgent: values.agent,
            }),
            secretsOf(config, io.env),
          );
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          // A config that will not load is itself the answer to "is my setup working?".
          report = configFailure(error.message);
        }
      }
      if (values.json) io.out(JSON.stringify(report, null, 2));
      else {
        const flag = values.color ? true : values['no-color'] ? false : undefined;
        const colour = useColour({ flag, env: io.env, isTTY: io.isTTY });
        for (const line of formatCheck(report, { colour })) io.out(line);
      }
      return report.ok ? EXIT.ok : EXIT.config;
    }
    if (command === 'diagnostics') {
      if (rest.length > 0) return usage('diagnostics takes no arguments.');
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      const path = given ?? DEMO_CONFIG;
      let bundle: Diagnostics;
      try {
        const config = loadConfig(path);
        const inUseConfig = inUse(config, io.env);
        const report = withoutSecrets(
          await checkSetup({
            ...checkParts(inUseConfig, path, io.env),
            settings: () => describeSettings(config, io.env),
          }),
          secretsOf(config, io.env),
        );
        // A command line has no running server, so nothing is heard here: the errors are those the
        // server kept in the store (where there is one), read and not changed.
        let store: Store | null = null;
        try {
          store = openConfiguredStore(config, io.env, { mode: 'read' });
        } catch {
          // A store that cannot be read is the settings section's to report, as for the check.
        }
        try {
          bundle = buildDiagnostics({
            config: inUseConfig,
            file: config,
            env: io.env,
            report,
            journal: journalOver(store, { file: config, inUse: () => inUseConfig }, io.env),
            version: io.env.RANGEFINDER_VERSION ?? DEV_VERSION,
          });
        } finally {
          store?.close();
        }
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        // A config that will not load is itself what to send: its message names a setting, never a value.
        bundle = buildDiagnostics({
          config: NOTHING_CONFIGURED,
          file: NOTHING_CONFIGURED,
          env: io.env,
          report: configFailure(error.message),
          journal: new ErrorJournal(),
          version: io.env.RANGEFINDER_VERSION ?? DEV_VERSION,
        });
      }
      io.out(JSON.stringify(bundle, null, 2));
      return EXIT.ok;
    }
    if (command === 'board') {
      if (rest.length > 0) return usage('board takes no arguments.');
      const deps = demoDeps();
      const board = await buildBoard(deps, chooseTeam(deps.config, values.team), {
        // At the terminal of whoever runs it, the cause is said: that is who can act on it.
        logError: (error) =>
          io.err(error instanceof PortUnavailableError ? describeUnavailable(error) : String(error)),
        // With the release module on: how many are due for a Learn review, as the scheduled message says.
        ...(deps.config.modules.release === true
          ? {
              learn: (team: string | null) =>
                boardLearn(deps, team).catch((error: unknown) => {
                  if (!(error instanceof PortUnavailableError)) throw error;
                  return undefined;
                }),
            }
          : {}),
      });
      const message = boardMessage(board, deps.config);
      const text = message.text;
      if (values.send) {
        if (!deps.notifier)
          throw new ConfigError(
            'No notifier is configured: set "notifier" in the config to send the summary.',
          );
        await deps.notifier.send(message);
        io.err('Sent.');
      }
      return emit({
        out: [values.json ? JSON.stringify(board, null, 2) : text],
        err: board.problems.map((p) => `Warning: ${p.message}`),
      });
    }
    if (command === 'report' || command === 'flow') {
      if (rest.length > 0) return usage(`${command} takes no arguments.`);
      const deps = demoDeps();
      const team = chooseTeam(deps.config, values.team);
      if (command === 'flow' && values.checkpoint) return usage('--checkpoint is for "report" only.');
      if (command === 'flow') return emit(await flowCommand(deps, { team, json: values.json }));
      const lines = await reportCommand(deps, {
        team,
        since: values.since,
        out: values.out,
        checkpoint: values.checkpoint,
      });
      emit(lines);
      return lines.writeFailed ? EXIT.input : EXIT.ok;
    }
    if (command === 'learn') {
      if (rest.length !== 1 || rest[0] !== 'due') return usage('learn needs a sub-command: due.');
      const deps = demoDeps();
      return emit(
        await learnDueCommand(deps, { team: chooseTeam(deps.config, values.team), json: values.json }),
      );
    }
    if (command === 'capitalisation') {
      if (rest.length > 0) return usage('capitalisation takes no arguments.');
      const deps = demoDeps();
      return emit(
        await capitalisationCommand(deps, { team: chooseTeam(deps.config, values.team), json: values.json }),
      );
    }
    if (command === 'roadmap') {
      if (rest.length > 0) return usage('roadmap takes no arguments.');
      const deps = demoDeps();
      return emit(
        await roadmapCommand(deps, {
          team: chooseTeam(deps.config, values.team),
          markdown: values.markdown,
          json: values.json,
        }),
      );
    }
    if (command === 'audit') {
      if (rest.length > 0) return usage('audit takes no arguments.');
      const deps = demoDeps();
      const lines = await auditCommand(deps, {
        team: chooseTeam(deps.config, values.team),
        sourceControl: !values['no-source-control'],
        json: values.json,
        out: values.out,
      });
      emit(lines);
      // The report was printed, but the files asked for were not left: that is not a clean run.
      return lines.writeFailed ? EXIT.input : EXIT.ok;
    }
    if (rest.length > 0 || (command !== 'slices' && command !== 'serve')) {
      return usage(command ? `Unknown command: ${[command, ...rest].join(' ')}` : undefined);
    }

    if (command === 'serve') {
      const platformPath = values.platform ?? (io.env.RANGEFINDER_PLATFORM?.trim() || undefined);
      if (platformPath !== undefined) {
        if (given) {
          throw new ConfigError(
            "Both a platform config (--platform, RANGEFINDER_PLATFORM) and a config were given. Serve one or the other: a platform config lists its tenants' own config files.",
          );
        }
        const opened = openPlatform(platformPath, io.env, 'needed');
        let server: Awaited<ReturnType<typeof startWithStatic>>;
        let lock: StoreLock | null = null;
        let counts: { stop(): void } | null = null;
        try {
          // One server to a platform store: a second would count its own budgets and run every schedule again.
          const storePath = opened.platform.file.store?.path;
          if (storePath && opened.store) {
            try {
              lock = acquireStoreLock(storePath);
            } catch (error) {
              if (error instanceof StoreLockedError) throw new StartupError(error.message);
              throw error;
            }
          }
          // One set of limits, shared by the tenant host and the platform admin's own checks.
          const { limits } = limitsPart(opened.platform.file);
          // What was spent of the outbound and model budgets survives a restart.
          if (limits && opened.store) {
            counts = limits.persistTo(opened.store, {
              onError: () => io.err('The budget counts could not be saved or read. They are tried again.'),
            });
          }
          const made = telemetryFor(opened.platform.file.telemetry, io, opened.store, limits);
          // The platform store's own operations are timed too (the recorder above keeps the raw one, so its writes are not counted).
          if (made && opened.store) opened.store = measuredStore(opened.store, made.hub.platform, 'platform');
          server = await startWithStatic(
            {
              registry: opened.registry,
              server: opened.platform.file.server,
              maxHeld: opened.platform.file.maxHeld,
              ...(limits ? { limits } : {}),
              ...platformPart(opened, io, limits, made),
              onClose: () => {
                counts?.stop();
                opened.close();
                lock?.release();
              },
            },
            io.env.RANGEFINDER_STATIC_DIR,
            io.env,
            errorLines(io),
            made,
          );
        } catch (error) {
          counts?.stop();
          opened.close();
          lock?.release();
          throw error;
        }
        io.out(infoLine(io, `Rangefinder is listening on ${server.url}`));
        return EXIT.ok;
      }
      // Never start a server on a guessed config: the demo config switches safety checks off.
      if (!given) {
        throw new ConfigError(`No config given: use --config, RANGEFINDER_CONFIG or ${CONFIG_TEXT_ENV}.`);
      }
      const staticDir = io.env.RANGEFINDER_STATIC_DIR;
      const config = loadConfig(given);
      const made = telemetryFor(config.telemetry, io, null);
      const server = await startWithStatic(config, staticDir, io.env, errorLines(io), made);
      io.out(infoLine(io, `Rangefinder is listening on ${server.url}`));
      return EXIT.ok;
    }
    const deps = demoDeps();
    const response = await listSliceSummaries(deps, chooseTeam(deps.config, values.team));
    if (values.json) {
      io.out(JSON.stringify(response, null, 2));
      for (const line of formatSlices(response).err) io.err(line);
    } else {
      const lines = formatSlices(response);
      for (const line of lines.out) io.out(line);
      for (const line of lines.err) io.err(line);
    }
    return EXIT.ok;
  } catch (error) {
    if (error instanceof BadTeamError) {
      io.err('--team needs a team name, or "*" for every team.');
      return EXIT.usage;
    }
    if (error instanceof InputError) {
      io.err(error.message);
      return EXIT.input;
    }
    // Something not written for a slice shown from several stories: the fixed phrase says why.
    if (error instanceof SliceStoriesRefusedError) {
      io.err(error.reason);
      return EXIT.input;
    }
    if (error instanceof ConfigError) {
      io.err(error.message);
      return EXIT.config;
    }
    if (error instanceof StartupError) {
      io.err(error.message);
      return EXIT.startup;
    }
    if (error instanceof PortUnavailableError) {
      io.err(describeUnavailable(error));
      return EXIT.unavailable;
    }
    throw error;
  }
}

/**
 * The limits of a platform deployment: the defaults unless the file says `limits: off`, which still
 * keeps the deny list for addresses tenants control (only `unsafeAllowPrivateTenantUrls` lifts it).
 */
function limitsPart(file: {
  limits?: Parameters<typeof platformLimitsFromFile>[0];
  unsafeAllowPrivateTenantUrls?: boolean | undefined;
}): { limits?: PlatformLimits } {
  const made = platformLimitsFromFile(file.limits, undefined, {
    unsafeAllowPrivateTenantUrls: file.unsafeAllowPrivateTenantUrls,
  });
  return made ? { limits: made } : {};
}

/**
 * The telemetry hub of a server: where its own metrics, traces and logs go, from the file's section.
 * A section that is off, or cannot be used (the headers variable is not set), makes a hub that sends
 * nothing and says so once on stderr; telemetry never stops a server from starting.
 */
function telemetryFor(
  file: TelemetryFile | PlatformTelemetryFile | undefined,
  io: Io,
  store: PlatformStore | null,
  limits?: PlatformLimits,
): TelemetryMade | undefined {
  const tenantsMay = file !== undefined && 'tenantExportersAllowed' in file && file.tenantExportersAllowed;
  if (!file?.enabled && !tenantsMay) {
    if (store && file) telemetryRecorder(store).declarePlatform(file, null);
    return undefined;
  }
  const recorder = telemetryRecorder(store);
  const { hub, platform } = makeTelemetryHub({
    file,
    env: io.env,
    version: io.env.RANGEFINDER_VERSION ?? DEV_VERSION,
    onStats: (id, kind, stats) => recorder.onStats(id, kind, stats),
    // A tenant's exporter, where tenants may have one, sends through a fetch that refuses private hosts and spends its budget.
    ...(tenantsMay
      ? { tenantFetch: (id: string) => limits?.exporterFetchFor(id) ?? plainExporterFetch(id) }
      : {}),
  });
  recorder.declarePlatform(file, platform);
  if (platform && !platform.ok) io.err(`Telemetry is not sent: ${platform.reason}`);
  const exporters =
    tenantsMay && 'tenantExportersAllowed' in file
      ? new TenantExporterPolicy({ file, hub, store })
      : undefined;
  return { hub, propagateTo: file.propagateTo, ...(exporters ? { exporters } : {}) };
}

type TelemetryMade = {
  hub: TelemetryHub;
  propagateTo: readonly AdapterKind[];
  exporters?: TenantExporterPolicy;
};

/** The platform admin, and the public sign-up page, where the platform file names them. */
function platformPart(
  opened: ReturnType<typeof openPlatform>,
  io: Io,
  limits?: PlatformLimits,
  telemetry?: TelemetryMade,
): { platform?: PlatformServing; signup?: SignupServing } {
  const parts = platformDeployment(
    opened,
    io.env,
    io.env.RANGEFINDER_STATIC_DIR,
    io.env.RANGEFINDER_VERSION,
    errorLines(io),
    limits,
    telemetry,
  );
  return {
    ...(parts.platform ? { platform: parts.platform } : {}),
    ...(parts.signup ? { signup: parts.signup } : {}),
  };
}

async function startWithStatic(
  config: Parameters<typeof startServer>[0],
  staticDir: string | undefined,
  env: Io['env'],
  log: (line: string) => void,
  telemetry?: TelemetryMade,
) {
  const version = env.RANGEFINDER_VERSION;
  try {
    return await startServer(config, {
      env,
      log,
      ...(telemetry
        ? {
            telemetryHub: telemetry.hub,
            telemetryPropagateTo: telemetry.propagateTo,
            ...(telemetry.exporters ? { tenantExporters: telemetry.exporters } : {}),
          }
        : {}),
      ...(staticDir ? { staticDir } : {}),
      ...(version ? { version } : {}),
    });
  } catch (error) {
    if (staticDir && error instanceof ConfigError && error.message.includes(staticDir)) {
      throw new ConfigError(`${error.message} (RANGEFINDER_STATIC_DIR).`);
    }
    throw error;
  }
}

/** At a terminal the reason is shown: the person running the command is the one who can fix it. */
export function describeUnavailable(error: PortUnavailableError): string {
  const cause = error.cause instanceof Error ? error.cause.message : '';
  return cause
    ? `The ${error.port} could not be reached: ${cause}`
    : `The ${error.port} could not be reached.`;
}

/** The list as lines of text. Problems go to stderr so stdout stays clean for piping. */
export function formatSlices({ slices, problems }: SlicesResponse): { out: string[]; err: string[] } {
  const err = problems.map((p) => `Warning: ${p.message}`);
  if (slices.length === 0) return { out: ['No slices in flight'], err };
  const keyWidth = Math.max(0, ...slices.map((s) => s.key.length));
  const stageWidth = Math.max(0, ...slices.map((s) => stageWritten(s.stage).length));
  const out = slices.map((s) => {
    const progress = `${s.progress.teamDone}/${s.progress.total}`;
    // A spike or enabling work says what it is, and that it is not held to the ready conditions.
    const kind = workKind(s);
    const exempt =
      kind === 'slice'
        ? ''
        : `  (${kind === 'spike' ? 'spike' : 'enabling work'}: the ready conditions do not apply)`;
    return `${s.key.padEnd(keyWidth)}  ${stageWritten(s.stage).padEnd(stageWidth)}  ${progress.padEnd(5)}  ${s.title}${exempt}`;
  });
  return { out, err };
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      tenant: { type: 'string' },
      to: { type: 'string' },
      id: { type: 'string' },
      host: { type: 'string', multiple: true },
      name: { type: 'string' },
      'old-key-env': { type: 'string' },
      'new-key-env': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      file: { type: 'string' },
      guidance: { type: 'string', multiple: true },
      'no-model': { type: 'boolean', default: false },
      send: { type: 'boolean', default: false },
      markdown: { type: 'boolean', default: false },
      agent: { type: 'boolean', default: false },
      symptoms: { type: 'boolean', default: false },
      publish: { type: 'boolean', default: false },
      record: { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
      reviewer: { type: 'string', multiple: true },
      'no-reviewer': { type: 'string', multiple: true },
      'reviewer-why': { type: 'string', multiple: true },
      'second-reviewer': { type: 'string', multiple: true },
      'one-person': { type: 'string', multiple: true },
      slice: { type: 'string' },
      label: { type: 'string' },
      scope: { type: 'string', multiple: true },
      days: { type: 'string' },
      rate: { type: 'string' },
      cidr: { type: 'string', multiple: true },
      paste: { type: 'boolean', default: false },
      cloud: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      discard: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      another: { type: 'boolean', default: false },
      comment: { type: 'string' },
      build: { type: 'string' },
      junit: { type: 'string', multiple: true },
      environment: { type: 'string' },
      flag: { type: 'string' },
      commit: { type: 'string' },
      'run-url': { type: 'string' },
      'whole-suite': { type: 'boolean', default: false },
      at: { type: 'string' },
      team: { type: 'string' },
      since: { type: 'string' },
      checkpoint: { type: 'boolean', default: false },
      out: { type: 'string' },
      format: { type: 'string' },
      'no-source-control': { type: 'boolean', default: false },
      color: { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
    },
  });
}
