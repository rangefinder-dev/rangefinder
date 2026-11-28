import { type User, UserSchema } from '@rangefinder-dev/core';
import { z } from 'zod';
import { onBehalfOf } from './source-control.js';

/** A note longer than this is refused, never cut: half a plan check on a ticket would mislead. */
export const MAX_NOTE_CHARS = 30_000;
/** One call creates at most this many tasks. A plan with more wants a person to look at it first. */
export const MAX_TASKS_PER_CALL = 50;
/** Jira refuses a summary longer than 255 characters; every adapter keeps to the same bound. */
export const MAX_TASK_TITLE_CHARS = 255;
/** What a caller may hand in as a title. It is tidied and cut to MAX_TASK_TITLE_CHARS before it is stored. */
export const MAX_TASK_TITLE_INPUT_CHARS = 20_000;
export const MAX_TASK_DESCRIPTION_CHARS = 30_000;

/** What marks a note as ours. The same shape as a source control summary marker. */
const MARKER = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
/** The plan's task id. */
const REF = /^[A-Za-z0-9._-]{1,40}$/;
/** A repo is carried as a label, so it has no white space or control characters. */
const REPO = /^[^\s\p{Cc}]{1,200}$/u;

export const NoteMarkerSchema = z.string().regex(MARKER, 'must be a short marker such as plan-check');
export const TaskRefSchema = z.string().regex(REF, 'must be a short identifier such as T1');

export const NoteInputSchema = z.strictObject({
  marker: NoteMarkerSchema,
  /** Plain text. It is shown as text: nothing in it becomes a link, a mention or markup. */
  text: z.string().min(1).max(MAX_NOTE_CHARS),
  /** The signed-in person the note is written for. The adapter names them in what it writes. */
  actor: UserSchema,
  /**
   * Only meant for a slice a tracker shows from several stories; ignored for any other.
   * `union`: the text holds everything every counted note of this kind held, on whichever of the
   * slice's stories (a log, a list of results): it is written on the story the slice is shown
   * under. Left out, the kind is one thing at a time (a plan, a specification): the note read as
   * the slice's, the one written last, is the one replaced, where it is.
   */
  union: z.boolean().optional(),
  /**
   * Which of several notes of the kind this is, for a kind a slice may hold several of at once
   * (an approval names the hash of the plan it is of). Only a note with the same part is replaced.
   */
  part: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,80}$/)
    .optional(),
  /** With `part`, for a new note: the story to make it on, beside what it belongs to. */
  beside: z.string().min(1).max(100).optional(),
  /**
   * A person's choice or taking up: exactly this note, on this story of the slice, is written
   * again where it is, with the text given, as the slice's.
   */
  replace: z.strictObject({ on: z.string().min(1).max(100), id: z.string().min(1).max(100) }).optional(),
  /**
   * What the write was made from, for a kind that is one thing at a time: the note the caller
   * read as the slice's (`id` null when it read none). When that is no longer the one written
   * last, nothing is written: another act came between.
   */
  from: z.strictObject({ id: z.string().min(1).max(100).nullable() }).optional(),
  /**
   * The note is a copy of others, taken up for this slice: `of` names them (`STORY#id`) and is
   * kept in the note for good. For a kind that is one thing at a time the copy also keeps who
   * made the original (`by`) and when (`at`, milliseconds), and says who took it up: the actor.
   * A list is its own record, by whoever wrote it last, and keeps only `of`.
   */
  copy: z
    .strictObject({
      by: z.string().max(100).nullable(),
      at: z.number().int().min(0).nullable(),
      of: z.array(z.string().min(3).max(210)).max(100),
      /** The title the originals were made under: the writer refuses when a story in scope carries it at the write. */
      under: z.string().min(1).max(300).optional(),
    })
    .optional(),
  /** Notes of the kind that the caller found it could not read: never replaced by this write. */
  spare: z.array(z.string().min(1).max(100)).max(200).optional(),
});
export type NoteInput = z.infer<typeof NoteInputSchema>;

