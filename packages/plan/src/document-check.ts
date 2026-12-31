import { extractJson } from './check.js';
import { fence, fenceRule } from './fence.js';

/**
 * Checking a document against the code. One model call reads the document and the code and says
 * where the document no longer says what the code does, as exact edits: a piece of the document's
 * own text, and what it could say instead. Rangefinder checks each edit against the document and
 * draws the changes itself, so what is shown is what would change, never the model's account of it.
 *
 * It only ever proposes. Nothing here, or anywhere it is used, changes a document: a person reads
 * the changes and makes them, or does not.
 */

export const MAX_DOCUMENT_EDITS = 10;
export const MAX_EDIT_TEXT_CHARS = 2000;
export const MAX_EDIT_WHY_CHARS = 300;
/** Important things the code does that the document does not say: told to a person, never made into an edit. */
export const MAX_OMISSIONS = 5;
export const MAX_OMISSION_CHARS = 300;
const MAX_DOCUMENT_CHARS = 200_000;
/** The note a proposal is left in is no longer than the tracker's notes may be. */
const MAX_PROPOSAL_NOTE_CHARS = 28_000;

export interface DocumentEdit {
  /** A piece of the document, exactly as it is, that appears in it once. */
  find: string;
  /** What it could say instead. Empty means the piece could be taken out. */
  replace: string;
  /** What in the code the edit rests on. */
  why: string;
}

export type DocumentCheckReading =
  | { status: 'matches'; edits: []; omissions: string[] }
  | { status: 'proposals'; edits: DocumentEdit[]; left: number; omissions: string[] }
  /**
   * The document records a decision or a plan made at a point in time. It is not corrected: the
   * note says that it is a record, and whether a later decision has replaced it.
   */
  | { status: 'record'; note: string; omissions: [] }
  | { status: 'unusable'; reason: string };

