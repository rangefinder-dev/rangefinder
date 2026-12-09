import { constants, type Dirent, globSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigError, type Deps, releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  EvidenceFullError,
  type FlagAt,
  FUTURE_SKEW_MS,
  flagState,
  isLinkUrl,
  matchExampleTag,
  type ProofState,
  RELEASE_GROUP_WORDS,
  RELEASE_GROUPS,
  type ReleasePackResponse,
  RUNG_WORDS,
  type SliceProofResponse,
  shortHash,
  type User,
  unknownExampleTags,
} from '@rangefinder-dev/core';
import {
  NOTE_UNREADABLE,
  NoteNotKeptError,
  NoteUnreadableError,
  SliceStoriesRefusedError,
} from '@rangefinder-dev/ports';
import {
  addEvidence,
  EvidenceNoteFullError,
  evidenceFromRun,
  type JUnitCase,
  JUnitError,
  MAX_JUNIT_BYTES,
  MAX_JUNIT_CASES,
  parseJUnit,
  readEvidence,
} from '@rangefinder-dev/release';
import {
  buildReleasePack,
  gateNotice,
  listReleaseVersions,
  ReleaseRequestError,
  readSliceProof,
  recordGateLine,
} from '@rangefinder-dev/server';
import { SPEC_MARKER } from '@rangefinder-dev/specify';
import { outDirRefusal, settled, writeFresh } from './audit-command.js';
import { AUTOMATION, InputError, type Lines } from './plan-commands.js';

/** The most JUnit files one report reads. Surefire and Gradle write one file per test class. */
export const MAX_JUNIT_FILES = 2_000;
/** The most bytes one report reads in all, across its files. */
export const MAX_JUNIT_TOTAL_BYTES = 200_000_000;
/** How deep a directory given to --junit is looked into. */
const MAX_JUNIT_DEPTH = 8;
/** How long a build waits before looking a second time that its evidence stayed written. */
const DEFAULT_SETTLE_MS = 1_500;

function moduleOrFail(deps: Deps): void {
  if (deps.config.modules.release !== true) {
    throw new ConfigError(
      'Proof and release are switched off here: set modules.release to true in the config (docs/release.md).',
    );
  }
}

/** The person at the keyboard, when the config names one; a pipeline has nobody. */
const person = (deps: Deps): User =>
  deps.config.identity.kind === 'local' ? deps.config.identity.user : AUTOMATION;

/** The bytes of one regular file, read no further than a report may be long. */
async function readReport(path: string): Promise<Uint8Array> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Non-blocking, so opening a pipe with no writer returns at once instead of waiting for one.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile())
      throw new InputError(`The JUnit file ${path} could not be read: it is not a regular file.`);
    if (info.size > MAX_JUNIT_BYTES) throw new InputError(`The JUnit file ${path} is too large to read.`);
    const buffer = Buffer.allocUnsafe(info.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`The JUnit file ${path} could not be read.`);
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The .xml files under a directory, by name, links never followed, no deeper than a report tree goes. */
function xmlUnder(dir: string, depth: number, found: string[], limit: number): void {
  if (depth > MAX_JUNIT_DEPTH || found.length > limit) return;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new InputError(`The directory ${dir} could not be read.`);
  }
  for (const entry of entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))) {
    if (found.length > limit) return;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) xmlUnder(path, depth + 1, found, limit);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.xml')) found.push(path);
  }
}

/**
 * The files `--junit` names: a file as it is, a directory as every .xml file under it, and a
 * pattern with `*` as what it matches (for a shell that did not expand it). More files than the
 * bound is an error that says so, never a silent cut.
 */
