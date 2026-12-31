import { z } from 'zod';
import { CHANGE_WINDOWS } from './operate.js';
import { hasVisibleCharacter, withoutHiddenCharacters } from './visible.js';

/**
 * The first ten minutes of an incident or a red main-line build: what changed recently, when it
 * started, what the errors say (as pasted by a person), and what the incident is linked to. The
 * pack is assembled with no model. A model, where one is configured, may be asked for hypotheses
 * about the pack: they are advice, each must cite evidence that is in the pack, and nothing a
 * model says can remove or hide anything from the pack.
 *
 * Logs are not read. What is shown of errors is what a person pasted. Where an admin has connected
 * a metrics or alerting service (docs/observability.md), the alerts that are firing and the
 * measures the admin chose are read as well, shown with their source and the time they were read,
 * as data and never as an instruction.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const FIRST_DIAGNOSIS_MARKER = 'first-diagnosis';
export const MAX_HYPOTHESES = 5;
export const MAX_PASTED_CHARS = 6000;
/** The most changes the pack lists; the rest are counted and said. */
export const MAX_PACK_CHANGES = 15;
export const MAX_EVIDENCE = 60;
export const MAX_FIRST_DIAGNOSIS_CHARS = 4000;
export const MAX_FIRST_DIAGNOSIS_ENTRIES = 10;
/** The most characters of an answer from a model that are read at all. */
export const MAX_ANSWER_CHARS = 60_000;

/** What no reading here can see, said every time. */
export const DIAGNOSIS_CANNOT_SEE = [
  'Logs and measures are not read: Rangefinder has no access to them. What is shown of the errors is what a person pasted.',
  'Who is affected is not known to Rangefinder: say it in the pasted text, or in the ticket.',
] as const;

/**
 * What no reading can see where a metrics or alerting service is connected: logs are still not
 * read, and the alerts and measures are only those an admin chose.
 */
export const DIAGNOSIS_CANNOT_SEE_OBSERVED = [
  'Logs are not read: Rangefinder has no access to them. What is shown of the errors is what a person pasted.',
  'Only the alerts the service lists as firing or pending, and the measures an admin chose, are shown, each with its source and the time it was read. Anything else about the system was not looked at.',
  'Who is affected is not known to Rangefinder: say it in the pasted text, or in the ticket.',
] as const;

export const ADVICE_WORDS =
  'From a model. Advice only: it is not kept, it changes nothing, and nothing in the pack above was removed or hidden because of it.';

const evidenceId = z.string().regex(/^E\d{1,3}$/);

export const DIAGNOSIS_EVIDENCE_KINDS = [
  'changed',
  'started',
  'errors',
  'linked',
  'build',
  'alert',
  'measure',
  'dashboard',
] as const;
export const DiagnosisEvidenceSchema = z.strictObject({
  id: evidenceId,
  kind: z.enum(DIAGNOSIS_EVIDENCE_KINDS),
  /** As the tracker or code host gave it, or as a person pasted it: untrusted text, bounded. */
  text: z.string().min(1).max(MAX_PASTED_CHARS),
  at: z.iso.datetime().nullable(),
  url: z.string().max(2000).nullable(),
  /** For an alert, a measure or a dashboard: which service it was read from (prometheus, grafana). */
  source: z.string().min(1).max(40).optional(),
  /** For the same: when it was read. */
  readAt: z.iso.datetime().optional(),
});
export type DiagnosisEvidence = z.infer<typeof DiagnosisEvidenceSchema>;

export const DiagnosisSubjectSchema = z.strictObject({
  kind: z.enum(['incident', 'build']),
  /** An incident's key, or the repo whose main-line build is red. */
  key: z.string().min(1).max(200),
  title: z.string().max(1000),
  url: z.string().max(2000).nullable(),
});

