import { constants, mkdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { ConfigError, type Deps, releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  type FlagAt,
  flagState,
  isLinkUrl,
  RELEASE_GROUP_WORDS,
  RELEASE_GROUPS,
  type ReleasePackResponse,
  RUNG_WORDS,
  type SliceProofResponse,
  type User,
} from '@rangefinder-dev/core';
import {
  addEvidence,
  evidenceFromRun,
  type JUnitCase,
  JUnitError,
  MAX_JUNIT_BYTES,
  MAX_JUNIT_CASES,
  parseJUnit,
} from '@rangefinder-dev/release';
import {
  buildReleasePack,
  listReleaseVersions,
  ReleaseRequestError,
  readSliceProof,
  recordGate,
} from '@rangefinder-dev/server';
import { outDirRefusal, settled, writeFresh } from './audit-command.js';
import { AUTOMATION, InputError, type Lines } from './plan-commands.js';

/** A run reports at most this many files at once. A build with more wants them joined first. */
const MAX_JUNIT_FILES = 50;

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

export interface EvidenceReportOptions {
  slice: string;
  junit: string[];
  environment: string;
  flag?: 'on' | 'off' | undefined;
  commit?: string | undefined;
  runUrl?: string | undefined;
}

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * What a build calls after its tests: reads the JUnit files, finds the tests that name an example
 * of the slice, and keeps what they show as the slice's evidence, in the tracker, as the service
 * account. It is the only way a run's evidence is ever written. It writes that one note and its
 * line in the gate log, and nothing else: it moves nothing and decides nothing, and a failing test
 * does not fail this command, because the evidence of a failure is evidence too.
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
  if (options.junit.length === 0) throw new InputError('Give at least one JUnit file with --junit.');
  if (options.junit.length > MAX_JUNIT_FILES) {
    throw new InputError(`At most ${MAX_JUNIT_FILES} JUnit files are read in one report.`);
  }
  // Every file is read and understood before the tracker is asked for anything.
  const cases: JUnitCase[] = [];
  for (const path of options.junit) {
    const bytes = await readReport(path);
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
  const flag: FlagAt = options.flag ?? 'n/a';
  const read = evidenceFromRun(slice, cases, {
    environment: options.environment,
    flag,
    at: deps.clock.now().toISOString(),
    commit,
    runUrl: options.runUrl,
  });
  let kept: Awaited<ReturnType<typeof addEvidence>>;
  try {
    kept = await addEvidence({ tracker: deps.tracker, writer }, slice.key, read, AUTOMATION);
  } catch (error) {
    if (error instanceof Error && /TooLong|Full/.test(error.name)) {
      throw new InputError(`There is no room left on ${slice.key} for this evidence. Nothing was recorded.`);
    }
    throw error;
  }
  if (!kept) throw new InputError(`Slice ${brief(options.slice, 60)} could not be written to.`);

  const flagWords = flag === 'n/a' ? 'flag state not said' : `with the flag ${flag}`;
  const out = [
    `${slice.key}: evidence recorded for ${options.environment}, ${flagWords}, from ${count(options.junit.length, 'file')} (${count(cases.length, 'test')}).`,
  ];
  const width = Math.max(0, ...slice.examples.map((example) => example.id.length));
  for (const example of slice.examples) {
    const entry = read.entries.find((one) => one.exampleId === example.id);
    out.push(
      entry
        ? `  ${example.id.padEnd(width)}  ${entry.result.padEnd(7)}  (${count(entry.tests ?? 0, 'test')})`
        : `  ${example.id.padEnd(width)}  no test names it`,
    );
  }
  out.push(
    `${count(read.run.untagged, 'test')} name${read.run.untagged === 1 ? 's' : ''} no example of the slice (${read.run.failedUntagged.toLocaleString('en')} of them failed). They are counted; nothing more is read into them.`,
  );
  const system = read.system[0];
  if (flag === 'off') {
    out.push(
      system
        ? `With the flag off, the tests naming no example of the slice ${system.result}: recorded as a ${system.result === 'passed' ? 'pass' : 'failure'} of the system with the flag off.`
        : "With the flag off, no test outside the slice's examples ran, so no pass of the system with the flag off was recorded.",
    );
  }
  const err: string[] = [];
  if (read.run.unknown.length > 0) {
    err.push(
      `Warning: a test names an example the slice does not have: ${read.run.unknown.join(', ')}. Nothing was recorded for it.`,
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
  await recordGate(
    deps,
    slice.key,
    `Evidence from a run in ${options.environment}${flag === 'n/a' ? '' : ` with the flag ${flag}`}${commit ? `, commit ${commit.slice(0, 7)}` : ''}: ${parts.join(', ')}`,
    AUTOMATION,
  );
  return { out, err };
}

const refusal = (error: unknown, what: string): never => {
  if (error instanceof ReleaseRequestError) {
    if (error.code === 'slice_not_found') throw new InputError(`Slice ${what} was not found.`);
    if (error.code === 'release_not_found') throw new InputError(`Release ${what} was not found.`);
  }
  throw error;
};

/** Every line is fixed words and text made printable, so a ticket cannot forge a line. */
export function formatProof(sliceKey: string, proof: SliceProofResponse): string[] {
  const lines = [`Proof for ${brief(sliceKey, 60)}`, ''];
  if (proof.grid.length === 0) lines.push('The slice has no acceptance examples.');
  else {
    const width = Math.max(7, ...proof.grid.map((row) => row.exampleId.length));
    const cell = Math.max(8, ...proof.environments.map((name) => name.length));
    lines.push(
      `${'Example'.padEnd(width)}  ${proof.environments.map((name) => name.padEnd(cell)).join('  ')}`,
    );
    for (const row of proof.grid) {
      lines.push(
        `${brief(row.exampleId, 100).padEnd(width)}  ${row.cells.map((one) => one.state.padEnd(cell)).join('  ')}`.trimEnd(),
      );
    }
  }
  lines.push('');
  lines.push(
    proof.proved.state === 'proved'
      ? `Proved in ${proof.proved.environment}.`
      : proof.proved.state === 'n/a'
        ? `Whether it is proved in ${proof.proved.environment}: n/a.`
        : `Not proved in ${proof.proved.environment}.`,
  );
  for (const reason of proof.proved.reasons) lines.push(`  ${brief(reason, 600)}`);
  for (const system of proof.system) {
    lines.push(
      `The system with the flag ${system.flag} in ${system.environment}: ${system.result}, ${system.kind === 'person' ? `recorded by ${brief(system.by ?? '', 80)}` : 'by a run'} on ${system.at.slice(0, 10)}.`,
    );
  }
  const state = flagState(proof.flag.steps);
  lines.push(
    `Flag (${proof.flag.level}, ${brief(proof.flag.source, 60)}): ${state ? `${RUNG_WORDS[state.rung]}${state.audience ? ` (${brief(state.audience, 100)})` : ''}, since ${state.at.slice(0, 10)}, by ${brief(state.by, 80)}` : 'nothing is recorded'}.`,
  );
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
    `A slice counts as proved in ${pack.proveIn}; the flag is ${pack.flagLevel}.`,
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
  const decision = pack.decision;
  lines.push(
    decision
      ? `Decision: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${brief(decision.by, 80)} on ${decision.at.slice(0, 10)}${decision.current ? '' : ', made on an older pack'}. ${brief(decision.reason, 600)}`
      : 'No decision is recorded.',
  );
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