function junitFiles(given: readonly string[], maxFiles: number): string[] {
  const files: string[] = [];
  for (const one of given) {
    let kind: 'file' | 'dir' | 'none' = 'none';
    try {
      const info = statSync(one);
      kind = info.isDirectory() ? 'dir' : 'file';
    } catch {
      kind = 'none';
    }
    if (kind === 'dir') {
      const before = files.length;
      xmlUnder(one, 0, files, maxFiles);
      if (files.length === before) throw new InputError(`The directory ${one} holds no .xml file.`);
    } else if (kind === 'file') files.push(one);
    else if (/[*?[]/.test(one)) {
      const matched = globSync(one)
        .filter((path) => {
          try {
            return statSync(path).isFile();
          } catch {
            return false;
          }
        })
        .sort();
      if (matched.length === 0) throw new InputError(`The pattern ${one} matched no file.`);
      files.push(...matched);
    } else files.push(one);
    if (files.length > maxFiles) {
      throw new InputError(
        `--junit names more than ${maxFiles.toLocaleString('en')} JUnit files, which is more than one report reads. Nothing was recorded. Report a narrower set, or join the files in the build first.`,
      );
    }
  }
  return [...new Set(files)];
}

export interface EvidenceReportOptions {
  slice: string;
  /** Files, directories or patterns. */
  junit: string[];
  environment: string;
  /** Always said: `n/a` is for a slice that has no flag. It is never assumed. */
  flag: FlagAt;
  commit?: string | undefined;
  runUrl?: string | undefined;
  /** The build says these files are the whole suite. */
  wholeSuite: boolean;
  /** When the tests ran, if not now. Never in the future. */
  at?: string | undefined;
  /** How long to wait before looking a second time that the evidence stayed. Tests pass 0. */
  settleMs?: number | undefined;
  maxFiles?: number | undefined;
  maxTotalBytes?: number | undefined;
}

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * What a build calls after its tests: reads the JUnit files, finds the tests that name an example
 * of the slice, and keeps what they show as the slice's evidence for that environment, in the
 * tracker, as the service account. It is the only way a run's evidence is ever written. It writes
 * that one note and its line in the gate log, and nothing else: it moves nothing and decides
 * nothing, and a failing test does not fail this command, because the evidence of a failure is
 * evidence too. What it wrote is read back, so that a second job reporting at the same moment
 * cannot lose it in silence.
 */
export async function evidenceReportCommand(deps: Deps, options: EvidenceReportOptions): Promise<Lines> {
  moduleOrFail(deps);
  const writer = deps.trackerWriter;
  if (!writer) {
    throw new ConfigError(
      'Writing to the tracker is switched off: set tracker.writes.enabled to true in the config to keep evidence there.',
    );
  }
  const settings = releaseSettings(deps.config);
  if (!settings.environments.includes(options.environment)) {
    throw new InputError(
      `--environment must be one of release.environments in the config: ${settings.environments.join(', ')}.`,
    );
  }
  const commit = options.commit?.toLowerCase();
  if (commit !== undefined && !/^[0-9a-f]{7,64}$/.test(commit)) {
    throw new InputError('--commit must be a commit id: 7 to 64 hexadecimal characters.');
  }
  if (options.runUrl !== undefined && !isLinkUrl(options.runUrl)) {
    throw new InputError('--run-url must be an absolute https address.');
  }
  const now = deps.clock.now();
  let at = now.toISOString();
  if (options.at !== undefined) {
    const said = new Date(options.at);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(options.at) || Number.isNaN(said.getTime())) {
      throw new InputError('--at must be a time such as 2026-11-20T10:00:00Z.');
    }
    // A result dated ahead of the clock would win every merge from then on.
    if (said.getTime() > now.getTime() + FUTURE_SKEW_MS) {
      throw new InputError('--at is in the future. Nothing was recorded.');
    }
    at = said.toISOString();
  }
  if (options.junit.length === 0) throw new InputError('Give at least one JUnit file with --junit.');
  const files = junitFiles(options.junit, options.maxFiles ?? MAX_JUNIT_FILES);
  const maxBytes = options.maxTotalBytes ?? MAX_JUNIT_TOTAL_BYTES;
  // Every file is read and understood before the tracker is asked for anything.
  const cases: JUnitCase[] = [];
  let bytesRead = 0;
  for (const path of files) {
    const bytes = await readReport(path);
    bytesRead += bytes.byteLength;
    if (bytesRead > maxBytes) {
      throw new InputError(
        `The JUnit files hold more than ${maxBytes.toLocaleString('en')} bytes between them, which is more than one report reads. Nothing was recorded. Report a narrower set of files.`,
      );
    }
    try {
      cases.push(...parseJUnit(bytes).cases);
    } catch (error) {
      if (!(error instanceof JUnitError)) throw error;
      // The reason is fixed words: nothing from inside the file is repeated.
      throw new InputError(`The JUnit file ${path} ${error.message}. Nothing was recorded.`);
    }
    if (cases.length > MAX_JUNIT_CASES) {
      throw new InputError(
        `The JUnit files hold more than ${MAX_JUNIT_CASES.toLocaleString('en')} test cases. Nothing was recorded.`,
      );
    }
  }
  if (cases.length === 0) throw new InputError('The JUnit files hold no test case. Nothing was recorded.');

  const slice = await deps.tracker.getSlice(options.slice);
  if (!slice) throw new InputError(`Slice ${brief(options.slice, 60)} was not found.`);
  // What runs have shown before, in every environment: it says whether a test has kept up with its example's wording.
  const before = await readEvidence(deps.tracker, slice.key, settings.environments, now);
  // For a slice shown from stories: whether it held any note of its own before this run.
  const apartBefore = slice.grouped ? ((await deps.tracker.notesApart?.(slice.key)) ?? null) : null;
  const read = evidenceFromRun(
    slice,
    cases,
    {
      environment: options.environment,
      flag: options.flag,
      at,
      commit,
      runUrl: options.runUrl,
      wholeSuite: options.wholeSuite,
    },
    (before.evidence?.entries ?? []).filter((entry) => entry.kind === 'automated'),
  );
  let kept: Awaited<ReturnType<typeof addEvidence>>;
  try {
    kept = await addEvidence(
      { tracker: deps.tracker, writer },
      slice.key,
      options.environment,
      read,
      AUTOMATION,
      {
        settleMs: options.settleMs ?? DEFAULT_SETTLE_MS,
      },
    );
  } catch (error) {
    // Each of these says what happened and what to do, in fixed words.
    if (error instanceof NoteUnreadableError) {
      throw new InputError(
        `${slice.key}, ${options.environment}: ${NOTE_UNREADABLE} Remove or repair Rangefinder's proof note for ${options.environment} on the ticket, then report again.`,
      );
    }
    if (error instanceof EvidenceNoteFullError || error instanceof NoteNotKeptError)
      throw new InputError(error.message);
    // For a slice shown from several stories: its stories could not be read, or are not what
    // they were. Nothing was written, and the fixed phrase says so.
    if (error instanceof SliceStoriesRefusedError) throw new InputError(error.reason);
    if (error instanceof EvidenceFullError) throw new InputError(`${error.message}.`);
    throw error;
  }
  if (!kept) throw new InputError(`Slice ${brief(options.slice, 60)} could not be written to.`);

  const flagWords = options.flag === 'n/a' ? 'with no flag state (n/a)' : `with the flag ${options.flag}`;
  const stories = slice.grouped && slice.grouped.from.length > 1 ? slice.grouped.from : [];
  const out: string[] = [];
  // The key given was a story of the slice, not the key it is shown under: say where this went.
  if (stories.length > 0 && options.slice.trim().toUpperCase() !== slice.key.toUpperCase()) {
    out.push(
      `${brief(options.slice.trim().toUpperCase(), 60)} is one of the stories of a slice shown from ${stories.length} stories (${stories.slice(0, 12).join(', ')}${stories.length > 12 ? ', ...' : ''}). The evidence is recorded for that slice, ${slice.key}.`,
    );
  }
  out.push(
    `${slice.key}: evidence recorded for ${options.environment}, ${flagWords}, from ${count(files.length, 'file')} (${count(cases.length, 'test')}).`,
  );
  const width = Math.max(0, ...slice.examples.map((example) => example.id.length));
  const err: string[] = [];
  for (const example of slice.examples) {
    const entry = read.entries.find((one) => one.exampleId === example.id);
    out.push(
      entry
        ? `  ${example.id.padEnd(width)}  ${entry.result.padEnd(7)}  (${count(entry.tests ?? 0, 'test')})${entry.tagged ? ", the tag carries this wording's hash" : ''}${entry.unconfirmed && !entry.confirmedBy ? ', recorded but not proving: see below' : ''}`
        : `  ${example.id.padEnd(width)}  no test proves it`,
    );
    if (read.unconfirmed.includes(example.id)) {
      err.push(
        `Warning: ${example.id} was reworded after its test last proved it, and the test's tag carries no hash, so the test is not shown to have changed with the wording. The result is recorded and proves nothing until a person confirms it on the slice's page, or the tag carries the new hash: [${example.id}@${shortHash(example.hash)}].`,
      );
    }
  }
  for (const id of read.run.oldWording) {
    const example = slice.examples.find((one) => one.id === id);
    err.push(
      `Warning: a test names the old wording of ${id}: its tag carries a hash the example no longer has. Nothing was recorded for it.${example ? ` The wording now is [${id}@${shortHash(example.hash)}].` : ''}`,
    );
  }
  out.push(
    `${count(read.run.untagged, 'test')} name${read.run.untagged === 1 ? 's' : ''} no example of the slice (${read.run.failedUntagged.toLocaleString('en')} of them failed). They are counted; nothing more is read into them.`,
  );
  const system = read.system[0];
  if (system) {
    out.push(
      `With the flag off, the whole suite ${system.result} outside the slice's examples: ${count(system.tests ?? 0, 'test')}, ${(system.failed ?? 0).toLocaleString('en')} failed there, ${(system.skipped ?? 0).toLocaleString('en')} skipped. Recorded as a ${system.result === 'passed' ? 'pass' : 'failure'} of the system with the flag off.`,
    );
  } else if (read.noSystem !== null) out.push(read.noSystem);
  if (options.flag === 'n/a' && settings.flagLevel !== 'none') {
    err.push(
      `Warning: --flag n/a says the slice has no flag, and release.flagLevel is ${settings.flagLevel}: a pass recorded this way proves nothing here (a failure still counts). Say --flag on or --flag off.`,
    );
  }
  if (read.run.unknown.length > 0) {
    err.push(
      `Warning: a test names an example the slice does not have: ${read.run.unknown.join(', ')}. Nothing was recorded for it.`,
    );
  }
  err.push(...storyTagWarnings(slice, stories, cases));
  // Ids that evidence was recorded for before and that the slice no longer has: its examples
  // were named after another key then. Said plainly, never left as "names no example".
  const shown = new Set(slice.examples.map((example) => example.id));
  const gone = [...new Set((before.evidence?.entries ?? []).map((entry) => entry.exampleId))].filter(
    (id) => !shown.has(id),
  );
  if (gone.length > 0) {
    err.push(
      `Warning: evidence recorded before names ${gone.slice(0, 5).join(', ')}${gone.length > 5 ? ' and others' : ''}, which this slice\u2019s examples no longer include: they are now ${
        slice.examples.length > 0
          ? slice.examples
              .slice(0, 5)
              .map((example) => example.id)
              .join(', ')
          : 'none'
      }. That evidence is kept and proves none of them. Tests still tagged with the old ids record nothing: tag them with the ids above.`,
    );
  }
  if (
    apartBefore !== null &&
    apartBefore.followed === 0 &&
    (apartBefore.counted === 0 || apartBefore.members.length === 1)
  ) {
    err.push(
      'Note: before this run nothing on this slice\u2019s stories named any other story. If it was shown under another story before, earlier records, evidence among them, may be on a story that is no longer in view.',
    );
  }
  if (stories.length > 0 && (await deps.tracker.getNote(slice.key, SPEC_MARKER)) === null) {
    err.push(
      `Note: this slice is shown from several stories and has no specification, so the ids of its examples follow ${slice.key}, the story it is shown under: they will change if another story comes to lead it. Starting a specification fixes them.`,
    );
  }
  if (slice.examples.length === 0)
    err.push('Warning: the slice has no acceptance examples, so no test can prove one.');
  const tally = (result: string) => read.entries.filter((entry) => entry.result === result).length;
  const parts = [
    tally('passed') > 0 || read.entries.length === 0 ? `${count(tally('passed'), 'example')} passed` : null,
    tally('failed') > 0 ? `${tally('failed')} failed` : null,
    tally('not-run') > 0 ? `${tally('not-run')} not run` : null,
  ].filter((part): part is string => part !== null);
  const logged = await recordGateLine(
    deps,
    slice.key,
    `Evidence from a run in ${options.environment}${options.flag === 'n/a' ? '' : ` with the flag ${options.flag}`}${commit ? `, commit ${commit.slice(0, 7)}` : ''}: ${parts.join(', ')}`,
    AUTOMATION,
  );
  // A line that could not be written is said: the evidence above is recorded all the same.
  if (!logged.written && logged.why !== null) err.push(`Warning: ${gateNotice(logged.why)}`);
  return { out, err };
}

