import type { RiskTier } from '@rangefinder-dev/core';
import { classifyFilePath } from './classify.js';
import type { DiffFile } from './diff.js';
import type { Finding } from './findings.js';
import { MAX_TITLE_CHARS } from './findings.js';
import type { Risk } from './risk.js';

/**
 * A lint rule, a type check or a static-analysis warning switched off in the change: a way to make
 * the build pass without fixing what it said. Found by rule, from the added lines of the diff
 * alone, with no model. Only an added line counts: one removed, or already there, is not this
 * change's. It cannot know why a rule was switched off, and there are good reasons; it asks.
 *
 * Built for the marks of ESLint, Biome, TypeScript, Python (flake8, mypy, pylint, bandit), Java
 * (SuppressWarnings, Sonar, PMD, Checkstyle), Go, C#, Rust and Ruby. Documents are not read.
 */

export interface Suppression {
  kind: string;
  file: string;
  /** The line of the new version of the file. */
  line: number;
  /** The mark as it was written, such as `eslint-disable-next-line`. */
  directive: string;
  /** The rule it names, where it names one. */
  rule: string | null;
}

export const MAX_SUPPRESSIONS = 50;
/** The most places one finding names. The rest are counted. */
const MAX_PLACES_SAID = 10;

interface Mark {
  kind: string;
  re: RegExp;
  /** The mark's name, from the match. */
  directive: (m: RegExpExecArray) => string;
  /** The rule, from the match. */
  rule: (m: RegExpExecArray) => string | null;
}

// Each is a single pass over a line, with no nested repeats: a line is read in linear time.
const MARKS: readonly Mark[] = [
  {
    kind: 'eslint',
    re: /\beslint-disable(?:-next-line|-line)?(?![\w-])(?:[ \t]+([@A-Za-z0-9_/-]+))?/,
    directive: (m) => m[0].trim().split(/\s/)[0] ?? 'eslint-disable',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'biome',
    re: /\bbiome-ignore(?:-all|-start|-end)?(?![\w-])(?:[ \t]+([A-Za-z0-9_/-]+))?/,
    directive: (m) => m[0].trim().split(/\s/)[0] ?? 'biome-ignore',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'typescript',
    re: /@ts-(ignore|expect-error|nocheck)\b/,
    directive: (m) => m[0],
    rule: (m) => m[0],
  },
  {
    kind: 'python',
    re: /#[ \t]*noqa\b(?::[ \t]*([A-Z][A-Z0-9]*(?:[ \t]*,[ \t]*[A-Z][A-Z0-9]*)*))?/,
    directive: () => 'noqa',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'python',
    re: /#[ \t]*type:[ \t]*ignore\b/,
    directive: () => 'type: ignore',
    rule: () => 'type: ignore',
  },
  {
    kind: 'python',
    re: /#[ \t]*pylint:[ \t]*disable=([A-Za-z0-9_,-]+)/,
    directive: () => 'pylint: disable',
    rule: (m) => m[1] ?? null,
  },
  { kind: 'python', re: /#[ \t]*nosec\b/, directive: () => 'nosec', rule: () => null },
  {
    kind: 'java',
    re: /@SuppressWarnings\([ \t]*(?:\{[ \t]*)?"([^"]{1,80})"/,
    directive: () => '@SuppressWarnings',
    rule: (m) => m[1] ?? null,
  },
  { kind: 'sonar', re: /\bNOSONAR\b/, directive: () => 'NOSONAR', rule: () => null },
  { kind: 'pmd', re: /\bNOPMD\b/, directive: () => 'NOPMD', rule: () => null },
  { kind: 'checkstyle', re: /\bCHECKSTYLE:OFF\b/, directive: () => 'CHECKSTYLE:OFF', rule: () => null },
  {
    kind: 'go',
    re: /\/\/[ \t]*nolint\b(?::([A-Za-z0-9_,-]+))?/,
    directive: () => 'nolint',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'csharp',
    re: /#pragma[ \t]+warning[ \t]+disable[ \t]+([A-Za-z0-9_]+(?:[ \t]*,[ \t]*[A-Za-z0-9_]+)*)/,
    directive: () => '#pragma warning disable',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'csharp',
    re: /\bSuppressMessage\([ \t]*"([^"]{1,80})"/,
    directive: () => 'SuppressMessage',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'rust',
    re: /#!?\[allow\([ \t]*([A-Za-z0-9_:]+)/,
    directive: () => '#[allow]',
    rule: (m) => m[1] ?? null,
  },
  {
    kind: 'ruby',
    re: /#[ \t]*rubocop:disable[ \t]+([A-Za-z0-9_/]+)/,
    directive: () => 'rubocop:disable',
    rule: (m) => m[1] ?? null,
  },
];

/** The suppressions a change adds, in the order the diff has them, and how many there are in all. */
export function suppressionsIn(files: readonly DiffFile[]): { found: Suppression[]; total: number } {
  const found: Suppression[] = [];
  let total = 0;
  for (const file of files) {
    if (file.binary || file.status === 'deleted' || classifyFilePath(file.path).kind === 'docs') continue;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.type !== 'add' || line.newNumber === null) continue;
        for (const mark of MARKS) {
          const m = mark.re.exec(line.content);
          if (m === null) continue;
          total += 1;
          if (found.length < MAX_SUPPRESSIONS) {
            found.push({
              kind: mark.kind,
              file: file.path,
              line: line.newNumber,
              directive: mark.directive(m),
              rule: mark.rule(m),
            });
          }
        }
      }
    }
  }
  return { found, total };
}

const SEVERITY: Record<RiskTier, Risk> = { high: 'high', medium: 'medium', low: 'low' };

const placeSaid = (one: Suppression): string => {
  const rule = one.rule === null || one.rule === one.directive ? '' : `, rule ${one.rule}`;
  return `line ${one.line}: ${one.directive}${rule}`;
};

/**
 * One finding for each file that adds any, at the severity of the task's tier (not known: medium,
 * and it says so). The title does not count them, so that a decision on it stays with it when
 * the next push adds one more. A rule, not an opinion: it is not given to the second check.
 */
export function suppressionFindings(
  found: readonly Suppression[],
  tier: RiskTier | null,
): Omit<Finding, 'id'>[] {
  const byFile = new Map<string, Suppression[]>();
  for (const one of found) byFile.set(one.file, [...(byFile.get(one.file) ?? []), one]);
  return [...byFile.entries()].map(([file, places]) => {
    const said = places.slice(0, MAX_PLACES_SAID).map(placeSaid).join('; ');
    const more = places.length > MAX_PLACES_SAID ? ` and ${places.length - MAX_PLACES_SAID} more` : '';
    return {
      risk: tier === null ? 'medium' : SEVERITY[tier],
      layer: 4,
      lens: 'standards',
      file,
      lines: { start: places[0]?.line ?? 1, end: places[0]?.line ?? 1 },
      title: `A rule was switched off in ${file}`.slice(0, MAX_TITLE_CHARS),
      body: `This change adds ${places.length === 1 ? 'a suppression' : `${places.length} suppressions`} of a lint, type or analysis rule: ${said}${more}.${tier === null ? ' The risk tier of this change is not known, so this is raised as medium.' : ''}`,
      action:
        'Ask why the rule was switched off here. It is better to fix what the rule said than to hide it; where it has to stay, it should name the rule and carry its reason.',
    };
  });
}
