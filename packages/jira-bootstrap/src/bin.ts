#!/usr/bin/env node
import { closeSync, openSync, writeSync } from 'node:fs';
import { run } from './run.js';

const code = await run(process.argv.slice(2), {
  fetch,
  env: process.env,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  // 'wx': never overwrite a file that is there.
  writeNewFile: (path, text) => {
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
  },
});
process.exitCode = code;