/** The most tags naming a story that one report warns of. */
const MAX_STORY_TAGS = 20;

/**
 * For a slice shown from several stories: the tags in the run that are shaped like an example of
 * one of its OTHER stories. An example's id is named after one key only (the key the slice was
 * shown under when its examples were given their ids), and a test proves an example only by that
 * id. A tag with another story's key proves nothing, and is said. An id to use is named only
 * when the tag carries the hash of an example's wording, which says which example it meant;
 * never by the number in the tag, since E1 under one key need not be E1 under another. Without
 * that the slice's examples are listed with their words, for a person to choose.
 */
function storyTagWarnings(
  slice: { key: string; examples: ReadonlyArray<{ id: string; hash: string; then: string }> },
  stories: readonly string[],
  cases: readonly JUnitCase[],
): string[] {
  if (stories.length === 0) return [];
  const ids = slice.examples.map((example) => example.id);
  // What the ids are named after: the part before the last hyphen of the first, or the slice's key.
  const namedAfter = ids[0]?.replace(/-[^-]*$/, '') || slice.key;
  /** Each tag found, with the hash it carries wherever it carries one. */
  const found = new Map<string, { story: string; hash: string | null }>();
  for (const story of stories) {
    if (story.toUpperCase() === namedAfter.toUpperCase() || story.toUpperCase() === slice.key.toUpperCase())
      continue;
    for (const one of cases) {
      const text = `${one.suite} ${one.name}`;
      for (const tag of unknownExampleTags(text, story, ids)) {
        const hash = matchExampleTag(text, tag)?.hash ?? null;
        const held = found.get(tag);
        if (held) held.hash ??= hash;
        else if (found.size < MAX_STORY_TAGS) found.set(tag, { story: story.toUpperCase(), hash });
      }
    }
  }
  const listed =
    slice.examples.length > 0
      ? slice.examples
          .slice(0, 20)
          .map((example) => `${example.id} (${brief(example.then, 80)})`)
          .join('; ')
      : 'none';
  return [...found].map(([tag, { story, hash }]) => {
    const meant = hash === null ? undefined : slice.examples.find((example) => example.hash.startsWith(hash));
    const use = meant
      ? `Its tag carries the hash of the wording of ${meant.id}: the id to use is ${meant.id}.`
      : `Which example it meant is not guessed from its number. The slice\u2019s examples are: ${listed}.`;
    return `Warning: a test names ${brief(tag, 100)}. ${story} is one of the stories of this slice, not the slice: its examples are named after ${namedAfter}. Nothing was recorded for that tag. ${use}`;
  });
}

