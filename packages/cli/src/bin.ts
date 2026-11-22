#!/usr/bin/env node
import { run } from './main.js';

// As PID 1 in a container Node gets no default signal handling, so stop promptly when asked.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));

const code = await run(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
});
// "serve" keeps the process alive through its listening socket; everything else is done.
if (code !== 0) process.exit(code);
