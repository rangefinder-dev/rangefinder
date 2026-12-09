import { createHash } from 'node:crypto';
import {
  type Evidence,
  type FlagLevel,
  MAX_DOCUMENT_CHARS,
  type ProofRow,
  type ProofState,
  type Proved,
  type ReleaseDefectLine,
  type ReleaseDocuments,
  type ReleaseItem,
  type ReleaseVersion,
  RUNG_WORDS,
  type SliceEvidence,
  type SystemProof,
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
  proved: Proved;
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
        /** `unavailable`: source control did not answer for this one comparison. */
        result: CommitComparison | 'not-found' | 'cannot-compare' | 'unavailable';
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
  return (
    line
      .replace(/&/g, '&amp;')
      .replace(/[\\`*_[\]()<>|#~]/g, (c) => `\\${c}`)
      // What many renderers turn into a link or a mention by themselves: a bare address, a www
      // name, an at-name. One escaped character leaves the words as they read and links nothing.
      .replace(/:\/\//g, '\\://')
      .replace(/\bwww\./gi, (c) => `${c.slice(0, 3)}\\.`)
      .replace(/@/g, '\\@')
  );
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
    if (result === 'unavailable')
      lines.push('Source control could not be reached for this comparison, so no commit is listed.');
    else if (result === 'not-found')
      lines.push('One of the two could not be found in the repo, so no commit is listed.');
    else if (result === 'cannot-compare')
      lines.push('This source control cannot compare two refs, so no commit is listed.');
    else {
      for (const commit of result.commits) {
        lines.push(
          `- ${sha7(commit.sha)} ${md(commit.title)}${commit.author ? ` (${md(commit.author, 100)})` : ''}`,
        );
      }
      if (result.truncated) {
        const more = result.total - result.commits.length;
        lines.push(`- and ${plural(more, 'more commit')} ${more === 1 ? 'is' : 'are'} not listed`);
      }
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

/** Where a proved slice's flag stands, for a reader of the notes: who can see it yet. */
function switchedOn(item: ReleaseItem): string {
  if (item.rung === null) return 'no flag step is recorded';
  if (item.rung === 'off') return 'the flag is recorded as off';
  return `${RUNG_WORDS[item.rung]}${item.audience ? ` (${md(item.audience, 100)})` : ''}`;
}

/**
 * What users can now do. The notes are for customers, so a slice is in them only when it is
 * proved AND its flag is recorded as on for everyone (or there is no flag at all). A slice that
 * is proved and not yet on for everyone is listed apart, saying where its flag stands.
 */
function releaseNotes(
  input: PackInput,
  /** For a release of its own: its name, and whether customers can see it (its flag). Otherwise the fix version, by each slice's flag. */
  release?: { name: string; out: boolean; keys: ReadonlySet<string> },
): string {
  const lines = [
    `# Release notes: ${md(release?.name ?? input.version.name)}`,
    '',
    'What users can now do.',
    '',
  ];
  const proved = input.items.filter(
    (item) =>
      item.kind === 'slice' &&
      item.group === 'proved' &&
      (release === undefined || release.keys.has(item.key)),
  );
  const out = proved.filter((item) =>
    release
      ? release.out || input.flagLevel === 'none'
      : input.flagLevel === 'none' || item.rung === 'everyone',
  );
  const waiting = proved.filter((item) => !out.includes(item));
  const intents = new Map(input.slices.map((slice) => [slice.key, slice.intent]));
  if (out.length === 0)
    lines.push(
      release
        ? 'Nothing in this release has complete evidence and is switched on for customers yet.'
        : 'Nothing in this release has complete evidence and is switched on for everyone yet.',
      '',
    );
  const features = [...new Set(out.map((item) => item.feature))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en'),
  );
  for (const feature of features) {
    lines.push(`## ${feature === null ? 'Other changes' : md(feature)}`, '');
    for (const item of out.filter((one) => one.feature === feature)) {
      const intent = firstSentence(intents.get(item.key) ?? '');
      lines.push(`- **${md(item.title)}** (${md(item.key, 100)})${intent ? `: ${md(intent)}` : ''}`);
    }
    lines.push('');
  }
  if (waiting.length > 0) {
    lines.push(
      '## Proved, not yet switched on',
      '',
      'Proved, and not yet on for everyone: not something every user can do today.',
      '',
    );
    for (const item of waiting)
      lines.push(`- **${md(item.title)}** (${md(item.key, 100)}): ${switchedOn(item)}`);
    lines.push('');
  }
  return clip(lines);
}

const defectLine = (defect: ReleaseDefectLine): string =>
  `- ${md(defect.key, 100)} ${md(defect.title)}${defect.priority ? ` (${md(defect.priority, 100)})` : ''}`;

/** A cell's standing in words. What is not a plain pass is said loudly enough not to be read as one. */
const STANDING: Record<ProofState, string> = {
  passed: 'passed',
  overridden: "passed by a person's OVERRIDE of a failing run",
  failed: 'FAILED',
  'failed-since-passed': 'FAILED since it passed',
  disagree: 'a run and a person DISAGREE, and the one that failed has not passed since',
  unconfirmed: 'evidence not complete: the test is not shown to have changed with the wording',
  'flag-unknown': 'evidence not complete: it passed, but whether the flag was on was not said',
  'not-run': 'not run',
  none: 'nothing recorded',
  void: 'VOID: the example has changed since',
};

const flagWords = (flag: string): string => (flag === 'n/a' ? 'flag not said' : `flag ${flag}`);
const who = (from: { kind: string; by?: string | undefined; commit?: string | undefined }): string =>
  from.kind === 'person' ? md(from.by ?? 'a person', 80) : from.commit ? `run ${sha7(from.commit)}` : 'a run';

/** One result, as a line: who, when, with which flag state, what, and anything that qualifies it. */
function resultLine(entry: Evidence, hash: string | undefined): string {
  const head = `${who(entry)} on ${day(entry.at)}, ${flagWords(entry.flag)}`;
  if (entry.exampleHash !== hash) {
    return `${head}: void: for wording the example no longer has (recorded as ${entry.result})`;
  }
  if (entry.override === true) {
    return `${head}: passed, as an OVERRIDE of the failing run, because: ${md(entry.note ?? '', 300)}`;
  }
  const parts = [
    `${head}: ${entry.result}${entry.tests !== undefined ? ` (${plural(entry.tests, 'test')})` : ''}`,
  ];
  if (entry.result === 'failed' && entry.passedAt !== undefined)
    parts.push(`it had passed on ${day(entry.passedAt)}`);
  if (entry.tagged === true) parts.push("the test's tag carries this wording's hash");
  if (entry.unconfirmed === true) {
    parts.push(
      entry.confirmedBy !== undefined && entry.confirmedAt !== undefined
        ? `confirmed by ${md(entry.confirmedBy, 80)} on ${day(entry.confirmedAt)} that the test still fits the wording`
        : 'the test is not shown to have changed with the wording',
    );
  }
  return `${parts.join('; ')}${entry.kind === 'person' && entry.note ? `. ${md(entry.note, 300)}` : ''}`;
}

function systemLine(key: string, proof: SystemProof): string {
  const head = `- ${md(key, 100)} in ${md(proof.environment)}: ${proof.result}`;
  if (proof.kind === 'person') {
    return proof.override === true
      ? `${head}, as an OVERRIDE of the failing run, by ${md(proof.by ?? '', 80)} on ${day(proof.at)}, because: ${md(proof.note ?? '', 300)}`
      : `${head}, recorded by ${md(proof.by ?? '', 80)} on ${day(proof.at)}${proof.note ? `. ${md(proof.note, 300)}` : ''}`;
  }
  const numbers =
    proof.tests !== undefined
      ? `: ${plural(proof.tests, 'test')}, ${(proof.failed ?? 0).toLocaleString('en')} failed outside the slice's examples, ${(proof.skipped ?? 0).toLocaleString('en')} skipped`
      : '';
  return `${head}, by a run${proof.commit ? ` of commit ${sha7(proof.commit)}` : ''} on ${day(proof.at)}${numbers}${proof.passedAt !== undefined ? `; it had passed on ${day(proof.passedAt)}` : ''}.`;
}

function testSummary(input: PackInput): string {
  const { version, environments, defects } = input;
  const lines = [`# Test summary: ${md(version.name)}`, ''];
  lines.push(
    `What was verified, and what is known. A slice's evidence counts as complete in ${md(input.proveIn)}; the flag level is ${input.flagLevel}. A failure newer than a pass stands until whatever failed passes again.`,
    '',
    '## Scope verified',
    '',
    'Examples with evidence, of the examples each slice has, by environment.',
    '',
    `| Slice | ${environments.map((name) => md(name)).join(' | ')} |`,
    `| --- | ${environments.map(() => '---').join(' | ')} |`,
  );
  const proving = (state: ProofState | undefined): boolean => state === 'passed' || state === 'overridden';
  for (const slice of input.slices) {
    const cells =
      slice.examples === 0
        ? environments.map(() => 'n/a: no acceptance examples')
        : environments.map((name) => {
            const passed = slice.grid.filter((row) =>
              proving(row.cells.find((cell) => cell.environment === name)?.state),
            ).length;
            return `${passed} of ${slice.examples}`;
          });
    lines.push(`| ${md(slice.key, 100)} ${md(slice.title)} | ${cells.join(' | ')} |`);
  }
  if (input.slices.length === 0) lines.push('| No slice of this release was read | |');

  lines.push(
    '',
    '## Results by example',
    '',
    'Every result held, by a run or by a person: none stands in for another.',
    '',
  );
  let results = 0;
  for (const slice of input.slices) {
    for (const row of slice.grid) {
      for (const cell of row.cells) {
        if (cell.results.length === 0) continue;
        results += 1;
        lines.push(`- ${md(row.exampleId, 100)} in ${md(cell.environment)}: ${STANDING[cell.state]}`);
        for (const entry of cell.results) lines.push(`  - ${resultLine(entry, slice.hashes[row.exampleId])}`);
      }
    }
  }
  if (results === 0) lines.push('- No result is recorded for any example of a slice of this release.');

  lines.push('', '## Runs drawn on', '');
  let runs = 0;
  for (const slice of input.slices) {
    for (const run of slice.evidence?.runs ?? []) {
      runs += 1;
      lines.push(
        `- ${md(slice.key, 100)}, ${day(run.at)} in ${md(run.environment)}, ${flagWords(run.flag)}${run.commit ? `, commit ${sha7(run.commit)}` : ''}${run.wholeSuite ? ', declared as the whole suite' : ''}: ${plural(run.tests, 'test')}, ${run.tagged.toLocaleString('en')} naming an example of the slice, ${run.untagged.toLocaleString('en')} naming none (${run.failedUntagged.toLocaleString('en')} of those failed), ${run.skipped.toLocaleString('en')} skipped.${run.unknown.length > 0 ? ` Tests named examples the slice does not have: ${run.unknown.map((tag) => md(tag, 130)).join(', ')}.` : ''}${run.oldWording.length > 0 ? ` Examples named with the hash of wording they no longer have: ${run.oldWording.map((id) => md(id, 100)).join(', ')}.` : ''}`,
      );
    }
  }
  if (runs === 0) lines.push('- No automated run has reported evidence for a slice of this release.');

  const systems = input.slices.flatMap((slice) =>
    (slice.evidence?.system ?? []).filter((proof) => proof.flag === 'off').map((proof) => ({ slice, proof })),
  );
  const pointed = input.slices.flatMap((slice) =>
    slice.proved.pointedOut.map((note) => `- ${md(slice.key, 100)}: ${md(note, 600)}`),
  );
  if (systems.length > 0 || pointed.length > 0) {
    lines.push('', '## The system with the flag off', '');
    for (const { slice, proof } of systems) lines.push(systemLine(slice.key, proof));
    lines.push(...pointed);
  }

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
  lines.push('', '## Needs attention', '');
  const attention = input.items.filter((item) => item.group === 'attention');
  if (attention.length === 0)
    lines.push('- Every ticket of this release has complete evidence, or is dark and safe to ship.');
  for (const item of attention)
    lines.push(`- ${md(item.key, 100)} ${md(item.title)}: ${md(item.reason, 1200)}`);
  const dark = input.items.filter((item) => item.group === 'dark');
  if (dark.length > 0) {
    lines.push(
      '',
      '## Shipping dark',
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

/**
 * The release notes of ONE release (an issue of its own, held behind one flag): what its slices
 * let users do. They are out when the release's flag is on for customers, whatever each slice's
 * own flag says. The slices not in the release are not in them.
 */
export function releaseNotesFor(
  input: PackInput,
  release: { name: string; out: boolean },
  sliceKeys: readonly string[],
): string {
  return releaseNotes(input, { ...release, keys: new Set(sliceKeys) });
}

export type DocumentKind = 'change-log' | 'test-summary' | 'release-notes';

/**
 * Identifies one document by its OWN subject: a deployment's change log and test summary, a
 * release's notes. It covers the subject's id and name, the tickets it is of (any order) and the
 * full text. A change to another subject's document changes nothing here.
 */
export function documentHash(
  subject: { kind: 'deployment' | 'release'; id: string; name: string },
  document: DocumentKind,
  keys: readonly string[],
  text: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([subject.kind, subject.id, subject.name, document, [...keys].sort(), text]))
    .digest('hex');
}

export function buildDocuments(input: PackInput): ReleaseDocuments {
  return { changeLog: changeLog(input), releaseNotes: releaseNotes(input), testSummary: testSummary(input) };
}

/**
 * Identifies exactly this pack. It covers: the release's id, its name and whether the tracker
 * marks it released; the keys of the tickets in it (in any order); where the flag of each slice
 * stands (in any order); and the full text of the three documents, which between them carry
 * every result, run, defect and group. A decision is recorded against it; when any of that
 * changes, the hash is another and the decision is seen to be of an older pack.
 */
export function packHash(
  version: Pick<ReleaseVersion, 'id' | 'name' | 'released'>,
  tickets: readonly string[],
  flags: ReadonlyArray<readonly [string, string | null]>,
  documents: ReleaseDocuments,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        version.id,
        version.name,
        version.released,
        [...tickets].sort(),
        [...flags].map(([key, rung]) => `${key}=${rung ?? ''}`).sort(),
        documents.changeLog,
        documents.releaseNotes,
        documents.testSummary,
      ]),
    )
    .digest('hex');
}
