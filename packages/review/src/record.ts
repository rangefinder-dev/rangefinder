import { createHash } from 'node:crypto';
import { hasVisibleCharacter } from '@rangefinder-dev/core';
import { z } from 'zod';
import { MAX_PATH_CHARS } from './diff.js';
import {
  type Finding,
  FindingSchema,
  MAX_ALREADY_BODY_CHARS,
  MAX_ALREADY_THERE,
  MAX_CHECK_NOTE_CHARS,
  MAX_FINDINGS,
  MAX_TITLE_CHARS,
} from './findings.js';
import { LENS_NAMES } from './lenses/index.js';
import { PreScanSchema, preScanOf } from './prescan.js';
import { MARKER_PREFIX, neutralise, parseReviewMarker, rulesJudgedSaid } from './render.js';
import type { ReviewResult } from './review.js';
import { RISKS } from './risk.js';
import { MAX_RULES_EDITED } from './rules-edited.js';
import { MAX_TEST_CHANGE_CHARS, TEST_CHANGE_KINDS } from './tests-changed.js';

/** Test changes kept in the record. More are in the summary's count. */
export const MAX_RECORDED_TEST_CHANGES = 20;

/**
 * Keeps a review's findings, and what people decided about each, on the pull request itself.
 *
 * Rangefinder holds no data of its own. The one summary comment it owns on a pull request carries
 * everything: the summary as rendered, a "Decisions" section for people to read, and last of all one
 * hidden line holding the record as JSON. Everyone sees the same state, and a restart loses nothing.
 *
 * The record can be trusted only as far as the comment can: before reading one, the caller must have
 * checked that the comment was written by the account Rangefinder posts as. Even then it is validated
 * in full, and every size is bounded.
 *
 * Text from a diff or a model is in the same comment, so it must never be able to pass for a record.
 * Three things together see to that. The record is read only from the last line that starts with the
 * record prefix, after the last delimiter line, and the delimiter must be a whole line. Everything
 * this file writes after the delimiter starts each line with its own words, and puts people's words
 * through `neutralise` on one line. And the JSON never holds "<", ">" or "--", so nothing in it can
 * close the hidden comment or open another.
 *
 * Nothing here does I/O, and nothing here decides anything: a decision is what a named person said.
 */

export const DECISIONS_DELIMITER = '<!-- rangefinder:decisions -->';
export const RECORD_PREFIX = '<!-- rangefinder:record v1 ';
const RECORD_SUFFIX = ' -->';

export const MAX_DECISION_NOTE_CHARS = 1_000;
export const MAX_DECIDER_NAME_CHARS = 80;
export const MAX_EARLIER_DECISIONS = 20;
/**
 * No comment longer than this is read, and none is written. Far above what a code host accepts
 * (GitHub stops at 65,536 characters), so it only ever refuses something that is not a comment.
 */
export const MAX_RECORDED_COMMENT_CHARS = 1_000_000;

const FINGERPRINT = /^[0-9a-f]{16}$/;
const fingerprint = z.string().regex(FINGERPRINT);
const hasWords = (text: string): boolean => text.trim() !== '';

export const ReviewDecisionSchema = z
  .strictObject({
    decision: z.enum(['must-fix', 'comment', 'dismissed']),
    /** The person's own words. Required when dismissing. */
    note: z.string().max(MAX_DECISION_NOTE_CHARS),
    /** The name of the person who decided. */
    by: z.string().min(1).max(MAX_DECIDER_NAME_CHARS).refine(hasWords),
    at: z.iso.datetime(),
  })
  // A finding is never dismissed without a reason, whoever wrote the record.
  .refine((d) => d.decision !== 'dismissed' || hasWords(d.note), { path: ['note'] });
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

/** Disproved findings kept in the record. More than this are counted in the summary, not listed here. */
export const MAX_RECORDED_DISPROVED = 20;
export const DisprovedFindingSchema = z.strictObject({
  title: z.string().min(1).max(MAX_TITLE_CHARS),
  risk: z.enum(RISKS),
  lens: z.enum(LENS_NAMES),
  file: z.string().min(1).max(MAX_PATH_CHARS).nullable(),
  line: z.number().int().min(1).nullable(),
  reason: z.string().max(MAX_CHECK_NOTE_CHARS),
});

