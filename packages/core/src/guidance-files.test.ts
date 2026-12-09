import { expect, test } from 'vitest';
import { isGuidanceFile } from './guidance-files.js';

test('standing guidance is the files the team and its agents are told to follow, wherever they sit', () => {
  for (const path of [
    '.rangefinder/standards.md',
    'AGENTS.md',
    'packages/api/CLAUDE.md',
    'GEMINI.md',
    'CONTRIBUTING.md',
    '.cursorrules',
    'app/.cursor/rules/style.mdc',
    '.github/copilot-instructions.md',
  ]) {
    expect(isGuidanceFile(path), path).toBe(true);
  }
});

test('an ordinary file, a lint config or a look-alike is not standing guidance', () => {
  for (const path of [
    'README.md',
    'docs/agents.md',
    'src/AGENTS.md.bak',
    '.rangefinder/nested/standards.md',
    'biome.json',
    'src/claims/submit.ts',
    'MYAGENTS.md',
  ]) {
    expect(isGuidanceFile(path), path).toBe(false);
  }
});
