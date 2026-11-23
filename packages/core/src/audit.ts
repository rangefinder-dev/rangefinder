import { z } from 'zod';
import { LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * The audit: a read-only look at which tickets may not need to be open. It points things out and
 * people decide, so a finding never says more than "worth a look", and nothing here can change a ticket.
 */

/** All of a ticket's pull requests merged for this many days or more, and the ticket still open. */
export const AUDIT_MERGED_BUT_OPEN_DAYS = 14;
/** A slice not updated for this many days or more. */
export const AUDIT_NO_ACTIVITY_DAYS = 90;
/** A slice in build or in review, not updated for this many days or more, with no pull request found. */
export const AUDIT_STARTED_NO_CODE_DAYS = 30;
/** Source control is asked about this many slices at most, the least recently updated first. */
export const AUDIT_MAX_SLICES_SEARCHED = 200;

const days = (byDefault: number) => z.number().int().min(1).max(3650).default(byDefault);

/** The `audit` section of the config. Every setting is optional; the defaults are the constants above. */
export const AuditConfigSchema = z.strictObject({
  mergedButOpenDays: days(AUDIT_MERGED_BUT_OPEN_DAYS),
  noActivityDays: days(AUDIT_NO_ACTIVITY_DAYS),
  startedNoCodeDays: days(AUDIT_STARTED_NO_CODE_DAYS),
});
export type AuditConfig = z.infer<typeof AuditConfigSchema>;

/** In the order they are reported. */
export const AUDIT_KINDS = [
  'merged_but_open',
  'no_activity',
  'started_no_code',
  'tasks_done_slice_open',
  'no_feature',
  'same_title',
  'feature_all_idle',
] as const;
export const AuditKindSchema = z.enum(AUDIT_KINDS);
export type AuditKind = z.infer<typeof AuditKindSchema>;

export const MAX_AUDIT_TITLE = 300;
export const MAX_AUDIT_SENTENCE = 600;

export const AuditFindingSchema = z.strictObject({
  kind: AuditKindSchema,
  /** The slice, task or feature the finding is about. */
  key: z.string().min(1).max(100),
  /** As the tracker gave it, made one line with control characters removed: still untrusted text. */
  title: z.string().max(MAX_AUDIT_TITLE),
  url: LinkUrlSchema.nullable(),
  /** Null for a feature, which has no stage of its own. */
  stage: StageSchema.nullable(),
  /** The tracker's own name for the status. Left out when the model does not carry one. */
  status: z.string().max(100).optional(),
  /** Null when the tracker does not say (a task carries no time; a feature takes its newest slice's). */
  updatedAt: z.iso.datetime().nullable(),
  feature: z
    .strictObject({ key: z.string().min(1).max(100), title: z.string().max(MAX_AUDIT_TITLE) })
    .nullable(),
  /** One sentence of facts. */
  evidence: z.string().min(1).max(MAX_AUDIT_SENTENCE),
  /** One sentence, always starting "Worth a look:". Never an instruction. */
  suggestion: z.string().max(MAX_AUDIT_SENTENCE).startsWith('Worth a look:'),
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

export const AuditSearchedSchema = z.strictObject({
  /** The team the slices were read for; null is every team. */
  team: z.string().nullable(),
  slices: z.number().int().min(0),
  tasks: z.number().int().min(0),
  features: z.number().int().min(0),
  /**
   * `searched`: pull requests were looked for. `off`: switched off for this run. `not-configured`:
   * there is no source control to ask. `unavailable`: it could not be reached, so only the tracker
   * was read.
   */
  sourceControl: z.enum(['searched', 'off', 'not-configured', 'unavailable']),
  /** Slices whose every named repo answered in full: only these can have a finding about pull requests. */
  slicesSearched: z.number().int().min(0),
  slicesNotSearched: z.number().int().min(0),
  /** The repos that answered in full, in name order. */
  repos: z.array(z.string()),
  /** The repos tasks name that were not asked, or did not answer in full. Their slices are not searched. */
  reposNotSearched: z.array(z.string()),
  /** What was not looked at and why, and what the tracker hid, as plain sentences. */
  notes: z.array(z.string().max(MAX_AUDIT_SENTENCE)),
  thresholds: AuditConfigSchema,
});
export type AuditSearched = z.infer<typeof AuditSearchedSchema>;

export const AuditReportSchema = z.strictObject({
  asOf: z.iso.datetime(),
  /**
   * Set when the tracker has more slices in flight than it returned, so that tickets are missing
   * from the whole report. Every form of the report says this before anything else. Null otherwise.
   */
  warning: z.string().min(1).max(MAX_AUDIT_SENTENCE).nullable(),
  searched: AuditSearchedSchema,
  counts: z.strictObject({
    merged_but_open: z.number().int().min(0),
    no_activity: z.number().int().min(0),
    started_no_code: z.number().int().min(0),
    tasks_done_slice_open: z.number().int().min(0),
    no_feature: z.number().int().min(0),
    same_title: z.number().int().min(0),
    feature_all_idle: z.number().int().min(0),
  }),
  findings: z.array(AuditFindingSchema),
});
export type AuditReport = z.infer<typeof AuditReportSchema>;
