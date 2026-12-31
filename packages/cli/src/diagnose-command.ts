import { open } from 'node:fs/promises';
import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  CHANGE_WINDOW_WORDS,
  type DiagnosisResponse,
  withoutHiddenCharacters,
} from '@rangefinder-dev/core';
import { DiagnosisRequestError, diagnose } from '@rangefinder-dev/server';
import { InputError, type Lines } from './plan-commands.js';

export interface DiagnoseOptions {
  /** An incident's key. */
  incident?: string | undefined;
  /** A repo whose main-line build is red. */
  build?: string | undefined;
  /** A file of the errors, as a person would paste them. */
  file?: string | undefined;
  /** Ask no model, even where one is configured. */
  noModel: boolean;
}

const MAX_FILE_BYTES = 200_000;

async function readErrors(path: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, 'r');
  } catch {
    throw new InputError(`The file ${brief(path, 200)} could not be read.`);
  }
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_FILE_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

const many = (count: number, one: string, other: string): string => (count === 1 ? one : other);

/** The pack, and a model's hypotheses after it, as plain text. */
export function diagnosisText(got: DiagnosisResponse): string[] {
  const { pack, answer } = got;
  const lines = [
    `First ten minutes of ${brief(pack.subject.key, 200)}: ${brief(pack.subject.title, 300)}`,
    `As of ${pack.asOf.slice(0, 16).replace('T', ' ')} UTC. Changes were looked for over ${CHANGE_WINDOW_WORDS[pack.window]}.`,
    '',
    `Started: ${pack.startedAt.words}`,
    '',
    'Evidence:',
    ...pack.evidence.map((one) => {
      const text = one.kind === 'errors' ? '(the pasted errors, below)' : brief(one.text, 400);
      const from = one.source
        ? ` (source: ${one.source}${one.readAt ? `, read ${one.readAt.slice(0, 16).replace('T', ' ')} UTC` : ''})`
        : '';
      return `  ${one.id} [${one.kind}]${one.at ? ` ${one.at.slice(0, 16).replace('T', ' ')} UTC` : ''} ${text}${from}${one.url ? ` ${one.url}` : ''}`;
    }),
    ...(pack.changesShown === 0 ? ['  No change was found in that time.'] : []),
    ...(pack.pasted
      ? [
          '',
          `What was pasted of the errors (${pack.pasted.chars} characters${pack.pasted.cut ? ', cut' : ''}):`,
          ...pack.pasted.text.split('\n').map((row) => `  | ${row}`),
        ]
      : ['', 'No errors were pasted. Give them with --file <path>.']),
    ...(pack.notes.length > 0 ? ['', 'Notes:', ...pack.notes.map((note) => `  ${note}`)] : []),
    '',
    'What is not read:',
    ...pack.cannotSee.map((note) => `  ${note}`),
  ];
  if (answer === null) return lines;
  lines.push('', `From a model (${answer.agent}). Advice only.`, `  ${answer.advice}`);
  if (answer.cutOff) lines.push('  The answer stopped before it was whole, so none of it is shown.');
  else if (answer.notRead) lines.push('  The answer was not in the shape asked for, so none of it is shown.');
  answer.hypotheses.forEach((one, index) => {
    lines.push(
      `${index + 1}. ${brief(one.title, 300)}${one.confidence ? ` (the model says its confidence is ${one.confidence})` : ''}`,
      `   Evidence: ${one.evidence.join(', ')}`,
      `   Would confirm it: ${brief(one.confirms, 300)}`,
      `   Would disprove it: ${brief(one.disproves, 300)}`,
      `   First check: ${brief(one.firstCheck, 300)}${one.changesProduction === true ? ' (this would change production: look twice)' : ''}`,
    );
  });
  if (answer.setAside.length > 0) {
    lines.push('Other causes it considered, and why it set them aside:');
    for (const line of answer.setAside) lines.push(`  ${brief(line, 400)}`);
  }
  if (answer.needToSee.length > 0) {
    lines.push('What else it says it would need to see:');
    for (const line of answer.needToSee) lines.push(`  ${brief(line, 400)}`);
  }
  if (answer.droppedUnknownEvidence > 0) {
    lines.push(
      `${answer.droppedUnknownEvidence} ${many(answer.droppedUnknownEvidence, 'hypothesis was', 'hypotheses were')} dropped because ${many(answer.droppedUnknownEvidence, 'it cites', 'they cite')} evidence that is not in the pack.`,
    );
  }
  if (answer.droppedMalformed > 0) {
    lines.push(`${answer.droppedMalformed} not in the shape asked for, dropped.`);
  }
  if (answer.notShown > 0) lines.push(`${answer.notShown} more hypotheses were given than the 5 shown.`);
  if (answer.ignored > 0)
    lines.push(
      `${answer.ignored} other fields in the answer were ignored: an answer cannot change the pack.`,
    );
  return lines;
}

/**
 * The first ten minutes of an incident or a red main-line build: the pack, with no model, and
 * where an agent is configured, its hypotheses after it. Reads only; nothing is kept.
 */
export async function diagnoseCommand(deps: Deps, options: DiagnoseOptions): Promise<Lines> {
  if (deps.config.modules.operate !== true) {
    throw new InputError('There is nothing to diagnose here: the Operate module is off (modules.operate).');
  }
  const pasted = options.file === undefined ? undefined : await readErrors(options.file);
  try {
    const got = await diagnose(deps, {
      ...(options.incident === undefined ? {} : { incident: options.incident }),
      ...(options.build === undefined ? {} : { build: options.build }),
      ...(pasted === undefined ? {} : { pasted }),
      ask: !options.noModel,
    });
    return {
      out: [
        ...diagnosisText(got),
        ...(got.prompt && !options.noModel
          ? ['', 'The prompt, to give to your own agent (this agent is not asked):', got.prompt]
          : []),
      ].map(withoutHiddenCharacters),
      err: [
        ...(got.ask.reason ? [got.ask.reason] : []),
        'Reads only. Nothing was kept: save your own words on the incident from its page.',
      ].map(withoutHiddenCharacters),
    };
  } catch (error) {
    if (!(error instanceof DiagnosisRequestError)) throw error;
    if (error.code === 'incident_not_found') {
      throw new InputError(
        `${brief(options.incident ?? '', 60)} was not found: it is not an incident this tracker recognises.`,
      );
    }
    throw new InputError(error.reason ?? error.code);
  }
}
