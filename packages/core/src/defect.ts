import { z } from 'zod';
import { BlockerSchema, LinkUrlSchema, MAX_BLOCKERS } from './slice.js';
import { StageSchema } from './stage.js';

/** How many releases one defect is carried with, and the longest name of one. */
export const MAX_DEFECT_RELEASES = 20;
export const MAX_DEFECT_RELEASE_NAME = 255;

/** The longest priority name carried. A tracker's own name for it, shown as it is. */
export const MAX_PRIORITY_NAME = 100;

/**
 * Something broken, as the tracker records it: not a slice and not a task of one, so it has a row
 * of its own on the Team board. It is read, never written.
 */
export const DefectSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
  /** From the same map of statuses as a slice's. */
  stage: StageSchema,
  /** The defect's ticket in the tracker. Null when there is nowhere to open it. */
  url: LinkUrlSchema.nullable().default(null),
  /** The tracker's name for the priority, or null when it gives none. */
  priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  /** Fix first: the tracker's adapter decides, from the priority. */
  urgent: z.boolean(),
  /** Null when nobody owns it yet: it then needs routing, and every team is shown it. */
  owningTeam: z.string().min(1).nullable(),
  /** When the tracker last recorded a change. Null when it does not say. */
  updatedAt: z.iso.datetime().nullable(),
  /** What is in the way of the defect. Only blockers that are still open. */
  blockers: z.array(BlockerSchema).max(MAX_BLOCKERS).default([]),
  /** The feature it was raised under, when it has such a parent. */
  featureKey: z.string().min(1).nullable(),
  /**
   * The releases it was raised against, by the tracker's name for each (in Jira, its affected
   * versions and its fix versions). Left out, or empty, when the tracker names none or reads none.
   */
  releases: z.array(z.string().min(1).max(MAX_DEFECT_RELEASE_NAME)).max(MAX_DEFECT_RELEASES).optional(),
});
export type Defect = z.infer<typeof DefectSchema>;
