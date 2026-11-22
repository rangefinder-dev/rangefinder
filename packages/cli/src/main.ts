import { parseArgs } from 'node:util';
import { BadTeamError, ConfigError, chooseTeam, compose, loadConfig } from '@rangefinder-dev/compose';
import type { SlicesResponse } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import {
  boardMessage,
  buildBoard,
  DEV_VERSION,
  listSliceSummaries,
  StartupError,
  startServer,
} from '@rangefinder-dev/server';
import { contextCommand, InputError, planCheckCommand, planTasksCommand } from './plan-commands.js';
import { reviewCommand } from './review-command.js';

export interface Io {
  out(line: string): void;
  err(line: string): void;
  env: Record<string, string | undefined>;
}

const USAGE = `Usage: rangefinder <command> [options]

Commands:
  slices                       List the slices in flight
  context <slice>              Print what to give your agent to get a plan for the slice
  plan check <slice> --file F  Check a plan against the slice. Advises; changes nothing
  plan tasks <slice> --file F  Show the tasks a plan would create; --apply creates them and records your approval
  review <owner/name#N>        Review a pull request. Advises; --publish leaves comments, nothing more
  board                        Print the walk-the-board summary; --send posts it to the team's chat
  serve                        Start the web app and API

Options:
  --config <path>    Config file (default: $RANGEFINDER_CONFIG). "serve" requires one;
                     the others fall back to the demo in config/demo.yaml
  --guidance <dir>   A checked-out repo whose .rangefinder/ guidance to include. Repeatable
  --file <path>      With "plan check" and "review": the plan, or the agent's reply containing it
  --team <name>      With "slices" and "board": the team to show; "*" for every team.
                     Default: defaultTeam from the config
  --slice <key>      With "review": the slice the change belongs to, when it cannot be found
  --publish          With "review": leave the summary and inline findings on the pull request
  --record           With "plan check": leave the report as a note on the slice's ticket
  --apply            With "plan tasks": create the tasks
  --no-model         With "plan check" and "review": run the rules only
  --send             With "board": post the summary through the configured notifier
  --json             With "slices", "board", "plan check" and "review": print JSON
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
    const given = values.config ?? io.env.RANGEFINDER_CONFIG;
    const demoDeps = () => {
      if (!given) io.err(`No config given; using the demo data from ${DEMO_CONFIG}.`);
      return compose(loadConfig(given ?? DEMO_CONFIG), io.env);
    };

    if (command === 'context') {
      const [sliceKey, ...extra] = rest;
      if (!sliceKey || extra.length > 0) return usage('context needs exactly one slice key.');
      return emit(await contextCommand(demoDeps(), sliceKey, guidanceDirs));
    }
    if (command === 'plan') {
      const [sub, sliceKey, ...extra] = rest;
      if (sub !== 'check' && sub !== 'tasks')
        return usage(sub ? `Unknown plan command: ${sub}` : 'plan needs a sub-command: check or tasks.');
      if (!sliceKey || extra.length > 0) return usage(`plan ${sub} needs exactly one slice key.`);
      if (!values.file) return usage(`plan ${sub} needs --file <path>.`);
      if (sub === 'tasks') {
        return emit(await planTasksCommand(demoDeps(), sliceKey, { file: values.file, apply: values.apply }));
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
    if (command === 'board') {
      if (rest.length > 0) return usage('board takes no arguments.');
      const deps = demoDeps();
      const board = await buildBoard(deps, chooseTeam(deps.config, values.team));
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
    if (rest.length > 0 || (command !== 'slices' && command !== 'serve')) {
      return usage(command ? `Unknown command: ${[command, ...rest].join(' ')}` : undefined);
    }

    if (command === 'serve') {
      // Never start a server on a guessed config: the demo config switches safety checks off.
      if (!given) throw new ConfigError('No config given: use --config or RANGEFINDER_CONFIG.');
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

async function startWithStatic(
  config: ReturnType<typeof loadConfig>,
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
  const stageWidth = Math.max(0, ...slices.map((s) => s.stage.length));
  const out = slices.map((s) => {
    const progress = `${s.progress.teamDone}/${s.progress.total}`;
    return `${s.key.padEnd(keyWidth)}  ${s.stage.padEnd(stageWidth)}  ${progress.padEnd(5)}  ${s.title}`;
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
      publish: { type: 'boolean', default: false },
      record: { type: 'boolean', default: false },
      apply: { type: 'boolean', default: false },
      slice: { type: 'string' },
      team: { type: 'string' },
      help: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
    },
  });
}
