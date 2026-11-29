#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { run } from './main.js';

// As PID 1 in a container Node gets no default signal handling, so stop promptly when asked.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));

let code: number;
try {
  code = await run(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    env: process.env,
    isTTY: process.stdout.isTTY === true,
    ...(process.stdout.isTTY === true && process.stdin.isTTY === true
      ? {
          confirm: async (question: string) => {
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            try {
              return /^y(es)?$/i.test((await rl.question(question)).trim());
            } finally {
              rl.close();
            }
          },
        }
      : {}),
  });
} catch (error) {
  // Anything unexpected: one line, no stack trace.
  console.error(`rangefinder failed: ${error instanceof Error ? error.message : String(error)}`);
  code = 70;
}
// "serve" keeps the process alive through its listening socket; everything else is done.
if (code !== 0) process.exit(code);
