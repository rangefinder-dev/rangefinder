import { parseArgs } from 'node:util';
import {
  BadTeamError,
  CONFIG_TEXT_ENV,
  ConfigError,
  chooseTeam,
  compose,
  composeLive,
  effectiveConfig,
  loadConfig as loadConfigFile,
  loadConfigText,
  openConfiguredStore,
  type RangefinderConfig,
} from '@rangefinder-dev/compose';
import { type SlicesResponse, stageWritten, workKind } from '@rangefinder-dev/core';
import { type Clock, PortUnavailableError, SliceStoriesRefusedError } from '@rangefinder-dev/ports';
import {
  boardLearn,
  boardMessage,
  buildBoard,
  DEV_VERSION,
  listSliceSummaries,
  StartupError,
  startServer,
} from '@rangefinder-dev/server';
import { newKey } from '@rangefinder-dev/store';
import { auditCommand } from './audit-command.js';
import {
  type CheckParts,
  type CheckReport,
  checkSetup,
  configFailure,
  formatCheck,
  withoutSecrets,
} from './check.js';
import { useColour } from './check-draw.js';
import { describeSettings, exportSettings } from './check-settings.js';
import { cloudHandoffCommand } from './cloud-handoff-command.js';
import { diagnoseCommand } from './diagnose-command.js';
import { handoffCommand } from './handoff-command.js';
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
import { flowCommand, reportCommand } from './reporting-commands.js';
import { reviewCommand } from './review-command.js';
import { roadmapCommand } from './roadmap-command.js';
import { specifyCheckCommand, specifyShowCommand } from './specify-commands.js';
import { symptomsCommand } from './symptoms-command.js';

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
  check                        Try each configured integration, reading only, and say what works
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
  roadmap                      Print the roadmap: what is being built now, what is next and what is
                               asked for, in the tracker's order. --markdown prints it to share.
                               Reads only. On with the boards unless modules.roadmap is false
  settings export              Print the settings that can be changed in the app, as in use now, as YAML
                               that could be pasted into the config file. Never a secret
  store new-key                Print a fresh key for the store (docs/settings.md). Keep it somewhere safe:
                               without it the secrets in the store cannot be read
  serve                        Start the web app and API

Options:
  --config <path>    Config file (default: $RANGEFINDER_CONFIG, or the config itself as
                     YAML in $RANGEFINDER_CONFIG_YAML, which wins). "serve" requires one;
                     the others fall back to the demo in config/demo.yaml
  --guidance <dir>   A checked-out repo whose .rangefinder/ guidance to include. Repeatable
  --file <path>      With "plan check" and "review": the plan, or the agent's reply containing it
  --since <day>      With "report": the first day of the period, as YYYY-MM-DD. Default: the start
                     of the last whole week (a Monday, in UTC). With --checkpoint: the day the team began
  --checkpoint       With "report" and --since: the six whole weeks from that day beside the six before:
                     cycle time, throughput, weeks over a limit, rework, defects and the unplanned share.
                     Report only: no score, and never per person
  --team <name>      With "slices", "board", "audit", "report", "flow" and "roadmap": the team to show; "*" for every team.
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

const EXIT = { ok: 0, config: 1, usage: 2, unavailable: 3, startup: 4, input: 5 } as const;
const DEMO_CONFIG = 'config/demo.yaml';