export const NoteResultSchema = z.strictObject({
  /** False when a note with this marker was already there and its body was replaced. */
  created: z.boolean(),
  /** Where a person can open the note. Null when the tracker has no address for it. */
  url: z.string().min(1).nullable(),
});
export type NoteResult = z.infer<typeof NoteResultSchema>;

export const NewTaskSchema = z.strictObject({
  ref: TaskRefSchema,
  title: z.string().min(1).max(MAX_TASK_TITLE_INPUT_CHARS),
  description: z.string().max(MAX_TASK_DESCRIPTION_CHARS),
  repo: z.string().regex(REPO, 'must be a repository name with no spaces').nullable(),
  /** The task's risk tier, where the plan gives or implies one: kept on the task so that a board can show it. */
  risk: z.enum(['low', 'medium', 'high']).optional(),
});
export type NewTask = z.infer<typeof NewTaskSchema>;

export const NewTasksSchema = z
  .array(NewTaskSchema)
  .max(MAX_TASKS_PER_CALL)
  .refine((tasks) => new Set(tasks.map((task) => task.ref)).size === tasks.length, {
    message: 'each task must have its own ref',
  });

/** How a task's risk tier is written where a tracker keeps it as a label: `risk-high`. Read back only as exactly one of the three. */
export const RISK_LABELS = { low: 'risk-low', medium: 'risk-medium', high: 'risk-high' } as const;
export function riskOfLabels(labels: unknown): 'low' | 'medium' | 'high' | undefined {
  if (!Array.isArray(labels)) return undefined;
  const found = (['high', 'medium', 'low'] as const).filter((tier) => labels.includes(RISK_LABELS[tier]));
  // Two tiers on one ticket say nothing that can be trusted: the higher is shown.
  return found[0];
}

export const TaskRefKeySchema = z.strictObject({ ref: TaskRefSchema, key: z.string().min(1) });
export type TaskRefKey = z.infer<typeof TaskRefKeySchema>;

export const CreateTasksResultSchema = z.strictObject({
  /** Tasks this call created, in the order asked for. */
  created: z.array(TaskRefKeySchema),
  /** Tasks that were already there for their ref. They were left exactly as they were. */
  existing: z.array(TaskRefKeySchema),
});
export type CreateTasksResult = z.infer<typeof CreateTasksResultSchema>;

/** A task to be created under one named story of a slice shown from several stories. */
export const PlacedTaskSchema = NewTaskSchema.extend({
  /** The story of the slice the task goes under. The writer checks that it is one, at the write. */
  under: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
    .max(100),
  /**
   * The platform that story was read as when the task was placed under it. The writer reads the
   * stories itself immediately before creating, and creates nothing when the story is then of
   * another platform: a task never lands under a story that changed platform in between.
   */
  platform: z.string().min(1).max(30),
});
export type PlacedTask = z.infer<typeof PlacedTaskSchema>;

export const PlacedTasksSchema = z
  .array(PlacedTaskSchema)
  .max(MAX_TASKS_PER_CALL)
  .refine((tasks) => new Set(tasks.map((task) => task.ref)).size === tasks.length, {
    message: 'each task must have its own ref',
  });

export const PlacedRefKeySchema = TaskRefKeySchema.extend({
  /** The story the task is under. */
  under: z.string().min(1),
  /** That story's platform, as the writer read it at the write. */
  platform: z.string().min(1).max(30).optional(),
});
export type PlacedRefKey = z.infer<typeof PlacedRefKeySchema>;

export interface PlacedTasksResult {
  /** Tasks this call created, in the order asked for, each with the story it is under. */
  created: PlacedRefKey[];
  /** Tasks already there for their ref under any story of the slice: left exactly as they were, where they were. */
  existing: PlacedRefKey[];
  /** The refs of the tasks not created because the tracker failed part of the way. Asking again makes them. */
  failed: string[];
}