export function buildDocumentCheckPrompt(input: {
  name: string;
  text: string;
  repos: readonly string[];
  marker: string;
}): string {
  const { name, text, repos, marker } = input;
  return [
    'You are checking whether a document still describes the code it is about. Do not change any file. Read the code in the directories you were given, then compare the document with it.',
    `The document is called "${name.replace(/[^\w ./-]+/g, ' ').slice(0, 80)}". The code is in these repos: ${repos.map((repo) => repo.replace(/[^\w./-]+/g, ' ')).join(', ')}.`,
    'List each statement in the document that is no longer true, with the evidence: a piece of the document copied exactly, what it could say instead, and the file or code it rests on. Change only what is wrong. Do not improve the wording or comment on what is right.',
    `Then list anything important in the code that the document does not mention, as "omissions": at most ${MAX_OMISSIONS}, each one sentence. An omission is told to a person. It is never an edit, and nothing is added to the document for it.`,
    'If the document records a decision or a plan made at a point in time, do not correct it. Answer with the status "record", and say in "note" that it is a record, and whether a later decision has replaced it. A record is not corrected, even where the code has moved on.',
    'If it still describes the code and omits nothing important, say so with no edits.',
    fenceRule(marker),
    'Reply with one JSON object and nothing else. It has three properties:',
    `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
    '  "status": "matches", "proposals" or "record"',
    `  "omissions": a list of at most ${MAX_OMISSIONS} sentences, empty when there is nothing important left out`,
    '  "note": one sentence, only with the status "record"',
    `  "edits": a list of at most ${MAX_DOCUMENT_EDITS}, empty when the status is "matches" or "record". Each edit has "find" (a piece of the document copied exactly, which appears in it once, at most ${MAX_EDIT_TEXT_CHARS} characters), "replace" (what it could say instead, at most ${MAX_EDIT_TEXT_CHARS} characters; empty to take the piece out) and "why" (one sentence naming the file or code it rests on).`,
    '## The document',
    fence('document', text.slice(0, MAX_DOCUMENT_CHARS), marker),
  ].join('\n\n');
}

const oneLine = (text: string, max: number): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, max);

/**
 * What the model said, kept only as far as it holds against the document: an edit whose `find` is
 * not in the document exactly once, or overlaps another, or changes nothing, is dropped. What
 * remains is in the order the document has it.
 */
export function readDocumentCheck(answer: string, marker: string, document: string): DocumentCheckReading {
  const isAnswer = (
    value: unknown,
  ): value is { status?: unknown; edits?: unknown; omissions?: unknown; note?: unknown } =>
    typeof value === 'object' && value !== null && (value as { marker?: unknown }).marker === marker;
  const found = extractJson(answer, isAnswer);
  if (!found) return { status: 'unusable', reason: 'The agent answered with nothing that could be read.' };
  if (found.status === 'record') {
    return {
      status: 'record',
      note:
        typeof found.note === 'string' && found.note.trim() !== ''
          ? oneLine(found.note, MAX_OMISSION_CHARS)
          : 'This document records a decision or a plan made at a point in time, so it was not corrected.',
      omissions: [],
    };
  }
  const omissions = Array.isArray(found.omissions)
    ? found.omissions
        .filter((o): o is string => typeof o === 'string' && o.trim() !== '')
        .slice(0, MAX_OMISSIONS)
        .map((o) => oneLine(o, MAX_OMISSION_CHARS))
    : [];
  if (found.status === 'matches') return { status: 'matches', edits: [], omissions };
  if (found.status !== 'proposals' || !Array.isArray(found.edits)) {
    return { status: 'unusable', reason: 'The agent answered with nothing that could be read.' };
  }
  const placed: Array<DocumentEdit & { at: number }> = [];
  let left = 0;
  for (const raw of found.edits.slice(0, MAX_DOCUMENT_EDITS * 3)) {
    const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const { find, replace, why } = item;
    if (typeof find !== 'string' || typeof replace !== 'string') {
      left += 1;
      continue;
    }
    const at = document.indexOf(find);
    const ok =
      find.trim() !== '' &&
      find.length <= MAX_EDIT_TEXT_CHARS &&
      replace.length <= MAX_EDIT_TEXT_CHARS &&
      find !== replace &&
      at !== -1 &&
      document.indexOf(find, at + 1) === -1 &&
      !placed.some((one) => at < one.at + one.find.length && one.at < at + find.length);
    if (!ok) {
      left += 1;
      continue;
    }
    placed.push({
      find,
      replace,
      why: typeof why === 'string' ? oneLine(why, MAX_EDIT_WHY_CHARS) : '',
      at,
    });
    if (placed.length === MAX_DOCUMENT_EDITS) break;
  }
  if (placed.length === 0 && omissions.length > 0 && left === 0) {
    return { status: 'matches', edits: [], omissions };
  }
  if (placed.length === 0) {
    return {
      status: 'unusable',
      reason:
        left === 0
          ? 'The agent proposed no edit.'
          : 'None of the edits the agent proposed could be held against the document, so none is shown.',
    };
  }
  placed.sort((a, b) => a.at - b.at);
  return {
    status: 'proposals',
    edits: placed.map(({ find, replace, why }) => ({ find, replace, why })),
    left,
    omissions,
  };
}

/**
 * The changes as lines, drawn from the document and the edits and not from anything the model
 * wrote: each edit shows the lines of the document it touches, as they are (marked "-") and as
 * they would be (marked "+"), under the line number they start at.
 */
export function drawDiff(document: string, edits: readonly DocumentEdit[]): string {
  const lineStarts: number[] = [0];
  for (let i = 0; i < document.length; i += 1) if (document[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let line = 0;
    while (line + 1 < lineStarts.length && (lineStarts[line + 1] ?? Number.POSITIVE_INFINITY) <= offset)
      line += 1;
    return line;
  };
  const out: string[] = [];
  for (const edit of edits) {
    const at = document.indexOf(edit.find);
    if (at === -1) continue;
    const first = lineOf(at);
    const last = lineOf(at + Math.max(0, edit.find.length - 1));
    const from = lineStarts[first] ?? 0;
    const to = lineStarts[last + 1] === undefined ? document.length : (lineStarts[last + 1] ?? 0) - 1;
    const before = document.slice(from, to);
    const after = document.slice(from, at) + edit.replace + document.slice(at + edit.find.length, to);
    out.push(`@@ line ${first + 1} @@`);
    for (const line of before.split('\n')) out.push(`- ${line}`);
    if (after !== '') for (const line of after.split('\n')) out.push(`+ ${line}`);
  }
  return out.join('\n');
}

/** The note a proposal is left in: what it is, what it rests on and the changes. Plain text. */
export function proposalNote(input: {
  name: string;
  link: string;
  edits: readonly DocumentEdit[];
  diff: string;
  at: string;
  omissions?: readonly string[];
}): string {
  const head = [
    `A model compared "${input.name}" with the code and suggests a correction. This is a suggestion: nothing has been changed, and the document is not edited by Rangefinder. A person reads it and makes the change, or does not.`,
    `Document: ${input.link}`,
    `Checked: ${input.at}`,
  ].join('\n');
  const why = input.edits.map((edit, n) => `${n + 1}. ${edit.why === '' ? '(no reason given)' : edit.why}`);
  const left = input.omissions ?? [];
  const text = [
    head,
    'Why:',
    ...why,
    'Changes (- as it is, + as it could be):',
    input.diff,
    ...(left.length > 0
      ? ['Left out of the document (told to you, not proposed as a change):', ...left.map((o) => `- ${o}`)]
      : []),
  ].join('\n');
  return text.length <= MAX_PROPOSAL_NOTE_CHARS
    ? text
    : `${text.slice(0, MAX_PROPOSAL_NOTE_CHARS)}\n(cut: the rest is in the job's result)`;
}