export const AlreadyThereSchema = z.strictObject({
  title: z.string().min(1).max(MAX_TITLE_CHARS),
  risk: z.enum(RISKS),
  lens: z.enum(LENS_NAMES),
  file: z.string().min(1).max(MAX_PATH_CHARS).nullable(),
  line: z.number().int().min(1).nullable(),
  body: z.string().max(MAX_ALREADY_BODY_CHARS),
  saidBy: z.enum(['the review', 'the second check']),
});

export const RecordedFindingSchema = FindingSchema.extend({ fingerprint });
export type RecordedFinding = z.infer<typeof RecordedFindingSchema>;

export const ReviewRecordSchema = z
  .strictObject({
    version: z.literal(1),
    number: z.number().int().positive().nullable(),
    headSha: z
      .string()
      .regex(/^[0-9a-f]{7,64}$/)
      .nullable(),
    sliceKey: z.string().min(1).max(100).nullable(),
    modelPass: z.enum(['ran', 'skipped', 'failed']),
    findings: z.array(RecordedFindingSchema).max(MAX_FINDINGS),
    /** By fingerprint. Only findings of this record can have one, so it is bounded by them. */
    decisions: z.record(fingerprint, ReviewDecisionSchema),
    /** Decisions whose finding is no longer reported, newest first. */
    earlier: z
      .array(
        z.strictObject({ title: z.string().min(1).max(MAX_TITLE_CHARS), decision: ReviewDecisionSchema }),
      )
      .max(MAX_EARLIER_DECISIONS),
    /**
     * Findings the disproving pass showed to be wrong, with why: listed apart, never decided on.
     * Left out by a review made before that pass, or with it switched off.
     */
    disproved: z.array(DisprovedFindingSchema).max(MAX_RECORDED_DISPROVED).optional(),
    /** Raised about code that was already so before the change. Not findings: never decided on. */
    alreadyThere: z.array(AlreadyThereSchema).max(MAX_ALREADY_THERE).optional(),
    /** The guidance, lint and config files the change itself edits, by rule. */
    rulesEdited: z.array(z.string().min(1).max(MAX_PATH_CHARS)).max(MAX_RULES_EDITED).optional(),
    /** Of those, the lint and config files whose earlier version could not be read. */
    rulesUnread: z.array(z.string().min(1).max(MAX_PATH_CHARS)).max(MAX_RULES_EDITED).optional(),
    /** What can truthfully be said of how the edited rules files were used, in the review's own words. */
    rulesSaid: z.string().min(1).max(900).optional(),
    /** By rule: tests that look changed so that they pass. */
    testsChanged: z
      .array(
        z.strictObject({
          kind: z.enum(TEST_CHANGE_KINDS),
          file: z.string().min(1).max(MAX_PATH_CHARS),
          line: z.number().int().min(1).nullable(),
          text: z.string().min(1).max(MAX_TEST_CHANGE_CHARS),
        }),
      )
      .max(MAX_RECORDED_TEST_CHANGES)
      .optional(),
    /** Whether the change was held against a specification. Left out when the review did not say. */
    specification: z.enum(['used', 'none']).optional(),
    /** By rule, from the diff: what the change touches and where to look first. Advice only. */
    preScan: PreScanSchema.optional(),
    /** Which slice the change was tied to, and why. */
    sliceTie: z.string().min(1).max(400).optional(),
    /** For each list above that was cut, how many it holds beyond those kept here. */
    notShown: z
      .strictObject({
        disproved: z.number().int().min(1).optional(),
        alreadyThere: z.number().int().min(1).optional(),
        testsChanged: z.number().int().min(1).optional(),
        rulesEdited: z.number().int().min(1).optional(),
        /** Decisions on findings that have gone, past the newest MAX_EARLIER_DECISIONS: counted, not kept. */
        earlier: z.number().int().min(1).optional(),
      })
      .optional(),
  })
  .superRefine((record, ctx) => {
    const known = new Set(record.findings.map((f) => f.fingerprint));
    if (known.size !== record.findings.length)
      ctx.addIssue({ code: 'custom', path: ['findings'], message: 'two findings share a fingerprint' });
    if (Object.keys(record.decisions).some((key) => !known.has(key)))
      ctx.addIssue({ code: 'custom', path: ['decisions'], message: 'a decision has no finding' });
  });
export type ReviewRecord = z.infer<typeof ReviewRecordSchema>;

/** A record or a decision that cannot be accepted. Its message never repeats what a person typed. */
export class RecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordError';
  }
}

