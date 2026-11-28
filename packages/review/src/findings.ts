import { z } from 'zod';
import { classifyFilePath, type ReviewLayer } from './classify.js';
import { type DiffFile, MAX_PATH_CHARS } from './diff.js';
import { isLensName, LENS_NAMES, type LensName, lensByName } from './lenses/index.js';
import { RISK_RANK, RISKS, type Risk } from './risk.js';

/**
 * What a model may say about a change, and the reading of its answer.
 *
 * The model read untrusted text (the diff, the pull request), so its answer is untrusted too. It is
 * found wherever the agent's harness put it, checked field by field, cut to size, and held against the
 * diff: a finding may only point at a file and at lines that the diff really contains. Whatever
 * survives is advice for a person. There is no field with which the model could approve anything.
 *
 * Ported from code-review-lens: packages/core/agent-output.js (finding the JSON, validating, capping),
 * the finding shape and triage rules of references/findings.md, and filterFindings in
 * packages/core/ci.js (ranking). Changes: the shape is Rangefinder's (file and line range in place of
 * a "path:line" string, one body in place of impact/fix paragraphs, links to examples and plan tasks);
 * unknown fields are dropped where the original kept them; a finding outside the diff is dropped here
 * where the original left it to GitHub to reject; ids are given here, never taken from the model.
 */

/** Characters of agent output that are read. Longer output is refused whole. */
export const MAX_ANSWER_CHARS = 1_000_000;
/** Findings looked at in one answer. A flood past this is ignored. */
export const MAX_RAW_FINDINGS = 500;
/** Findings kept, most severe first. */
export const MAX_FINDINGS = 50;
/** From references/findings.md: keep at most five nits. */
export const MAX_NITS = 5;
export const MAX_TITLE_CHARS = 160;
export const MAX_BODY_CHARS = 4_000;
export const MAX_ACTION_CHARS = 2_000;
export const MAX_EXAMPLE_NOTE_CHARS = 300;
export const MAX_CHECK_NOTE_CHARS = 400;
/** An out-of-scope line as a finding quotes it. */
export const MAX_OUT_OF_SCOPE_CHARS = 300;
export const FINDING_CHECKS = ['stands', 'argued-against', 'not-confirmed', 'not-checked'] as const;
/** What a model thinks of whether the fault was there before the change, as a note on a finding. */
export const MAX_BEFORE_NOTE_CHARS = 600;
export type FindingCheck = (typeof FINDING_CHECKS)[number];
const MAX_PROBLEMS = 50;
const MAX_DEPTH = 6;
const MAX_STARTS = 100;
/** JSON.parse attempts allowed while looking for the answer in one output. */
const MAX_PARSES = 2_000;

export const FindingSchema = z.strictObject({
  /** Risk letter and number, given after ranking: H1, M2, L1, D1, N1. */
  id: z.string().regex(/^[HMLDN][1-9][0-9]{0,2}$/),
  risk: z.enum(RISKS),
  /** Which of the four review layers it belongs to (REVIEW_LAYERS). */
  layer: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  lens: z.enum(LENS_NAMES),
  /** A file in the diff, or null for a finding about the change as a whole. */
  file: z.string().min(1).max(MAX_PATH_CHARS).nullable(),
  /** Lines of the new version of the file, both inside one hunk of the diff. Null with no file. */
  lines: z.strictObject({ start: z.number().int().min(1), end: z.number().int().min(1) }).nullable(),
  title: z.string().min(1).max(MAX_TITLE_CHARS),
  /** What breaks, why, and when it applies. */
  body: z.string().min(1).max(MAX_BODY_CHARS),
  /** What the author could do about it. A suggestion to a person; nothing acts on it. */
  action: z.string().max(MAX_ACTION_CHARS),
  /** Acceptance examples of the slice that the finding is about. */
  exampleIds: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
  /** The plan task the finding is about. */
  planTaskId: z.string().min(1).max(40).optional(),
  /**
   * What the disproving pass made of it (disprove.ts): it stands, it could not be confirmed, or it
   * was not checked. Left out when that pass is switched off. A disproved finding is not a finding.
   */
  /**
   * The out-of-scope line of the slice's specification that the finding says the change goes
   * against, quoted as the specification has it. Such a finding is advice at low risk.
   */
  outOfScope: z
    .strictObject({ id: z.string().min(1).max(20), text: z.string().min(1).max(MAX_OUT_OF_SCOPE_CHARS) })
    .optional(),
  /**
   * A model's view that this may have been so before the change, on a finding that names a line
   * the change added or altered. Such a finding stays a finding: only code may say otherwise.
   */
  beforeNote: z.string().max(MAX_BEFORE_NOTE_CHARS).optional(),
  check: z.enum(FINDING_CHECKS).optional(),
  /** The evidence that it stands, or why it could not be told. In the checker's words: untrusted. */
  checkNote: z.string().max(MAX_CHECK_NOTE_CHARS).optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const ExampleNoteSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  /** The model's reading of whether a changed test checks this example. */
  covered: z.boolean(),
  note: z.string().max(MAX_EXAMPLE_NOTE_CHARS),
});
export type ExampleNote = z.infer<typeof ExampleNoteSchema>;

