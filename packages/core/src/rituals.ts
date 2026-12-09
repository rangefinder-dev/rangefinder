import { z } from 'zod';
import { FortnightSchema } from './fortnight.js';
import { PassedOverSchema } from './passed-over.js';

/**
 * What the rituals of the book's chapter 17 are given beside the flow measures: the fortnight
 * (the retrospective and the demonstration) and the slices passed over (program prioritisation).
 * Both are read-only, made from the history the measures already read, and never per person.
 */
export const RitualsResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: z.iso.datetime(),
  /** The day set for the history to begin (`reporting.historyFrom`), stated beside them. Left out where none is. */
  historyFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  /** Null where the history could not be read: `missing` then says why. */
  fortnight: FortnightSchema.nullable(),
  /** Null where the history, or the slices, could not be read. */
  passedOver: PassedOverSchema.nullable(),
  /** What could not be read. May quote the tracker: untrusted. */
  missing: z.array(z.string().max(600)).max(20),
});
export type RitualsResponse = z.infer<typeof RitualsResponseSchema>;
