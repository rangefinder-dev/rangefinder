import { parseArgs } from 'node:util';
import { ConfigError, compose, loadConfig } from '@rangefinder-dev/compose';
import type { SlicesResponse } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { DEV_VERSION, listSliceSummaries, StartupError, startServer } from '@rangefinder-dev/server';

export interface Io {
  out(line: string): void;
  err(line: string): void;
  env: Record<string, string | undefined>;
}

const USAGE = `Usage: rangefinder <command> [options]

Commands:
  slices          List the slices in flight
  serve           Start the web app and API

Options:
  --config <path> Config file (default: $RANGEFINDER_CONFIG). "serve" requires one;
                  "slices" falls back to the demo in config/demo.json
  --json          With "slices": print JSON
  --help          Show this help
  --version       Show the version`;

const EXIT = { ok: 0, config: 1, usage: 2, unavailable: 3, startup: 4 } as const;
const DEMO_CONFIG = 'config/demo.json';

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
  const [command, ...extra] = positionals;
  if (!command || extra.length > 0 || (command !== 'slices' && command !== 'serve')) {
    if (command) io.err(`Unknown command: ${[command, ...extra].join(' ')}`);
    io.err(USAGE);
    return EXIT.usage;
  }

  try {
    const given = values.config ?? io.env.RANGEFINDER_CONFIG;
    if (command === 'serve') {
      // Never start a server on a guessed config: the demo config switches safety checks off.
      if (!given) throw new ConfigError('No config given: use --config or RANGEFINDER_CONFIG.');
      const staticDir = io.env.RANGEFINDER_STATIC_DIR;
      const server = await startWithStatic(loadConfig(given), staticDir, io.env);
      io.out(`Rangefinder is listening on ${server.url}`);
      return EXIT.ok;
    }
    if (!given) io.err(`No config given; showing the demo data from ${DEMO_CONFIG}.`);
    const response = await listSliceSummaries(compose(loadConfig(given ?? DEMO_CONFIG), io.env));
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
) {
  const version = env.RANGEFINDER_VERSION;
  try {
    return await startServer(config, {
      env,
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
      help: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
    },
  });
}