/** Listed apart: more than this are not kept. */
export const MAX_ALREADY_THERE = 20;
export const MAX_ALREADY_BODY_CHARS = 400;

/**
 * A finding about code that was already so before the change. Only what the change introduced is
 * raised, so this is not a finding: it is listed apart, never counted and never decided on.
 */
export interface AlreadyThereFinding {
  title: string;
  risk: Risk;
  lens: LensName;
  file: string | null;
  line: number | null;
  body: string;
  /** Who said it was already so: the finding pass itself, or the second check. */
  saidBy: 'the review' | 'the second check';
}

export function asAlreadyThere(
  finding: Pick<Finding, 'title' | 'risk' | 'lens' | 'file' | 'lines' | 'body'>,
  saidBy: AlreadyThereFinding['saidBy'],
): AlreadyThereFinding {
  return {
    title: finding.title,
    risk: finding.risk,
    lens: finding.lens,
    file: finding.file,
    line: finding.lines?.start ?? null,
    body: oneLine(finding.body, MAX_ALREADY_BODY_CHARS),
    saidBy,
  };
}

/**
 * Whether any line a finding names lies in a changed hunk: a hunk in which the change added or
 * removed anything. The whole hunk counts, its unchanged lines too, so that anything in or beside
 * a deletion or an addition touches the change. Decided from the diff.
 */
export function inChangedHunk(file: DiffFile, lines: { start: number; end: number }): boolean {
  return file.hunks.some(
    (hunk) =>
      hunk.lines.some((line) => line.type !== 'ctx') &&
      hunk.lines.some(
        (line) => line.newNumber !== null && line.newNumber >= lines.start && line.newNumber <= lines.end,
      ),
  );
}

/**
 * May a finding be listed as "already there before this change"? Never a medium or high one,
 * whatever lines it names and whatever a model says: it stays a finding. A low, design or nit
 * finding only when it names lines and none of them lie in a changed hunk.
 */
export function mayBeAlreadyThere(
  finding: { risk: Risk; lines: { start: number; end: number } | null },
  file: DiffFile | undefined,
): boolean {
  if (RISK_RANK[finding.risk] > RISK_RANK.low) return false;
  if (file === undefined || finding.lines === null) return false;
  return !inChangedHunk(file, finding.lines);
}

export interface ParseContext {
  /** The parsed diff the model was shown. */
  files: readonly DiffFile[];
  /** The lenses that were run. A finding from any other lens is dropped. */
  lenses: readonly LensName[];
  /** Example ids of the slice, if one was supplied. */
  exampleIds?: readonly string[];
  /** Task ids of the plan, if one was supplied. */
  planTaskIds?: readonly string[];
  /** The out-of-scope lines of the slice's specification, if there is one. */
  outOfScope?: readonly { id: string; text: string }[];
  /**
   * This run's marker. Only an object carrying it is the agent's answer: the marker is stripped from
   * every piece of outside text before the agent sees it, so nothing planted in a diff, a description
   * or a file can carry it, however the agent quotes or echoes what it was given.
   */
  marker: string;
}