/** Runs one command. Returns the exit code; "serve" resolves once the server is listening. */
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
    if (command === 'settings') {
      if (rest.length !== 1 || rest[0] !== 'export') return usage('settings has one sub-command: export.');
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      return emit(exportSettings(liveFor(loadConfig(given ?? DEMO_CONFIG)).settings()));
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
      if (values.symptoms)
        return emit(await symptomsCommand(demoDeps(), { team: values.team, json: values.json }));
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      const path = given ?? DEMO_CONFIG;
      let report: CheckReport;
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
      if (values.json) io.out(JSON.stringify(report, null, 2));
      else {
        const flag = values.color ? true : values['no-color'] ? false : undefined;
        const colour = useColour({ flag, env: io.env, isTTY: io.isTTY });
        for (const line of formatCheck(report, { colour })) io.out(line);
      }
      return report.ok ? EXIT.ok : EXIT.config;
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
      // Never start a server on a guessed config: the demo config switches safety checks off.
      if (!given) {
        throw new ConfigError(`No config given: use --config, RANGEFINDER_CONFIG or ${CONFIG_TEXT_ENV}.`);
      }
      const staticDir = io.env.RANGEFINDER_STATIC_DIR;
      const server = await startWithStatic(loadConfig(given), staticDir, io.env, (line) => io.err(line));
      io.out(`Rangefinder is listening on ${server.url}`);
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
 * The config the server would serve with: the file's, with what was changed in the app. A store
 * that cannot be read is the settings section's to report, so here it simply changes nothing and
 * every other section is still checked.
 */
function inUse(config: RangefinderConfig, env: Io['env']): RangefinderConfig {
  try {
    const store = openConfiguredStore(config, env, { mode: 'read' });
    if (!store) return config;
    try {
      return effectiveConfig(config, store.settings.all()).config;
    } finally {
      store.close();
    }
  } catch {
    return config;
  }
}

/**
 * Each integration built on its own, with the others left out, so that a secret missing for one
 * does not stop the rest from being tried.
 */
function checkParts(config: RangefinderConfig, configPath: string, env: Io['env']): CheckParts {
  const bare: RangefinderConfig = {
    ...config,
    tracker: { kind: 'none' },
    sourceControl: { kind: 'none' },
    notifier: { kind: 'none' },
    agent: { kind: 'none' },
    documents: undefined,
  };
  return {
    config,
    configPath,
    documents: () => compose({ ...bare, documents: config.documents }, env).documents ?? null,
    tracker: () => compose({ ...bare, tracker: config.tracker }, env),
    sourceControl: () => compose({ ...bare, sourceControl: config.sourceControl }, env).sourceControl,
    notifier: () => compose({ ...bare, notifier: config.notifier }, env).notifier,
    agent: () => compose({ ...bare, agent: config.agent }, env).agent,
  };
}

/** The values the config names by variable, in every form they are sent in: none may be printed. */
function secretsOf(config: RangefinderConfig, env: Io['env']): string[] {
  const names: string[] = [];
  if (config.tracker.kind === 'jira') names.push(config.tracker.auth.emailEnv, config.tracker.auth.tokenEnv);
  // An app's key is not among them: it is only ever used to sign, and is sent nowhere.
  if (config.sourceControl.kind === 'github' && config.sourceControl.tokenEnv !== undefined) {
    names.push(config.sourceControl.tokenEnv);
  }
  if (config.notifier.kind !== 'none') names.push(config.notifier.urlEnv);
  if (config.documents) names.push(config.documents.emailEnv, config.documents.tokenEnv);
  if (config.agent.kind === 'api') names.push(config.agent.apiKeyEnv);
  // The store's key is never printed by anything; this is the second lock, as for the others.
  if (config.store) names.push(config.store.keyEnv);
  const values = names.flatMap((name) => (env[name] ? [env[name].trim()] : []));
  // What a harness is allowed to see is often its key, and a harness may print what it was given.
  // Short values (a region, a flag) are left alone: removing them would only spoil the words.
  if (config.agent.kind === 'command') {
    for (const name of config.agent.env) {
      const value = env[name]?.trim();
      if (value && value.length >= 12) values.push(value);
    }
  }
  if (config.tracker.kind === 'jira') {
    const email = env[config.tracker.auth.emailEnv];
    const token = env[config.tracker.auth.tokenEnv];
    if (email && token) values.push(Buffer.from(`${email}:${token}`).toString('base64'));
  }
  return values;
}

async function startWithStatic(
  config: ReturnType<typeof loadConfigFile>,
  staticDir: string | undefined,
  env: Io['env'],
  log: (line: string) => void,
) {
  const version = env.RANGEFINDER_VERSION;
  try {
    return await startServer(config, {
      env,
      log,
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
      'no-source-control': { type: 'boolean', default: false },
      color: { type: 'boolean', default: false },
      'no-color': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
    },
  });
}