export const DiagnosisPackSchema = z.strictObject({
  subject: DiagnosisSubjectSchema,
  asOf: z.iso.datetime(),
  /** How far back the changes were looked for. */
  window: z.enum(CHANGE_WINDOWS),
  /** When it started, as the ticket or the build says, and how that is known. `at` is null when it is not known. */
  startedAt: z.strictObject({ at: z.iso.datetime().nullable(), words: z.string().min(1).max(400) }),
  evidence: z.array(DiagnosisEvidenceSchema).max(MAX_EVIDENCE),
  /** How many changes are listed, and how many more there were than are listed. */
  changesShown: z.number().int().min(0),
  changesNotShown: z.number().int().min(0),
  /** What a person pasted of the errors, cut to the bound. Null when nothing was pasted. */
  pasted: z
    .strictObject({
      text: z.string().max(MAX_PASTED_CHARS),
      chars: z.number().int().min(0),
      cut: z.boolean(),
    })
    .nullable(),
  /** Where alerts and measures were read from, and when. Left out where none is connected. */
  observed: z
    .strictObject({
      source: z.string().min(1).max(40),
      readAt: z.iso.datetime(),
      alerts: z.number().int().min(0),
      measures: z.number().int().min(0),
      dashboards: z.number().int().min(0),
    })
    .optional(),
  cannotSee: z.array(z.string().min(1).max(600)).max(10),
  notes: z.array(z.string().min(1).max(600)).max(10),
});
export type DiagnosisPack = z.infer<typeof DiagnosisPackSchema>;

export const evidenceIdsOf = (pack: Pick<DiagnosisPack, 'evidence'>): Set<string> =>
  new Set(pack.evidence.map((one) => one.id));

const shown = (max: number) =>
  z.string().max(max).refine(hasVisibleCharacter, 'must say something that can be seen');

export const MAX_SET_ASIDE = 5;
export const MAX_NEED_TO_SEE = 5;

/** What a model is asked to give for each hypothesis, and all that is read of it. */
export const HypothesisSchema = z.strictObject({
  title: shown(200),
  /** Evidence ids from the pack. At least one: a hypothesis from nothing is not one. */
  evidence: z.array(evidenceId).min(1).max(8),
  confirms: shown(300),
  disproves: shown(300),
  firstCheck: shown(300),
  /** How sure the model is, in its own view. Advice about the advice: never a number, never a reason to skip a check. */
  confidence: z.enum(['low', 'medium', 'high']).optional(),
  /** Whether the first check would change production. The book asks for these to be marked so a person looks twice. */
  changesProduction: z.boolean().optional(),
});
export type Hypothesis = z.infer<typeof HypothesisSchema>;

export const DiagnosisAnswerSchema = z.strictObject({
  /** Always true: what is here came from a model, and the page says so. */
  fromModel: z.literal(true),
  agent: z.string().min(1).max(80),
  hypotheses: z.array(HypothesisSchema).max(MAX_HYPOTHESES),
  /** Other causes the model considered and why it set each aside. */
  setAside: z.array(shown(400)).max(MAX_SET_ASIDE).default([]),
  /** What else the model would need to see before it could say more. Asked for instead of a guess. */
  needToSee: z.array(shown(400)).max(MAX_NEED_TO_SEE).default([]),
  /** Hypotheses dropped because they cite evidence that is not in the pack. */
  droppedUnknownEvidence: z.number().int().min(0),
  /** Hypotheses dropped because they were not in the shape asked for. */
  droppedMalformed: z.number().int().min(0),
  /** Hypotheses past the five, not shown. */
  notShown: z.number().int().min(0),
  /** The answer stopped before it was whole: none of it is shown. */
  cutOff: z.boolean(),
  /** The answer was not an answer in the shape asked for at all. */
  notRead: z.boolean(),
  /** Fields in the answer that are not in the shape asked for, ignored. */
  ignored: z.number().int().min(0),
  advice: z.string().min(1).max(400),
});
export type DiagnosisAnswer = z.infer<typeof DiagnosisAnswerSchema>;

export interface ParsedAnswer {
  hypotheses: Hypothesis[];
  setAside: string[];
  needToSee: string[];
  droppedUnknownEvidence: number;
  droppedMalformed: number;
  notShown: number;
  cutOff: boolean;
  notRead: boolean;
  ignored: number;
}