/**
 * The two things Rangefinder may write to the tracker, each only when a person asks for it:
 * a note on a slice, and the tasks of an approved plan.
 *
 * It is a port of its own, apart from `Tracker`, so that a read-only deployment holds no write code.
 * There is no way here to move a ticket, set a status, assign anyone, edit a description or delete
 * anything, and an adapter must not be able to do so either.
 *
 * A slice that does not exist, whose key is malformed, or that the adapter is not allowed to see is
 * "not found": the method resolves to null and nothing is written, as `Tracker.getSlice` resolves to null.
 *
 * Every write takes the signed-in person as `actor` and says "on behalf of <name>" in what it writes,
 * so an adapter may act through one service account today and as each person later without the
 * callers changing.
 *
 * Every method rejects with PortUnavailableError('tracker') when the system cannot be reached, and
 * with a ZodError when given input that could never be valid (checked before anything is requested).
 */
export interface TrackerWriter {
  /**
   * Leaves ONE note per marker on the slice: replaces the body of the oldest note carrying the marker,
   * or else adds one.
   */
  upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null>;
  /**
   * Creates the tasks under the slice, each remembered by its `ref`. A task already there for a ref is
   * reported under `existing` and not touched, so asking twice creates nothing twice. New tasks start
   * in whatever state the tracker gives a new task.
   */
  createTasks(sliceKey: string, tasks: readonly NewTask[], actor: User): Promise<CreateTasksResult | null>;
  /**
   * For a slice shown from several stories, which `createTasks` refuses: creates each task under
   * the story named for it. Every story named must be one of the slice's stories, and of the
   * platform the task was placed for, by a reading the writer makes itself immediately before
   * creating; otherwise nothing is created. A task already there for its ref under ANY of the slice's
   * stories is reported under `existing` and neither touched nor moved, so asking twice creates
   * nothing twice. When the tracker fails after the first task was created it does not reject: it
   * answers with what was created and the refs that were not (`failed`). Absent from a tracker
   * that never shows a slice from several stories.
   */
  /**
   * Leaves ONE note per marker on a feature's own ticket, as `upsertNote` does on a slice's:
   * replaces the body of the note carrying the marker, or else adds one. Null, with nothing
   * written, for a key that is not a feature the adapter may see. Absent from a tracker that
   * keeps no notes on features.
   */
  upsertFeatureNote?(
    featureKey: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null>;
  /**
   * Leaves ONE note per marker on the ticket of an incident or a toil item, as `upsertNote` does
   * on a slice's: replaces the body of the note carrying the marker, or else adds one. Null,
   * with nothing written, for a key that is not an incident or a toil item the adapter
   * recognises and may see: a slice, a task and a defect among them. Absent from a tracker that
   * recognises neither.
   */
  upsertItemNote?(
    key: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null>;
  createTasksUnder?(
    sliceKey: string,
    tasks: readonly PlacedTask[],
    actor: User,
  ): Promise<PlacedTasksResult | null>;
}

/** The last line of a note's words: who it was recorded for. The name is reduced to a few plain words. */
export const noteAttribution = (actor: User): string => `Recorded by Rangefinder ${onBehalfOf(actor)}.`;
/** The last line of a created task's description. */
export const taskAttribution = (actor: User): string => `Created by Rangefinder ${onBehalfOf(actor)}.`;

/** The label that carries a plan's task id on a task, so a second run can find it. */
export const taskRefLabel = (ref: string): string => `rf-task-${ref}`;

/**
 * A title as one bounded line of plain text: control characters, line breaks and invisible formatting
 * characters (such as the ones that reverse the direction of text) become spaces, and anything past
 * MAX_TASK_TITLE_CHARS is cut. Characters such as `@`, `[` and `*` are kept: they are
 * only ever stored as text, so they notify nobody and start no markup.
 *
 * Shared by the adapters so that a title reads the same wherever it is stored.
 */
export function taskTitle(title: string, ref: string): string {
  const line = title
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Cut by whole characters, so the end is never half of a pair.
  const cut = [...line].slice(0, MAX_TASK_TITLE_CHARS);
  while (cut.join('').length > MAX_TASK_TITLE_CHARS) cut.pop();
  return cut.join('').trim() || `Task ${ref}`;
}

/**
 * Text as it is safe to store: line ends made uniform, and control characters other than the line end
 * removed (a tab becomes a space).
 */
export function plainText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '');
}