/** What the record's lists do not hold: what the result already counted as cut, and what is cut here. */
function notShownIn(result: ReviewResult, earlierCut: number): Pick<ReviewRecord, 'notShown'> {
  const over = (list: readonly unknown[] | undefined, kept: number, more: number | undefined): number =>
    Math.max(0, (list?.length ?? 0) - kept) + (more ?? 0);
  const counts = {
    disproved: over(result.disproved, MAX_RECORDED_DISPROVED, result.notShown?.disproved),
    alreadyThere: over(result.alreadyThere, MAX_ALREADY_THERE, result.notShown?.alreadyThere),
    testsChanged: over(result.testsChanged, MAX_RECORDED_TEST_CHANGES, result.notShown?.testsChanged),
    rulesEdited: over(result.rulesEdited, MAX_RULES_EDITED, result.notShown?.rulesEdited),
    earlier: earlierCut,
  };
  const cut = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
  return Object.keys(cut).length > 0 ? { notShown: cut } : {};
}

const sha16 = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The parts are written as a JSON list, so text cannot slide from one part into the next. */
const fingerprintInput = (finding: Pick<Finding, 'lens' | 'file' | 'title'>): string =>
  JSON.stringify([
    finding.lens,
    // A list with two parts for "no file", so it can never equal a file with an odd name.
    ...(finding.file === null ? [] : [finding.file]),
    finding.title
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[\s.,;:!?…]+$/, ''),
  ]);

/**
 * The same for "the same finding" from one run to the next: its lens, its file and its title, with
 * letter case, runs of white space and trailing punctuation ignored. Line numbers are left out because
 * they move with every push, and the id because it is given afresh on every run.
 */
export function fingerprintOf(finding: Pick<Finding, 'lens' | 'file' | 'title'>): string {
  return sha16(fingerprintInput(finding));
}

const isSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{7,64}$/.test(value);

/**
 * The record of a review. Decisions in `earlier` (the record read from the comment before this run)
 * are carried over to findings that are still reported. A decision whose finding is gone is moved to
 * the "earlier" list, so that it is not silently lost.
 */
export function recordOf(result: ReviewResult, earlier?: ReviewRecord | null): ReviewRecord {
  // Two findings with one lens, file and title (on different lines) each need a fingerprint of their
  // own, or one decision would speak for both. The second and later get their place added.
  const seen = new Map<string, number>();
  const findings: RecordedFinding[] = result.findings.slice(0, MAX_FINDINGS).map((finding) => {
    const input = fingerprintInput(finding);
    const nth = (seen.get(input) ?? 0) + 1;
    seen.set(input, nth);
    return { ...finding, fingerprint: nth === 1 ? sha16(input) : sha16(`${input}\n${nth}`) };
  });
  const present = new Set(findings.map((f) => f.fingerprint));

  const decisions: Record<string, ReviewDecision> = {};
  const gone: ReviewRecord['earlier'] = [];
  if (earlier) {
    for (const old of earlier.findings) {
      const decision = Object.hasOwn(earlier.decisions, old.fingerprint)
        ? earlier.decisions[old.fingerprint]
        : undefined;
      if (!decision) continue;
      if (present.has(old.fingerprint)) decisions[old.fingerprint] = decision;
      else gone.push({ title: old.title, decision });
    }
    gone.sort((a, b) => Date.parse(b.decision.at) - Date.parse(a.decision.at));
  }

  const everyEarlier = [...gone, ...(earlier?.earlier ?? [])];
  const { number, headSha } = result.pullRequest;
  const { sliceKey } = result;
  return {
    version: 1,
    number: typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null,
    headSha: isSha(headSha) ? headSha : null,
    sliceKey:
      typeof sliceKey === 'string' && sliceKey.length >= 1 && sliceKey.length <= 100 ? sliceKey : null,
    modelPass: result.modelPass.status,
    findings,
    decisions,
    earlier: everyEarlier.slice(0, MAX_EARLIER_DECISIONS),
    ...(result.disproved ? { disproved: result.disproved.slice(0, MAX_RECORDED_DISPROVED) } : {}),
    ...(result.alreadyThere?.length ? { alreadyThere: result.alreadyThere.slice(0, MAX_ALREADY_THERE) } : {}),
    ...(result.rulesEdited?.length ? { rulesEdited: result.rulesEdited.map((r) => r.file) } : {}),
    ...(result.rulesUnread?.length ? { rulesUnread: result.rulesUnread.slice(0, MAX_RULES_EDITED) } : {}),
    ...(result.rulesEdited?.length ? { rulesSaid: rulesJudgedSaid(result) } : {}),
    ...(result.specification ? { specification: result.specification.status } : {}),
    ...(result.testsChanged?.length
      ? { testsChanged: result.testsChanged.slice(0, MAX_RECORDED_TEST_CHANGES) }
      : {}),
    preScan: preScanOf(result.classification),
    ...(result.sliceTie ? { sliceTie: result.sliceTie } : {}),
    // What is past the newest of them is counted, and the count is carried from run to run.
    ...notShownIn(
      result,
      Math.max(0, everyEarlier.length - MAX_EARLIER_DECISIONS) + (earlier?.notShown?.earlier ?? 0),
    ),
  };
}