const NOTHING: ParsedAnswer = {
  hypotheses: [],
  setAside: [],
  needToSee: [],
  droppedUnknownEvidence: 0,
  droppedMalformed: 0,
  notShown: 0,
  cutOff: false,
  notRead: false,
  ignored: 0,
};

/** The first balanced JSON object in a text: where it ends, or that the text stopped inside it. */
function firstObject(text: string): { json: string } | { cutOff: true } | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const inner = fenced?.[1];
  const body = inner?.includes('{') ? inner : text;
  const start = body.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let at = start; at < body.length; at += 1) {
    const char = body[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return { json: body.slice(start, at + 1) };
    }
  }
  return { cutOff: true };
}

/**
 * What a model's answer gives, checked against the pack it was given: only the shape asked for is
 * read; a hypothesis that cites evidence not in the pack, or is not in the shape, is dropped and
 * counted; more than five are cut and counted; an answer that stopped part-way shows none of
 * itself. Nothing here takes anything out of the pack: the answer is another thing beside it.
 */
export function parseDiagnosisAnswer(text: string, known: ReadonlySet<string>): ParsedAnswer {
  const found = firstObject(text.slice(0, MAX_ANSWER_CHARS));
  if (found === null) return { ...NOTHING, notRead: true };
  if ('cutOff' in found) return { ...NOTHING, cutOff: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(found.json);
  } catch {
    return { ...NOTHING, notRead: true };
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { hypotheses?: unknown }).hypotheses)
  ) {
    return { ...NOTHING, notRead: true };
  }
  const raw = parsed as { hypotheses: unknown[] } & Record<string, unknown>;
  let ignored = Object.keys(raw).filter(
    (name) => !['hypotheses', 'setAside', 'needToSee'].includes(name),
  ).length;
  const lines = (value: unknown, max: number): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      ignored += 1;
      return [];
    }
    const kept = value
      .filter((one): one is string => typeof one === 'string')
      .map((one) => withoutHiddenCharacters(one).replace(/\s+/g, ' ').trim().slice(0, 400))
      .filter((one) => hasVisibleCharacter(one));
    return kept.slice(0, max);
  };
  const setAside = lines(raw.setAside, MAX_SET_ASIDE);
  const needToSee = lines(raw.needToSee, MAX_NEED_TO_SEE);
  const hypotheses: Hypothesis[] = [];
  let droppedUnknownEvidence = 0;
  let droppedMalformed = 0;
  let over = 0;
  for (const item of raw.hypotheses) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      droppedMalformed += 1;
      continue;
    }
    const record = item as Record<string, unknown>;
    const wanted = [
      'title',
      'evidence',
      'confirms',
      'disproves',
      'firstCheck',
      'confidence',
      'changesProduction',
    ];
    const extra = Object.keys(record).filter((name) => !wanted.includes(name)).length;
    const clean = (value: unknown): unknown =>
      typeof value === 'string'
        ? withoutHiddenCharacters(value)
        : Array.isArray(value)
          ? value.map(clean)
          : value;
    const picked = Object.fromEntries(
      wanted.filter((name) => name in record).map((name) => [name, clean(record[name])]),
    );
    const read = HypothesisSchema.safeParse(picked);
    if (!read.success) {
      droppedMalformed += 1;
      continue;
    }
    if (read.data.evidence.some((id) => !known.has(id))) {
      droppedUnknownEvidence += 1;
      continue;
    }
    ignored += extra;
    if (hypotheses.length >= MAX_HYPOTHESES) over += 1;
    else hypotheses.push({ ...read.data, evidence: [...new Set(read.data.evidence)] });
  }
  return {
    ...NOTHING,
    hypotheses,
    setAside,
    needToSee,
    droppedUnknownEvidence,
    droppedMalformed,
    notShown: over,
    ignored,
  };
}