const refusal = (error: unknown, what: string): never => {
  if (error instanceof ReleaseRequestError) {
    if (error.code === 'slice_not_found') throw new InputError(`Slice ${what} was not found.`);
    if (error.code === 'release_not_found') throw new InputError(`Release ${what} was not found.`);
  }
  throw error;
};

const STATE_WORDS: Record<ProofState, string> = {
  passed: 'passed',
  overridden: 'overridden',
  failed: 'failed',
  'failed-since-passed': 'failed since it passed',
  disagree: 'run and person disagree',
  unconfirmed: 'unconfirmed wording',
  'flag-unknown': 'flag not said',
  'not-run': 'not run',
  none: 'none',
  void: 'void',
};

/** Every line is fixed words and text made printable, so a ticket cannot forge a line. */
export function formatProof(sliceKey: string, proof: SliceProofResponse): string[] {
  const lines = [`Proof for ${brief(sliceKey, 60)}`, ''];
  if (proof.grid.length === 0) lines.push('The slice has no acceptance examples.');
  else {
    // The short hash beside each example is what a test's tag may carry: [ID@hash].
    const named = proof.grid.map((row) => `${brief(row.exampleId, 100)} (${shortHash(row.hash)})`);
    const width = Math.max(7, ...named.map((name) => name.length));
    const cell = Math.max(
      8,
      ...proof.environments.map((name) => name.length),
      ...Object.values(STATE_WORDS).map((w) => w.length),
    );
    lines.push(
      `${'Example'.padEnd(width)}  ${proof.environments.map((name) => name.padEnd(cell)).join('  ')}`.trimEnd(),
    );
    proof.grid.forEach((row, index) => {
      lines.push(
        `${(named[index] ?? '').padEnd(width)}  ${row.cells.map((one) => STATE_WORDS[one.state].padEnd(cell)).join('  ')}`.trimEnd(),
      );
    });
  }
  lines.push('');
  lines.push(
    proof.proved.state === 'proved'
      ? `Evidence complete in ${proof.proved.environment}.`
      : proof.proved.state === 'n/a'
        ? `Whether the evidence is complete in ${proof.proved.environment}: n/a.`
        : `Evidence not complete in ${proof.proved.environment}.`,
  );
  for (const reason of proof.proved.reasons) lines.push(`  ${brief(reason, 600)}`);
  for (const note of proof.proved.pointedOut) lines.push(`  Worth a look: ${brief(note, 600)}`);
  for (const system of proof.system) {
    const numbers =
      system.kind === 'automated' && system.tests !== undefined
        ? ` (${system.tests} tests, ${system.failed ?? 0} failed outside the slice's examples, ${system.skipped ?? 0} skipped${system.commit ? `, commit ${system.commit.slice(0, 7)}` : ''})`
        : '';
    lines.push(
      `The system with the flag ${system.flag} in ${system.environment}: ${system.result}${system.override ? ', as an override of the failing run' : ''}, ${system.kind === 'person' ? `recorded by ${brief(system.by ?? '', 80)}` : 'by a run'} on ${system.at.slice(0, 10)}${numbers}.`,
    );
  }
  if (proof.flag.level === 'none') lines.push('Flag: slices here are released behind no flag.');
  else {
    const state = flagState(proof.flag.steps);
    lines.push(
      `Flag (${proof.flag.level}, ${brief(proof.flag.source, 60)}): ${state ? `${RUNG_WORDS[state.rung]}${state.audience ? ` (${brief(state.audience, 100)})` : ''}, since ${state.at.slice(0, 10)}, by ${brief(state.by, 80)}` : 'nothing is recorded'}.`,
    );
  }
  if (proof.flag.mismatch) lines.push(`  ${proof.flag.mismatch}`);
  const dark = [...(proof.dark.slice ? [sliceKey] : []), ...proof.dark.tasks];
  lines.push(
    proof.dark.known
      ? `Dark: ${dark.length > 0 ? dark.map((key) => brief(key, 60)).join(', ') : `nothing carries the "${brief(proof.dark.label, 60)}" label`}.`
      : 'Dark: the tracker could not say.',
  );
  for (const note of proof.notes) lines.push(`Note: ${brief(note, 600)}`);
  return lines;
}

