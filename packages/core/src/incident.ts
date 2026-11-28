import { z } from 'zod';
import { LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * A production incident, and a toil item, as the tracker records them: recognised by an issue
 * type or a label the config file names. Neither is a slice: no ready conditions and no slice
 * gates apply to them. Read, never written here.
 *
 * Schemas and types only, so a browser can load this.
 */

/** How far back a closed incident is still read. */
export const INCIDENT_CLOSED_DAYS = 30;
/** How many incidents, and how many toil items, one reading holds: the most recently updated first. */
export const MAX_INCIDENTS = 200;
export const MAX_TOIL_ITEMS = 200;

export const IncidentSchema = z.object({
  key: z.string().min(1).max(100),
  /** As the tracker gave it: untrusted text. */
  title: z.string().max(1000),
  url: LinkUrlSchema.nullable(),
  /** From the same map of statuses as a slice's. Null in a status that is not mapped. */
  stage: StageSchema.nullable(),
  /** False once it is closed: in a done stage, or in a status the tracker counts as done. */
  open: z.boolean(),
  /** When it was opened (the ticket was made), as the tracker says. Left out or null where it does not say. */
  openedAt: z.iso.datetime().nullable().optional(),
  /** When it closed, as the tracker says. Null while open, and when the tracker does not say. */
  closedAt: z.iso.datetime().nullable(),
  /** Null when no team owns it: every team is then shown it. */
  owningTeam: z.string().min(1).nullable(),
  updatedAt: z.iso.datetime().nullable(),
});
export type Incident = z.infer<typeof IncidentSchema>;

export const ToilItemSchema = z.object({
  key: z.string().min(1).max(100),
  title: z.string().max(1000),
  url: LinkUrlSchema.nullable(),
  owningTeam: z.string().min(1).nullable(),
  /** When the ticket last changed, a new occurrence included. Left out where the tracker does not say. */
  updatedAt: z.iso.datetime().nullable().optional(),
});
export type ToilItem = z.infer<typeof ToilItemSchema>;