export type ParsedAnswer =
  | {
      ok: true;
      findings: Finding[];
      examples: ExampleNote[];
      /**
       * Findings the model itself said were already so before the change. Listed apart, not counted.
       */
      alreadyThere: AlreadyThereFinding[];
      /** How many there were in all: the list holds at most MAX_ALREADY_THERE of them. */
      alreadyThereTotal: number;
      /** What was dropped or cut, in our own words. Never quotes the model. */
      problems: string[];
    }
  | { ok: false; reason: string };

const FINDING_KEYS = new Set([
  'id',
  'risk',
  'layer',
  'lens',
  'file',
  'line',
  'endLine',
  'title',
  'body',
  'action',
  'exampleIds',
  'planTaskId',
  'alreadyThere',
  'outOfScope',
]);

/**
 * Reads the model's answer out of raw agent output. Never throws. `ok: false` means nothing that
 * could be read as an answer was found; an answer with no findings is a real answer and is `ok`.
 */
export function parseReviewAnswer(text: unknown, context: ParseContext): ParsedAnswer {
  if (typeof text !== 'string' || text.trim() === '')
    return { ok: false, reason: 'The agent answered with nothing.' };
  if (text.length > MAX_ANSWER_CHARS) {
    return { ok: false, reason: `The agent's answer was longer than ${MAX_ANSWER_CHARS} characters.` };
  }
  const answer = findAnswer(text, context.marker);
  if (!answer)
    return { ok: false, reason: 'The agent answered with nothing that could be read as findings.' };

  const problems: string[] = [];
  const note = (problem: string): void => {
    if (problems.length < MAX_PROBLEMS) problems.push(problem);
  };

  const raw = answer.findings;
  if (raw.length > MAX_RAW_FINDINGS) {
    note(`Only the first ${MAX_RAW_FINDINGS} of ${raw.length} findings were read.`);
  }
  const lines = lineIndex(context.files);
  const lenses = new Set<string>(context.lenses);
  const exampleIds = new Set(context.exampleIds ?? []);
  const planTaskIds = new Set(context.planTaskIds ?? []);
  const seen = new Set<string>();
  const kept: Omit<Finding, 'id'>[] = [];
  const already: AlreadyThereFinding[] = [];
  let alreadyTotal = 0;

  for (const [index, item] of raw.slice(0, MAX_RAW_FINDINGS).entries()) {
    const label = `Finding ${index + 1}`;
    if (!isRecord(item)) {
      note(`${label} was not an object and was dropped.`);
      continue;
    }

    const { lens, risk, title, body, action, file, line, endLine, layer } = item;
    if (!isLensName(lens) || !lenses.has(lens)) {
      note(`${label} named a lens that was not run and was dropped.`);
      continue;
    }
    if (!isRisk(risk)) {
      note(`${label} had no valid risk and was dropped.`);
      continue;
    }
    const cleanTitle = typeof title === 'string' ? oneLine(title, MAX_TITLE_CHARS) : '';
    const cleanBody = typeof body === 'string' ? prose(body, MAX_BODY_CHARS) : '';
    if (!cleanTitle || !cleanBody) {
      note(`${label} had no title or no body and was dropped.`);
      continue;
    }
    const cleanAction = typeof action === 'string' ? prose(action, MAX_ACTION_CHARS) : '';

    let path: string | null = null;
    let range: Finding['lines'] = null;
    if (typeof file === 'string' && file.trim() !== '') {
      const known = lines.get(file.trim().replace(/^\.\//, ''));
      if (!known) {
        note(`${label} pointed at a file that is not in the diff and was dropped.`);
        continue;
      }
      path = known.path;
      if (line !== undefined && line !== null) {
        const start = line;
        const end = endLine ?? line;
        if (!isLineNumber(start) || !isLineNumber(end) || end < start || !sameHunk(known.hunks, start, end)) {
          note(`${label} pointed at lines that are not in the diff and was dropped.`);
          continue;
        }
        range = { start, end };
      }
    } else if (file !== undefined && file !== null && file !== '') {
      note(`${label} had a file that was not text and was dropped.`);
      continue;
    }

    const key = `${lens}\u0001${path}\u0001${range?.start}\u0001${cleanTitle}`;
    if (seen.has(key)) {
      note(`${label} repeated an earlier finding and was dropped.`);
      continue;
    }
    seen.add(key);

    if (Object.keys(item).some((k) => !FINDING_KEYS.has(k)))
      note(`${label} had fields that are not allowed; they were ignored.`);
    if (
      (typeof title === 'string' && title.length > MAX_TITLE_CHARS) ||
      (typeof body === 'string' && body.length > MAX_BODY_CHARS) ||
      (typeof action === 'string' && action.length > MAX_ACTION_CHARS)
    ) {
      note(`${label} had text that was too long; it was cut.`);
    }

    const examples = Array.isArray(item.exampleIds)
      ? [
          ...new Set(
            item.exampleIds.filter((id): id is string => typeof id === 'string' && exampleIds.has(id)),
          ),
        ].slice(0, 50)
      : [];
    const planTaskId =
      typeof item.planTaskId === 'string' && planTaskIds.has(item.planTaskId) ? item.planTaskId : undefined;

    const scopeLine =
      typeof item.outOfScope === 'string'
        ? (context.outOfScope ?? []).find((o) => o.id === item.outOfScope)
        : undefined;
    // A model may say a fault was "already there". It never moves a medium or high finding by
    // saying so, and a low one only where code finds none of its lines in a changed hunk. The
    // model's view is otherwise kept on the finding as a note.
    const saidAlready = item.alreadyThere === true;
    const named = path === null ? undefined : context.files.find((f) => f.path === path);
    const heldRisk = allowedRisk(lens, risk, `${cleanTitle}\n${cleanBody}`);
    const movable = saidAlready && mayBeAlreadyThere({ risk: heldRisk, lines: range }, named);
    const built = {
      // Being out of scope adds the quoted line. It never changes the risk.
      risk: heldRisk,
      layer: isLayer(layer) ? layer : defaultLayer(lens, path),
      lens,
      file: path,
      lines: range,
      title: cleanTitle,
      body: cleanBody,
      action: cleanAction,
      ...(examples.length ? { exampleIds: examples } : {}),
      ...(planTaskId ? { planTaskId } : {}),
      ...(scopeLine
        ? { outOfScope: { id: scopeLine.id, text: oneLine(scopeLine.text, MAX_OUT_OF_SCOPE_CHARS) } }
        : {}),
      ...(saidAlready && !movable
        ? { beforeNote: 'The review thinks this may have been so before the change.' }
        : {}),
    };
    if (movable) {
      alreadyTotal += 1;
      if (already.length < MAX_ALREADY_THERE) already.push(asAlreadyThere(built, 'the review'));
      continue;
    }
    kept.push(built);
  }

  let ranked = rankFindings(kept);
  const nits = ranked.filter((f) => f.risk === 'nit').length;
  if (nits > MAX_NITS) {
    let allowed = MAX_NITS;
    ranked = ranked.filter((f) => f.risk !== 'nit' || allowed-- > 0);
    note(`${nits - MAX_NITS} nit(s) over the limit of ${MAX_NITS} were dropped.`);
  }
  if (ranked.length > MAX_FINDINGS) {
    note(`Only the ${MAX_FINDINGS} most severe of ${ranked.length} findings were kept.`);
    ranked = ranked.slice(0, MAX_FINDINGS);
  }

  return {
    ok: true,
    findings: withIds(ranked),
    examples: exampleNotes(answer.examples, exampleIds),
    alreadyThere: already,
    alreadyThereTotal: alreadyTotal,
    problems,
  };
}

/**
 * Most severe first. Within one risk, design candidates follow defects, and otherwise the order the
 * findings arrived in is kept: the model is asked to put the most consequential first.
 */
export function rankFindings<T extends { risk: Risk }>(findings: readonly T[]): T[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        RISK_RANK[b.finding.risk] - RISK_RANK[a.finding.risk] ||
        Number(a.finding.risk === 'design') - Number(b.finding.risk === 'design') ||
        a.index - b.index,
    )
    .map(({ finding }) => finding);
}

const ID_LETTER: Record<Risk, string> = { high: 'H', medium: 'M', low: 'L', design: 'D', nit: 'N' };

/** Gives ids afresh, in the order given: H1, H2, M1. Used again when a finding leaves the list. */
export function withIds(findings: readonly Omit<Finding, 'id'>[]): Finding[] {
  const counts: Partial<Record<Risk, number>> = {};
  return findings.map((finding) => {
    const n = (counts[finding.risk] ?? 0) + 1;
    counts[finding.risk] = n;
    const id = `${ID_LETTER[finding.risk]}${n}`;
    // The id first, as it always was, and winning over one the finding already had.
    return Object.assign({ id }, finding, { id });
  });
}

/**
 * Holds a risk to what its lens may report (references/findings.md, "Highest severity per lens"). How
 * sure the model sounds never raises it. Everything from the architecture lens is a design candidate,
 * and nothing else is.
 */
function allowedRisk(lens: LensName, risk: Risk, text: string): Risk {
  if (lens === 'architecture') return 'design';
  const asked: Risk = risk === 'design' ? 'low' : risk;
  // The tests lens may report high for one thing: a committed `.only`, which stops the rest of the suite.
  if (lens === 'tests' && asked === 'high' && /\.only\b/.test(text)) return 'high';
  const max = lensByName(lens)?.maxRisk ?? 'low';
  return RISK_RANK[asked] > RISK_RANK[max] ? max : asked;
}

function defaultLayer(lens: LensName, file: string | null): ReviewLayer {
  if (lens === 'architecture' || lens === 'intent') return 1;
  const group = file ? classifyFilePath(file).group : null;
  if (lens === 'tests' || group === 'tests') return 4;
  if (lens === 'contract' || group === 'contracts') return 3;
  return 2;
}

function exampleNotes(raw: unknown, known: ReadonlySet<string>): ExampleNote[] {
  if (!Array.isArray(raw)) return [];
  const notes = new Map<string, ExampleNote>();
  for (const item of raw.slice(0, MAX_RAW_FINDINGS)) {
    if (!isRecord(item)) continue;
    const { exampleId, covered, note } = item;
    if (typeof exampleId !== 'string' || !known.has(exampleId) || notes.has(exampleId)) continue;
    if (typeof covered !== 'boolean') continue;
    notes.set(exampleId, {
      exampleId,
      covered,
      note: typeof note === 'string' ? oneLine(note, MAX_EXAMPLE_NOTE_CHARS) : '',
    });
  }
  return [...notes.values()];
}

interface KnownFile {
  path: string;
  /** For each hunk, the line numbers of the new version that it shows. */
  hunks: Set<number>[];
}

function lineIndex(files: readonly DiffFile[]): Map<string, KnownFile> {
  const index = new Map<string, KnownFile>();
  for (const file of files) {
    index.set(file.path, {
      path: file.path,
      hunks: file.hunks.map(
        (hunk) => new Set(hunk.lines.flatMap((line) => (line.newNumber === null ? [] : [line.newNumber]))),
      ),
    });
  }
  return index;
}

/** A comment can only sit on lines the diff shows, and a range cannot span two hunks. */
function sameHunk(hunks: readonly Set<number>[], start: number, end: number): boolean {
  return hunks.some((lines) => lines.has(start) && lines.has(end));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isRisk = (value: unknown): value is Risk =>
  typeof value === 'string' && (RISKS as readonly string[]).includes(value);
const isLayer = (value: unknown): value is ReviewLayer =>
  value === 1 || value === 2 || value === 3 || value === 4;
const isLineNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1_000_000_000;

/**
 * Removes characters that have no business in text shown to people: control characters, and the
 * direction overrides that can make text read differently from what it says.
 */
function printable(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const control = (code < 32 && code !== 9 && code !== 10) || code === 127;
    const override = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    if (!control && !override) out += ch;
  }
  return out;
}

export function oneLine(text: string, max: number): string {
  return printable(text.slice(0, max * 4))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function prose(text: string, max: number): string {
  return printable(text.slice(0, max * 2).replace(/\r\n?/g, '\n'))
    .trim()
    .slice(0, max)
    .trimEnd();
}

interface Answer {
  findings: unknown[];
  examples?: unknown;
}

const isAnswerFor =
  (marker: string) =>
  (value: unknown): value is Answer =>
    isRecord(value) && Array.isArray(value.findings) && marker.length > 0 && value.marker === marker;

/** Keys under which agent harnesses are known to put the final answer. Tried before any other key. */
const WRAPPER_KEYS = [
  'structured_output',
  'structuredOutput',
  'result',
  'output',
  'response',
  'text',
  'content',
  'message',
  'final',
  'data',
  'candidates',
  'parts',
];

/**
 * Finds the answer in an agent's output without knowing the harness: bare JSON, JSON in a code fence,
 * JSON in the middle of prose, a JSON envelope with the answer in one of its strings, or a stream of
 * JSON events, one per line. Every loop is bounded and the number of parse attempts is capped.
 */
function findAnswer(text: string, marker: string): Answer | null {
  return findMarked(text, isAnswerFor(marker));
}

/** The same search for any shape of answer: `isAnswer` says what one looks like, marker included. */
export function findMarked<Answer>(
  text: string,
  isAnswer: (value: unknown) => value is Answer,
): Answer | null {
  const budget = { parses: MAX_PARSES };
  const parse = (candidate: string): unknown => {
    if (budget.parses <= 0) return undefined;
    budget.parses -= 1;
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };

  const dig = (value: unknown, depth: number): Answer | null => {
    if (depth > MAX_DEPTH || value === null || value === undefined) return null;
    if (typeof value === 'string') return value.includes('{') ? fromText(value, depth + 1) : null;
    if (isAnswer(value)) return value;
    if (Array.isArray(value)) {
      // Content blocks and event lists: the last one that holds an answer is the final answer.
      for (let i = value.length - 1; i >= 0 && i >= value.length - 200; i -= 1) {
        const found = dig(value[i], depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (isRecord(value)) {
      const keys = Object.keys(value).slice(0, 100);
      const ordered = [
        ...WRAPPER_KEYS.filter((k) => k in value),
        ...keys.filter((k) => !WRAPPER_KEYS.includes(k)),
      ];
      for (const key of ordered) {
        const found = dig(value[key], depth + 1);
        if (found) return found;
      }
    }
    return null;
  };

  const fromText = (source: string, depth: number): Answer | null => {
    if (depth > MAX_DEPTH) return null;
    const trimmed = source.trim();
    const whole = parse(trimmed);
    if (whole !== undefined) {
      const found = dig(whole, depth);
      if (found) return found;
    }
    // Code fences, last first: an agent that thinks aloud puts its final answer at the end.
    const fences = [...trimmed.matchAll(/```(?:json)?[ \t]*\n([^`]*)```/gi)].slice(-20).reverse();
    for (const match of fences) {
      const value = parse((match[1] ?? '').trim());
      const found = value === undefined ? null : dig(value, depth);
      if (found) return found;
    }
    let starts = 0;
    for (let i = trimmed.indexOf('{'); i !== -1 && starts < MAX_STARTS; i = trimmed.indexOf('{', i + 1)) {
      starts += 1;
      const end = matchingBrace(trimmed, i);
      if (end === -1) continue;
      const value = parse(trimmed.slice(i, end + 1));
      if (value === undefined) continue;
      const found = dig(value, depth);
      if (found) return found;
      i = end;
    }
    return null;
  };

  const found = fromText(text, 0);
  if (found) return found;
  // One JSON event per line: the last line that holds an answer wins.
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length > 1) {
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 2_000; i -= 1) {
      const value = parse(lines[i] ?? '');
      const answer = value === undefined ? null : dig(value, 1);
      if (answer) return answer;
    }
  }
  return null;
}

/** The index of the brace closing the one at `start`, respecting strings, or -1. */
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}