/**
 * Sets, changes or (with null) clears the decision on one finding. Returns a new record. Throws a
 * RecordError for a finding the record does not have, for a decision that is not valid, and for a
 * dismissal with no reason.
 */
export function decide(
  record: ReviewRecord,
  fingerprintOfFinding: string,
  decision: ReviewDecision | null,
): ReviewRecord {
  if (!record.findings.some((f) => f.fingerprint === fingerprintOfFinding))
    throw new RecordError('That finding is not in this review. It may have changed: load the review again.');
  const decisions = { ...record.decisions };
  if (decision === null) {
    delete decisions[fingerprintOfFinding];
    return { ...record, decisions };
  }
  // Every finding gets an answer: a fix, or a decline with a reason a person can see. The shared
  // rule (hasVisibleCharacter) is the one every reason in Rangefinder goes by. A record already on
  // a pull request, with a comment and no reason, still reads: only a new decision is held to this.
  if (decision.decision !== 'must-fix' && !hasVisibleCharacter(decision.note)) {
    throw new RecordError('A finding cannot be declined without a reason that can be seen.');
  }
  const parsed = ReviewDecisionSchema.safeParse(decision);
  if (!parsed.success) {
    if (decision?.decision === 'dismissed' && typeof decision.note === 'string' && !hasWords(decision.note))
      throw new RecordError('A finding cannot be dismissed without a reason.');
    // Name the fields at fault, never their contents: a note is a person's words.
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'decision')))];
    throw new RecordError(`The decision is not valid (${fields.slice(0, 5).join(', ')}).`);
  }
  decisions[fingerprintOfFinding] = parsed.data;
  return { ...record, decisions };
}

// ---------- writing ----------

/**
 * The hidden line. JSON.stringify leaves no line break in its output, and the three replacements
 * leave no "<", ">" or "--": so the line stays one line, nothing in it can end the HTML comment early
 * or begin another, and JSON.parse gives back exactly what went in.
 */
function recordLine(record: ReviewRecord): string {
  const json = JSON.stringify(record)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    // Every hyphen that has a hyphen after it. Outside a string JSON has no "--", so only text changes.
    .replace(/-(?=-)/g, '\\u002d');
  return `${RECORD_PREFIX}${json}${RECORD_SUFFIX}`;
}

/** Cuts without leaving half of a character pair behind. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max > 0 && /[\ud800-\udbff]/.test(text.charAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

/**
 * People's words, or a model's, as part of one line of the visible section: control characters and
 * direction overrides gone, white space collapsed, cut to size, neutralised, and with every character
 * that means something to Markdown or HTML made literal. "&" is included so that a character
 * reference cannot spell an "@" or a "#" that `neutralise` never saw.
 */
function words(text: string, max: number): string {
  let plain = '';
  for (const ch of clip(text, max * 4)) {
    const code = ch.codePointAt(0) ?? 0;
    const control = code < 32 || code === 127;
    const override =
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x2028 ||
      code === 0x2029;
    plain += control || override ? ' ' : ch;
  }
  return neutralise(clip(plain.replace(/\s+/g, ' ').trim(), max).trim())
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|~]/g, '\\$&');
}

const MAX_SHOWN_NOTE_CHARS = 300;
const LABEL: Record<ReviewDecision['decision'], string> = {
  'must-fix': 'Must fix before merge',
  dismissed: 'Dismissed',
  comment: 'Comment',
};
const count = (n: number, noun = 'finding'): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

function decisionLine(finding: RecordedFinding, decision: ReviewDecision): string {
  // The id is checked by the schema to be a letter and digits, so it is safe as inline code.
  const head = `- **${LABEL[decision.decision]}:** \`${finding.id}\` ${words(finding.title, MAX_TITLE_CHARS)}`;
  const note = words(decision.note, MAX_SHOWN_NOTE_CHARS);
  const said = note ? `. ${decision.decision === 'dismissed' ? 'Reason' : 'Note'}: ${note}` : '';
  const who = words(decision.by, MAX_DECIDER_NAME_CHARS) || 'someone';
  return `${head}${said} (${decision.decision === 'must-fix' ? 'set by ' : ''}${who})`;
}