/** What a request for a first diagnosis answers: the pack, and beside it, apart, what a model said of it. */
export const DiagnosisResponseSchema = z.strictObject({
  pack: DiagnosisPackSchema,
  answer: DiagnosisAnswerSchema.nullable(),
  /** Whether a model can be asked, and if not, why, in plain words. */
  ask: z.strictObject({
    available: z.boolean(),
    reason: z.string().max(600).nullable(),
    agent: z.string().max(80).nullable(),
  }),
  /** The person's own words kept on the incident. Null for a build, which has no ticket to keep them on. */
  saved: z
    .strictObject({
      state: z.enum(['none', 'kept', 'unreadable']),
      entries: z
        .array(z.strictObject({ at: z.iso.datetime(), text: z.string().max(MAX_FIRST_DIAGNOSIS_CHARS) }))
        .max(MAX_FIRST_DIAGNOSIS_ENTRIES),
      dropped: z.number().int().min(0),
    })
    .nullable(),
  canSave: z.boolean(),
  /** Where an agent is not vouched for as read-only: what to give your own agent, in place of asking one. */
  prompt: z.string().max(60_000).nullable().optional(),
});
export type DiagnosisResponse = z.infer<typeof DiagnosisResponseSchema>;

/** What a person sends: an incident or a build, what they pasted, and whether a model is to be asked. */
export const DiagnosisRequestSchema = z.strictObject({
  incident: z.string().min(1).max(100).optional(),
  build: z.string().min(1).max(200).optional(),
  pasted: z
    .string()
    .max(MAX_PASTED_CHARS * 4)
    .optional(),
  ask: z.boolean().optional(),
});
export type DiagnosisRequest = z.infer<typeof DiagnosisRequestSchema>;

export const SaveFirstDiagnosisSchema = z.strictObject({
  text: z.string().max(MAX_FIRST_DIAGNOSIS_CHARS * 2),
});

/** The note on an incident that holds a person's own words about what they think is wrong: dated entries, only added to. */
export const FirstDiagnosisRecordSchema = z.strictObject({
  version: z.literal(1),
  incident: z.string().min(1).max(100),
  /** Oldest first. */
  entries: z
    .array(z.strictObject({ at: z.iso.datetime(), text: z.string().min(1).max(MAX_FIRST_DIAGNOSIS_CHARS) }))
    .max(MAX_FIRST_DIAGNOSIS_ENTRIES),
  /** How many of the oldest entries were let go to stay within the bound. */
  dropped: z.number().int().min(1).max(1_000_000).optional(),
});
export type FirstDiagnosisRecord = z.infer<typeof FirstDiagnosisRecordSchema>;

/** The record with one more entry at the end; the oldest go, and are counted, past the bound. */
export function addFirstDiagnosis(
  held: FirstDiagnosisRecord | null,
  incident: string,
  text: string,
  at: string,
): FirstDiagnosisRecord {
  const words = withoutHiddenCharacters(text.replace(/\r\n?/g, '\n')).trim();
  if (!hasVisibleCharacter(words)) throw new Error('Write something that can be seen.');
  if (words.length > MAX_FIRST_DIAGNOSIS_CHARS) {
    throw new Error(`That is too long: at most ${MAX_FIRST_DIAGNOSIS_CHARS} characters are kept.`);
  }
  const all = [...(held?.entries ?? []), { at, text: words }];
  const over = Math.max(0, all.length - MAX_FIRST_DIAGNOSIS_ENTRIES);
  const dropped = (held?.dropped ?? 0) + over;
  return { version: 1, incident, entries: all.slice(over), ...(dropped > 0 ? { dropped } : {}) };
}

/** The note as words for whoever opens the ticket: the data holds the same. */
export function firstDiagnosisLines(record: FirstDiagnosisRecord): { summary: string; more: string[] } {
  return {
    summary: `First diagnosis of ${record.incident}, in the words of the person who wrote it: ${record.entries.length} ${record.entries.length === 1 ? 'entry' : 'entries'}${record.dropped ? ` (${record.dropped} older not kept)` : ''}.`,
    more: record.entries.map((entry) => `${entry.at.slice(0, 16).replace('T', ' ')} UTC: ${entry.text}`),
  };
}