export async function evidenceShowCommand(
  deps: Deps,
  sliceKey: string,
  options: { json: boolean },
): Promise<Lines> {
  moduleOrFail(deps);
  const proof = await readSliceProof(deps, sliceKey).catch((error: unknown) =>
    refusal(error, brief(sliceKey, 60)),
  );
  return { out: options.json ? [JSON.stringify(proof, null, 2)] : formatProof(sliceKey, proof), err: [] };
}

/** The pack of the release with this name, or failing that this id. */
async function packFor(deps: Deps, version: string): Promise<ReleasePackResponse> {
  moduleOrFail(deps);
  const { versions } = await listReleaseVersions(deps);
  const found = versions.find((one) => one.name === version) ?? versions.find((one) => one.id === version);
  if (!found) {
    throw new InputError(
      `Release ${brief(version, 60)} was not found among the releases not yet released and those released lately.`,
    );
  }
  return buildReleasePack(deps, found.id, person(deps)).catch((error: unknown) =>
    refusal(error, brief(version, 60)),
  );
}

export function formatRelease(pack: ReleasePackResponse): string[] {
  const { version } = pack;
  const lines = [
    `Release ${brief(version.name, 100)}${version.released ? ' (released)' : ''}${version.releaseDate ? `, ${version.releaseDate}` : ''}`,
    `A slice's evidence counts as complete in ${pack.proveIn}; the flag is ${pack.flagLevel}.`,
    '',
  ];
  for (const group of RELEASE_GROUPS) {
    const items = pack.items.filter((item) => item.group === group);
    lines.push(`${RELEASE_GROUP_WORDS[group]} (${items.length})`);
    for (const item of items) {
      lines.push(`  ${brief(item.key, 60)} ${brief(item.title, 120)}${item.dark ? ' [dark]' : ''}`);
      lines.push(`    ${brief(item.reason, 600)}`);
      if (item.mismatch) lines.push(`    ${item.mismatch}`);
    }
    lines.push('');
  }
  const { defects } = pack;
  lines.push(
    defects.known
      ? `Defects: ${defects.fixed.length} fixed, ${defects.open.length} in this release still open, ${defects.deferred.length + defects.deferredNotListed} known and deferred.`
      : 'Defects: n/a, the tracker is not set up to read defects.',
  );
  for (const changed of pack.changedAfterProof) {
    lines.push(
      `Changed after it was proved: ${brief(changed.key, 60)} (${changed.examples.map((id) => brief(id, 60)).join(', ')})`,
    );
  }
  lines.push(`Pack ${pack.hash.slice(0, 12)}, ${count(pack.tickets.length, 'ticket')}.`);
  if (pack.decisions.length === 0) lines.push('No decision is recorded.');
  for (const decision of pack.decisions) {
    // Never called current while it is on some of the slices only, or of an older pack.
    const standing = decision.current
      ? 'on this pack, on every slice'
      : `${decision.slices < decision.of ? `recorded on ${decision.slices} of ${decision.of} slices` : `on all ${decision.of} slices`}${decision.samePack ? '' : ', made on an older pack'}`;
    lines.push(
      `Decision${decision.replaced ? `, since replaced by a later one of ${brief(decision.by, 80)}` : ''}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${brief(decision.by, 80)} on ${decision.at.slice(0, 10)} (${standing}). ${brief(decision.reason, 600)}`,
    );
  }
  for (const note of pack.notes) lines.push(`Note: ${brief(note, 600)}`);
  return lines;
}

