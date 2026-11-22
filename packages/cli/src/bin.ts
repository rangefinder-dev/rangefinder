#!/usr/bin/env node
import { run } from './main.js';

const code = await run(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
});
// "serve" keeps the process alive through its listening socket; everything else is done.
if (code !== 0) process.exit(code);