interface SectionNotes {
  /** The list of decisions is left out, for want of room. */
  compact: boolean;
  detailsShortened: boolean;
  summaryCut: boolean;
}

/** Everything between the summary and the record line. Every line starts with words of our own. */
function decisionsSection(record: ReviewRecord, notes: SectionNotes): string {
  const lines = [DECISIONS_DELIMITER, '### Decisions', ''];
  const decided = record.findings.flatMap((finding) => {
    const decision = Object.hasOwn(record.decisions, finding.fingerprint)
      ? record.decisions[finding.fingerprint]
      : undefined;
    return decision ? [{ finding, decision }] : [];
  });
  const open = record.findings.length - decided.length;
  const mustFix = decided.filter((d) => d.decision.decision === 'must-fix').length;

  if (record.findings.length === 0) {
    lines.push('Nothing to decide.');
  } else if (decided.length === 0) {
    lines.push(`No decisions yet. ${count(open)} to decide.`);
  } else {
    // Findings are kept most severe first, so the list is too.
    if (notes.compact) {
      lines.push(
        `${count(decided.length, 'decision')} made. There was no room to list them here; they are all kept with this comment.`,
        '',
      );
    } else {
      lines.push(...decided.map(({ finding, decision }) => decisionLine(finding, decision)), '');
    }
    lines.push(`${count(open)} still to decide.${mustFix ? ` ${mustFix} must fix before merge.` : ''}`);
  }

  if (record.earlier.length) {
    lines.push('', '**Decided on an earlier version**', '');
    if (notes.compact) {
      lines.push(`${count(record.earlier.length, 'decision')} on findings that are no longer reported.`);
    } else {
      lines.push(
        ...record.earlier.map((e) => `- ${LABEL[e.decision.decision]}: ${words(e.title, MAX_TITLE_CHARS)}`),
      );
    }
    const cut = record.notShown?.earlier ?? 0;
    if (cut > 0) {
      lines.push(
        '',
        `${cut} more decision${cut === 1 ? '' : 's'} on earlier versions ${cut === 1 ? 'is' : 'are'} no longer kept here.`,
      );
    }
  }
  if (notes.detailsShortened) {
    lines.push(
      '',
      '_The details of some findings were shortened in what is kept with this comment, to fit the comment size limit. Titles, locations and decisions are complete._',
    );
  }
  if (notes.summaryCut) {
    lines.push('', '_The summary above was cut to fit the comment size limit._');
  }
  lines.push('');
  return lines.join('\n');
}

const BODY_CUT = '(cut)';
/** How much of each finding's body and action the record keeps, from everything down to nothing. */
const DETAIL_LEVELS = [
  null,
  { body: 600, action: 300 },
  { body: 150, action: 0 },
  { body: 0, action: 0 },
] as const;

function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  return max === 0 ? '' : `${clip(text, max).trimEnd()} ... ${BODY_CUT}`;
}

function withDetail(record: ReviewRecord, level: (typeof DETAIL_LEVELS)[number]): ReviewRecord {
  if (!level) return record;
  return {
    ...record,
    findings: record.findings.map((finding) => {
      // At the last level only what a decision needs is left: the links to examples go as well.
      const { exampleIds: _exampleIds, ...rest } = finding;
      const kept = level.body === 0 ? rest : finding;
      return {
        ...kept,
        // A finding must have a body, so a body cut to nothing says so.
        body: shortened(finding.body, level.body) || BODY_CUT,
        action: shortened(finding.action, level.action),
      };
    }),
  };
}

const SUMMARY_CUT = `\n\n_${BODY_CUT} The rest of this summary was cut by Rangefinder to fit the comment size limit._`;

