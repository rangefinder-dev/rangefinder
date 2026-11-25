import { createHash } from 'node:crypto';
import {
  type FlagLevel,
  MAX_DOCUMENT_CHARS,
  type ProofRow,
  type ReleaseDefectLine,
  type ReleaseDocuments,
  type ReleaseItem,
  type ReleaseVersion,
  type SliceEvidence,
} from '@rangefinder-dev/core';
import type { CommitComparison } from '@rangefinder-dev/ports';

/**
 * The three documents of a release, none written by hand:
 *
 * | Document             | For                          | From                                              |
 * | Technical change log | audit, engineers             | source control                                    |
 * | Release notes        | business, support, customers | the tickets of the release that have been proved  |
 * | Test summary         | whoever approves             | the tickets, their evidence and the defects       |
 *
 * Each is Markdown made from what was read, with every piece of text from a ticket, a pull request
 * or a commit escaped. Nothing is added that was not read, no model is asked, and where something
 * could not be read the document says so in its place. They carry no time of their own, so the
 * same facts always make the same documents, and the same hash.
 */

export interface PackSlice {
  key: string;
  title: string;
  /** The slice's intent, as text. Only its first sentence is used. */
  intent: string;
  /** How many acceptance examples the slice has. */
  examples: number;
  /** Each example's wording as it is now, by its id: evidence for any other wording is void. */
  hashes: Readonly<Record<string, string>>;
  /** Null when there is none, or it could not be read. */
  evidence: SliceEvidence | null;
  grid: ProofRow[];
}

export interface PackPullRequest {
  repo: string;
  number: number;
  title: string;
  mergeCommitSha?: string | undefined;
  /** The tickets of the release it mentions. */
  tickets: string[];
  url: string | null;
}

export type PackChanges =
  | { state: 'not-configured' }
  | { state: 'unavailable' }
  | {
      state: 'read';
      /** Merged pull requests only, by repo and number. */
      pullRequests: PackPullRequest[];
      comparisons: Array<{
        repo: string;
        base: string;
        head: string;
        result: CommitComparison | 'not-found' | 'cannot-compare';
      }>;
      /** What was not searched, as plain sentences. */
      notes: string[];
    };

export interface PackInput {
  version: ReleaseVersion;
  flagLevel: FlagLevel;
  proveIn: string;
  environments: readonly string[];
  darkLabel: string;
  items: readonly ReleaseItem[];
  /** The slices of the release that were read in full. */
  slices: readonly PackSlice[];
  defects: {
    fixed: readonly ReleaseDefectLine[];
    open: readonly ReleaseDefectLine[];
    deferred: readonly ReleaseDefectLine[];
    deferredNotListed: number;
    known: boolean;
  };
  changes: PackChanges;
  /** What was cut or not read, as plain sentences: said in the test summary. */
  notes: readonly string[];
}

const MAX_MD = 400;

/**
 * Untrusted text as one line that is only ever text in Markdown: control and invisible characters
 * become spaces, and every character that could start markup, a link, a table cell or an HTML tag
 * is escaped.
 */
