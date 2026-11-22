import { parseArgs } from 'node:util';
import { ConfigError, compose, loadConfig } from '@rangefinder-dev/compose';
import type { SlicesResponse } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { listSliceSummaries, startServer } from '@rangefinder-dev/server';

export interface Io {
  out(line: string): void;
  err(line: string): void;
  env: Record<string, string | undefined>;
}

export const VERSION = '0.0.0';

const USAGE = `Usage: rangefinder <command> [options]

Commands:
  slices          List the slices in flight
  serve           Start the web app and API

Options:
  --config <path> Config file (default: $RANGEFINDER_CONFIG, then config/demo.json)
  --json          With "slices": print JSON
  --help          Show this help
  --version       Show the version`;

const EXIT = { ok: 0, config: 1, usage: 2, unavailable: 3 } as const;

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
    io.out(VERSION);
    return EXIT.ok;
  }
  const [command, ...extra] = positionals;
  if (!command || extra.length > 0 || (command !== 'slices' && command !== 'serve')) {
    if (command) io.err(`Unknown command: ${[command, ...extra].join(' ')}`);
    io.err(USAGE);
    return EXIT.usage;
  }

  try {
    const config = loadConfig(values.config ?? io.env.RANGEFINDER_CONFIG ?? 'config/demo.json');
    if (command === 'serve') {
      const staticDir = io.env.RANGEFINDER_STATIC_DIR;
      const server = await startServer(config, staticDir ? { staticDir } : {});
      io.out(`Rangefinder is listening on ${server.url}`);
      return EXIT.ok;
    }
    const slices = await listSliceSummaries(compose(config));
    if (values.json) {
      io.out(JSON.stringify({ slices } satisfies SlicesResponse, null, 2));
    } else {
      const keyWidth = Math.max(0, ...slices.map((s) => s.key.length));
      const stageWidth = Math.max(0, ...slices.map((s) => s.stage.length));
      for (const s of slices) {
        const progress = `${s.progress.teamDone}/${s.progress.total}`;
        io.out(`${s.key.padEnd(keyWidth)}  ${s.stage.padEnd(stageWidth)}  ${progress.padEnd(5)}  ${s.title}`);
      }
    }
    return EXIT.ok;
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(error.message);
      return EXIT.config;
    }
    if (error instanceof PortUnavailableError) {
      io.err(`The ${error.port} could not be reached.`);
      return EXIT.unavailable;
    }
    throw error;
  }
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