/** The start of the summary, at most `max` characters with the note that says it was cut. Null if no room. */
function cutSummary(summary: string, max: number): string | null {
  const firstLine = summary.split('\n', 1)[0] ?? '';
  const room = max - SUMMARY_CUT.length - '\n```'.length;
  // The first line is the engine's marker. Without it whole, the comment is no longer ours to find.
  if (room < firstLine.length) return null;
  let kept = clip(summary, room);
  // End on a whole line where that costs little.
  const lastBreak = kept.lastIndexOf('\n');
  if (lastBreak >= firstLine.length && kept.length - lastBreak < 2_000) kept = kept.slice(0, lastBreak);
  // A code fence left open would swallow the decisions section.
  const fences = kept.split('\n').filter((line) => /^\s*(?:```|~~~)/.test(line)).length;
  return `${kept.trimEnd()}${fences % 2 === 1 ? '\n```' : ''}${SUMMARY_CUT}`;
}

/**
 * The comment to post: `summary` (what `renderSummaryComment` gave, untouched), the delimiter, the
 * "Decisions" section, and the hidden record line last. Never longer than `maxChars`, which must not
 * be more than the adapter will post uncut (`MAX_COMMENT_CHARS` in `@rangefinder-dev/ports`), or the
 * record line, being last, is the first thing lost.
 *
 * When it does not all fit, the record keeps less of each finding's body and action; then the summary
 * loses its tail; then the list of decisions gives way to a count. The record line is always whole.
 * If even that is too long, a RecordError is thrown: half a record is never written.
 */
export function attachRecord(summary: string, record: ReviewRecord, maxChars: number): string {
  const parsed = ReviewRecordSchema.safeParse(record);
  if (!parsed.success) throw new RecordError('The record is not valid and was not written.');
  // Text that could later be read as the delimiter or as a record must not be given a place above the
  // real ones: were the comment cut short, it would be all that is left.
  if (summary.split(/\r?\n/).some((line) => line === DECISIONS_DELIMITER || line.startsWith(RECORD_PREFIX)))
    throw new RecordError(
      'The summary holds a line that could be mistaken for a record. Nothing was written.',
    );
  const limit = Math.min(Number.isFinite(maxChars) ? Math.floor(maxChars) : 0, MAX_RECORDED_COMMENT_CHARS);

  const join = (text: string, section: string, line: string): string => `${text}\n${section}\n${line}`;
  let line = '';
  for (const [index, level] of DETAIL_LEVELS.entries()) {
    line = recordLine(withDetail(parsed.data, level));
    const section = decisionsSection(parsed.data, {
      compact: false,
      detailsShortened: index > 0,
      summaryCut: false,
    });
    const whole = join(summary, section, line);
    if (whole.length <= limit) return whole;
  }
  // `line` is now the shortest record line there is.
  for (const compact of [false, true]) {
    const section = decisionsSection(parsed.data, { compact, detailsShortened: true, summaryCut: false });
    const whole = join(summary, section, line);
    if (whole.length <= limit) return whole;
    const cutSection = decisionsSection(parsed.data, { compact, detailsShortened: true, summaryCut: true });
    const cut = cutSummary(summary, limit - join('', cutSection, line).length);
    if (cut !== null) return join(cut, cutSection, line);
  }
  throw new RecordError('The decisions do not fit in one comment. Nothing was written.');
}

// ---------- reading ----------

/**
 * Reads a comment as the code host stores it (the adapter's own marker line above, its footer below)
 * back into the summary and the record. Null when there is no record or it is not valid. Never throws.
 *
 * Only call this for a comment already known to be Rangefinder's own: anyone can type a record.
 */
export function splitRecordedComment(body: unknown): { summary: string; record: ReviewRecord } | null {
  if (typeof body !== 'string' || body.length > MAX_RECORDED_COMMENT_CHARS) return null;
  try {
    const lines = body.split(/\r?\n/);
    // The delimiter must be a whole line, and only the last one counts: whatever text of a diff or a
    // model sits above it, in the summary, is on the wrong side to be read as a record.
    const delimiter = lines.lastIndexOf(DECISIONS_DELIMITER);
    if (delimiter < 0) return null;
    let at = lines.length - 1;
    while (at > delimiter && !lines[at]?.startsWith(RECORD_PREFIX)) at -= 1;
    const line = lines[at] ?? '';
    if (at <= delimiter || !line.endsWith(RECORD_SUFFIX)) return null;

    const start = lines.findIndex((l) => l.startsWith(MARKER_PREFIX));
    if (start < 0 || start >= delimiter) return null;
    const summary = lines.slice(start, delimiter).join('\n');
    if (parseReviewMarker(summary)?.kind !== 'summary') return null;

    const parsed = ReviewRecordSchema.safeParse(
      JSON.parse(line.slice(RECORD_PREFIX.length, -RECORD_SUFFIX.length)),
    );
    return parsed.success ? { summary, record: parsed.data } : null;
  } catch {
    return null;
  }
}