export function md(text: string, max = MAX_MD): string {
  const line = Array.from(
    text
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, max)
    .join('');
  return line.replace(/&/g, '&amp;').replace(/[\\`*_[\]()<>|#~]/g, (c) => `\\${c}`);
}

const day = (at: string): string => at.slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const sha7 = (sha: string): string => sha.slice(0, 7);

function clip(lines: string[]): string {
  const text = `${lines.join('\n').trimEnd()}\n`;
  if (text.length <= MAX_DOCUMENT_CHARS) return text;
  const note = '\n\n(Cut here: the rest was too long to show.)\n';
  return `${text.slice(0, MAX_DOCUMENT_CHARS - note.length)}${note}`;
}

/** The first sentence of an intent, or all of a short one. */
function firstSentence(intent: string): string {
  const line = intent.replace(/\s+/g, ' ').trim();
  const end = /[.!?](?=\s|$)/.exec(line);
  return (end ? line.slice(0, end.index + 1) : line).slice(0, 300);
}

function changeLog(input: PackInput): string {
  const { changes, version } = input;
  const lines = [`# Technical change log: ${md(version.name)}`, ''];
  if (changes.state === 'not-configured') {
    lines.push(
      'Source control is not configured, so no change is listed here. Nothing has been invented in its place.',
    );
    return clip(lines);
  }
  if (changes.state === 'unavailable') {
    lines.push(
      'Source control could not be reached, so no change is listed here. Nothing has been invented in its place.',
    );
    return clip(lines);
  }
  lines.push(
    'Every merged pull request that mentions a ticket of this release, in the repos its tasks name. Read from source control.',
    '',
  );
  const repos = [...new Set(changes.pullRequests.map((pr) => pr.repo))].sort();
  if (repos.length === 0) lines.push('No merged pull request mentions a ticket of this release.', '');
  for (const repo of repos) {
    lines.push(`## ${md(repo)}`, '');
    for (const pr of changes.pullRequests
      .filter((one) => one.repo === repo)
      .sort((a, b) => a.number - b.number)) {
      const merge = pr.mergeCommitSha ? `merge commit ${sha7(pr.mergeCommitSha)}` : 'merge commit not given';
      lines.push(
        `- #${pr.number} ${md(pr.title)} (${merge}): ${pr.tickets.map((key) => md(key, 100)).join(', ')}`,
      );
    }
    lines.push('');
  }
  for (const { repo, base, head, result } of changes.comparisons) {
    lines.push(`## Commits in ${md(repo)} between ${md(base)} and ${md(head)}`, '');
    if (result === 'not-found')
      lines.push('One of the two could not be found in the repo, so no commit is listed.');
    else if (result === 'cannot-compare')
      lines.push('This source control cannot compare two refs, so no commit is listed.');
    else {
      for (const commit of result.commits) {
        lines.push(
          `- ${sha7(commit.sha)} ${md(commit.title)}${commit.author ? ` (${md(commit.author, 100)})` : ''}`,
        );
      }
      if (result.truncated)
        lines.push(`- and ${plural(result.total - result.commits.length, 'more commit')} not listed`);
      if (result.total === 0) lines.push('No commit lies between them.');
    }
    lines.push('');
  }
  if (changes.comparisons.length === 0) {
    lines.push(
      'The release names no two refs to compare, so the commits between are not listed. To have them listed, put a line such as `compare: owner/name v1.2.0...v1.3.0` in the description of the release in the tracker.',
      '',
    );
  }
  for (const note of changes.notes) lines.push(`Note: ${md(note, 600)}`);
  return clip(lines);
}

function releaseNotes(input: PackInput): string {
  const lines = [`# Release notes: ${md(input.version.name)}`, '', 'What users can now do.', ''];
  const proved = input.items.filter((item) => item.kind === 'slice' && item.group === 'proved');
  if (proved.length === 0) {
    lines.push('Nothing in this release is proved and switched on for users yet.');
    return clip(lines);
  }
  const intents = new Map(input.slices.map((slice) => [slice.key, slice.intent]));
  const features = [...new Set(proved.map((item) => item.feature))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en'),
  );
  for (const feature of features) {
    lines.push(`## ${feature === null ? 'Other changes' : md(feature)}`, '');
    for (const item of proved.filter((one) => one.feature === feature)) {
      const intent = firstSentence(intents.get(item.key) ?? '');
      lines.push(`- **${md(item.title)}** (${md(item.key, 100)})${intent ? `: ${md(intent)}` : ''}`);
    }
    lines.push('');
  }
  return clip(lines);
}

const defectLine = (defect: ReleaseDefectLine): string =>
  `- ${md(defect.key, 100)} ${md(defect.title)}${defect.priority ? ` (${md(defect.priority, 100)})` : ''}`;

function testSummary(input: PackInput): string {
  const { version, environments, defects } = input;
  const lines = [`# Test summary: ${md(version.name)}`, ''];
  lines.push(
    `What was verified, and what is known. A slice counts as proved in ${md(input.proveIn)}, with a flag that is ${input.flagLevel}.`,
    '',
    '## Scope verified',
    '',
    'Examples with passing evidence, of the examples each slice has, by environment.',
    '',
    `| Slice | ${environments.map((name) => md(name)).join(' | ')} |`,
    `| --- | ${environments.map(() => '---').join(' | ')} |`,
  );
  for (const slice of input.slices) {
    const cells =
      slice.examples === 0
        ? environments.map(() => 'n/a: no acceptance examples')
        : environments.map((name) => {
            const passed = slice.grid.filter(
              (row) => row.cells.find((cell) => cell.environment === name)?.state === 'passed',
            ).length;
            return `${passed} of ${slice.examples}`;
          });
    lines.push(`| ${md(slice.key, 100)} ${md(slice.title)} | ${cells.join(' | ')} |`);
  }
  if (input.slices.length === 0) lines.push('| No slice of this release was read | |');
  lines.push('', '## Automated results', '');
  let runs = 0;
  for (const slice of input.slices) {
    const run = slice.evidence?.runs.at(-1);
    if (run) {
      runs += 1;
      lines.push(
        `- ${md(slice.key, 100)}: last run reported on ${day(run.at)} in ${md(run.environment)}${run.flag === 'n/a' ? '' : ` with the flag ${run.flag}`}${run.commit ? `, commit ${sha7(run.commit)}` : ''}: ${plural(run.tests, 'test')}, ${run.tagged.toLocaleString('en')} naming an example of the slice, ${run.untagged.toLocaleString('en')} naming none (${run.failedUntagged.toLocaleString('en')} of those failed).${run.unknown.length > 0 ? ` Tests named examples the slice does not have: ${run.unknown.map((tag) => md(tag, 130)).join(', ')}.` : ''}`,
      );
    }
    for (const proof of slice.evidence?.system ?? []) {
      lines.push(
        `- ${md(slice.key, 100)}: With the flag ${proof.flag} in ${md(proof.environment)}: ${proof.result}, ${proof.kind === 'person' ? `recorded by ${md(proof.by ?? '', 80)}` : `by a run${proof.tests !== undefined ? ` of ${plural(proof.tests, 'test')}` : ''}`} on ${day(proof.at)}.`,
      );
    }
  }
  if (runs === 0) lines.push('- No automated run has reported evidence for a slice of this release.');
  lines.push('', "## People's proofs", '');
  let people = 0;
  for (const slice of input.slices) {
    for (const entry of slice.evidence?.entries ?? []) {
      if (entry.kind !== 'person') continue;
      people += 1;
      // A proof of wording the example no longer has is said as that, never as a pass or a failure.
      const result =
        slice.hashes[entry.exampleId] === entry.exampleHash
          ? entry.result
          : `void: the example has changed since (it was recorded as ${entry.result})`;
      lines.push(
        `- ${md(entry.exampleId, 100)} in ${md(entry.environment)}${entry.flag === 'n/a' ? '' : ` (flag ${entry.flag})`}: ${result}, by ${md(entry.by ?? '', 80)} on ${day(entry.at)}${entry.note ? `. ${md(entry.note, 500)}` : ''}`,
      );
    }
  }
  if (people === 0) lines.push('- Nobody has recorded a proof of their own for a slice of this release.');
  if (!defects.known) {
    lines.push(
      '',
      '## Defects',
      '',
      'n/a: the tracker is not set up to read defects, so none can be listed, fixed or deferred.',
    );
  } else {
    lines.push('', '## Defects fixed', '');
    if (defects.fixed.length === 0) lines.push('- No defect carrying this release is done.');
    for (const defect of defects.fixed) lines.push(defectLine(defect));
    if (defects.open.length > 0) {
      lines.push('', '## Defects in this release still open', '');
      for (const defect of defects.open) lines.push(defectLine(defect));
    }
    lines.push('', '## Known defects deferred', '', 'Open, and not carrying this release.', '');
    if (defects.deferred.length === 0 && defects.deferredNotListed === 0) lines.push('- None is known.');
    for (const defect of defects.deferred) lines.push(defectLine(defect));
    if (defects.deferredNotListed > 0)
      lines.push(`- and ${plural(defects.deferredNotListed, 'more', 'more')} not listed here`);
  }
  lines.push('', '## Not proved, and why', '');
  const attention = input.items.filter((item) => item.group === 'attention');
  if (attention.length === 0)
    lines.push('- Every ticket of this release is proved, or dark and safe to ship.');
  for (const item of attention)
    lines.push(`- ${md(item.key, 100)} ${md(item.title)}: ${md(item.reason, 1200)}`);
  const dark = input.items.filter((item) => item.group === 'dark');
  if (dark.length > 0) {
    lines.push(
      '',
      `## Shipping dark`,
      '',
      `Merged and inactive (the "${md(input.darkLabel, 100)}" label). Not in the release notes.`,
      '',
    );
    for (const item of dark) lines.push(`- ${md(item.key, 100)} ${md(item.title)}: ${md(item.reason, 1200)}`);
  }
  if (input.notes.length > 0) {
    lines.push('', '## Not read', '');
    for (const note of input.notes) lines.push(`- ${md(note, 600)}`);
  }
  return clip(lines);
}

export function buildDocuments(input: PackInput): ReleaseDocuments {
  return { changeLog: changeLog(input), releaseNotes: releaseNotes(input), testSummary: testSummary(input) };
}

/**
 * Identifies exactly this pack: the release, the tickets in it (in any order) and the three
 * documents. A decision is recorded against it; when a ticket joins or leaves, or anything the
 * documents say changes, the hash is another and the decision is seen to be of an older pack.
 */
export function packHash(
  version: Pick<ReleaseVersion, 'id' | 'name'>,
  tickets: readonly string[],
  documents: ReleaseDocuments,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        version.id,
        version.name,
        [...tickets].sort(),
        documents.changeLog,
        documents.releaseNotes,
        documents.testSummary,
      ]),
    )
    .digest('hex');
}