export async function releaseShowCommand(
  deps: Deps,
  version: string,
  options: { json: boolean },
): Promise<Lines> {
  const pack = await packFor(deps, version);
  return { out: options.json ? [JSON.stringify(pack, null, 2)] : formatRelease(pack), err: [] };
}

const DOCUMENTS = [
  ['change-log.md', 'changeLog'],
  ['release-notes.md', 'releaseNotes'],
  ['test-summary.md', 'testSummary'],
] as const;

/**
 * The three documents of a release: printed, or with `out` written there as three files. The
 * documents name real tickets, so, like the audit's files, they are not written inside a git
 * checkout, where one `git add` would publish them.
 */
export async function releasePackCommand(
  deps: Deps,
  version: string,
  options: { out?: string | undefined },
): Promise<Lines & { writeFailed: boolean }> {
  const pack = await packFor(deps, version);
  const said = `Pack ${pack.hash.slice(0, 12)} of release ${brief(pack.version.name, 100)}.`;
  if (options.out === undefined) {
    return {
      out: DOCUMENTS.map(([, field]) => pack.documents[field].trimEnd()).flatMap((text) => [text, '']),
      err: [said],
      writeFailed: false,
    };
  }
  const refused = outDirRefusal(options.out, 'the release documents');
  if (refused !== null) return { out: [], err: [refused], writeFailed: true };
  const dir = settled(options.out);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [name, field] of DOCUMENTS) writeFresh(dir, name, pack.documents[field]);
  } catch {
    return { out: [], err: [`The release documents could not be written to ${dir}.`], writeFailed: true };
  }
  return {
    out: [],
    err: [said, `Wrote ${DOCUMENTS.map(([name]) => name).join(', ')} to ${dir}.`],
    writeFailed: false,
  };
}
