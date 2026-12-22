import { z } from 'zod';

/** The fields of the site that could be each of the three Rangefinder reads, by what Jira calls them. */
export interface FieldCandidate {
  readonly id: string;
  readonly name: string;
}

export interface FieldSuggestion {
  /** Fields that could hold the owning team. */
  readonly owningTeam: readonly FieldCandidate[];
  /** Jira's own "Flagged" field. */
  readonly flagged: readonly FieldCandidate[];
  /** Text fields that could hold the slice owner. */
  readonly sliceOwner: readonly FieldCandidate[];
}

const MAX_FIELDS = 20_000;
const MAX_CANDIDATES = 10;
const FIELD_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const Entry = z.object({
  id: z.string().regex(FIELD_ID).max(100),
  name: z.string().min(1).max(255),
  custom: z.boolean().optional(),
  schema: z.object({ type: z.string().optional(), custom: z.string().optional() }).optional(),
});

const plain = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

/**
 * What a site's field list suggests for `owningTeamField`, `flaggedField` and `sliceOwnerField`,
 * by the field's name. It names candidates and never picks among several: the caller fills a
 * field in only where exactly one candidate fits. Entries in no recognised shape are passed over.
 */
export function suggestFields(list: unknown): FieldSuggestion {
  const out = {
    owningTeam: [] as FieldCandidate[],
    flagged: [] as FieldCandidate[],
    sliceOwner: [] as FieldCandidate[],
  };
  if (!Array.isArray(list)) return out;
  for (const raw of list.slice(0, MAX_FIELDS)) {
    const entry = Entry.safeParse(raw);
    if (!entry.success) continue;
    const { id, name, schema } = entry.data;
    const named = plain(name);
    const candidate = { id, name };
    if (named === 'team' || named === 'owning team') out.owningTeam.push(candidate);
    if (named === 'flagged') out.flagged.push(candidate);
    // A text box a person's name can be written in: a short or long text, not a list or a user picker.
    if ((named === 'slice owner' || named === 'owner') && schema?.type === 'string')
      out.sliceOwner.push(candidate);
  }
  return {
    owningTeam: out.owningTeam.slice(0, MAX_CANDIDATES),
    flagged: out.flagged.slice(0, MAX_CANDIDATES),
    sliceOwner: out.sliceOwner.slice(0, MAX_CANDIDATES),
  };
}
