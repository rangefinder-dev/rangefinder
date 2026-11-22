import type { Classification, PullRequestText } from './classify.js';
import { LENSES, type LensName } from './lenses/index.js';

/**
 * Picks the lenses a change triggers, so the model reads the change a few narrow ways instead of every
 * way at once. Deterministic: nothing here asks a model.
 *
 * Ported from pickTriggeredLenses in code-review-lens (scripts/prepare_pr.mjs), which follows
 * references/judge.md. The trigger patterns live with each lens in lenses/index.ts.
 */

export interface LensPick {
  lens: LensName;
  run: boolean;
  /** Why it runs or does not. May quote a path or a word from the diff, so treat it as untrusted. */
  reason: string;
}

export interface SelectLensesInput {
  classification: Classification;
  pullRequest: PullRequestText | null;
  /** How many standing guidance files apply. The original counted the repo's standards files. */
  guidanceCount: number;
  hasSlice: boolean;
  hasPlan: boolean;
}

/** From references/judge.md: past this many lenses the run is long, and the reviewer should be told. */
export const MANY_LENSES = 7;

const STANDARDS_FILE_RE =
  /(^|\/)(?:AGENTS|CLAUDE|CONTRIBUTING)\.md$|\.cursorrules$|\.github\/instructions\//i;

/** A fragment of the diff, made safe to sit inside a one-line reason. */
const quote = (text: string): string =>
  `\`${text
    .replace(/[`\s]+/g, ' ')
    .trim()
    .slice(0, 120)}\``;

export function selectLenses({
  classification,
  pullRequest,
  guidanceCount,
  hasSlice,
  hasPlan,
}: SelectLensesInput): LensPick[] {
  // Changed: the original left out dist/, generated/, node_modules/ and three lockfiles by name. The
  // classifier's "generated" and "lockfile" kinds cover those and their equivalents elsewhere.
  const files = classification.files.filter((f) => f.kind !== 'generated' && f.kind !== 'lockfile');
  const paths = files.map((f) => f.path);
  // Changed: the original counted every file outside tests and config as code, a README or an image
  // included. judge.md says the structure and architecture lenses run when code changes.
  const code = files.filter(
    (f) => (f.group === 'flows' || f.group === 'contracts') && !f.binary && f.kind !== 'docs',
  );
  const description = pullRequest ? `${pullRequest.title}\n${pullRequest.body}` : '';

  const firstAdded = (re: RegExp): string | null => {
    for (const f of files) {
      for (const hunk of f.hunks) {
        for (const line of hunk.lines) {
          if (line.type !== 'add') continue;
          const match = re.exec(line.content);
          if (match) return match[0];
        }
      }
    }
    return null;
  };

  const decide = (lens: LensName): Omit<LensPick, 'lens'> => {
    switch (lens) {
      case 'correctness':
      case 'adversarial':
        return { run: true, reason: 'always' };
      case 'intent': {
        if (hasSlice && hasPlan) return { run: true, reason: 'a slice and a plan were supplied' };
        if (hasPlan) return { run: true, reason: 'a plan was supplied' };
        if (hasSlice) return { run: true, reason: 'a slice was supplied' };
        return { run: false, reason: 'no slice or plan supplied' };
      }
      case 'structure':
        return code.length > 0
          ? { run: true, reason: 'code changed' }
          : { run: false, reason: 'no production code changed' };
      case 'standards': {
        const touched = paths.some((p) => STANDARDS_FILE_RE.test(p));
        if (touched) return { run: true, reason: 'standards/instruction file changed' };
        if (guidanceCount > 0) return { run: true, reason: `${guidanceCount} guidance file(s) apply` };
        return { run: false, reason: 'no guidance files supplied' };
      }
      case 'architecture': {
        const modules = new Set(code.map((f) => f.path.split('/').slice(0, 2).join('/')));
        const run = modules.size >= 2 || files.some((f) => f.group === 'contracts');
        return run
          ? { run, reason: `touches ${modules.size} module(s) / contracts` }
          : { run, reason: 'single module change' };
      }
      default:
        return { run: false, reason: 'no trigger' };
    }
  };

  return LENSES.map((lens): LensPick => {
    const trigger = lens.trigger;
    if (!trigger) return { lens: lens.name, ...decide(lens.name) };
    const path = paths.find((p) => trigger.path.test(p));
    if (path) return { lens: lens.name, run: true, reason: `path ${quote(path)}` };
    const content = trigger.content ? firstAdded(trigger.content) : null;
    if (content) return { lens: lens.name, run: true, reason: `diff signal ${quote(content)}` };
    const claim = trigger.pullRequest?.exec(description)?.[0];
    if (claim) return { lens: lens.name, run: true, reason: `PR description ${quote(claim)}` };
    if (lens.name === 'tests') {
      // Added: the classifier knows more test layouts than the original's path pattern does.
      const test = files.find((f) => f.group === 'tests');
      if (test) return { lens: 'tests', run: true, reason: `path ${quote(test.path)}` };
      // Added: judge.md's "source changed with no test changed" row, which the original never computed.
      const untested = classification.untestedSources[0];
      if (untested) {
        return {
          lens: 'tests',
          run: true,
          reason: `source changed with no test changed: ${quote(untested)}`,
        };
      }
    }
    return { lens: lens.name, run: false, reason: 'no trigger' };
  });
}

export function selectedLensNames(pick: readonly LensPick[]): LensName[] {
  return pick.filter((p) => p.run).map((p) => p.lens);
}
