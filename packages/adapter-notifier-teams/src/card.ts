import { NOTIFIER_CARD_LIMITS as LIMITS, type NotifierMessage } from '@rangefinder-dev/ports';
import { inert, linkTarget, markdownLink } from './inert.js';

/**
 * The most a whole request body may weigh, in bytes. Teams refuses a message of about 28 KB, and
 * the workflow wraps ours in a little more before it posts it, so this leaves room.
 */
export const MAX_PAYLOAD_BYTES = 25_000;

/** A text-only message shows this many lines, each of this many characters, and counts the rest. */
export const MAX_TEXT_LINES = 30;
export const MAX_TEXT_LINE = 400;

/** The Adaptive Card elements this adapter writes, and no others. */
export interface TextBlock {
  type: 'TextBlock';
  text: string;
  wrap: true;
  weight?: 'Bolder';
  size?: 'Medium';
  isSubtle?: true;
  spacing?: 'Small' | 'Medium';
}
export interface FactSet {
  type: 'FactSet';
  facts: Array<{ title: string; value: string }>;
}
export interface OpenUrlAction {
  type: 'Action.OpenUrl';
  title: string;
  url: string;
}
export interface AdaptiveCard {
  $schema: 'http://adaptivecards.io/schemas/adaptive-card.json';
  type: 'AdaptiveCard';
  version: '1.4';
  msteams: { width: 'Full' };
  body: Array<TextBlock | FactSet>;
  actions?: OpenUrlAction[];
}
export interface TeamsPayload {
  type: 'message';
  attachments: [
    { contentType: 'application/vnd.microsoft.card.adaptive'; contentUrl: null; content: AdaptiveCard },
  ];
}

/**
 * The request body for a Workflows webhook ("When a Teams webhook request is received"): a message
 * whose one attachment is an Adaptive Card.
 *
 * The shape follows Microsoft's published format for these webhooks. It has NOT been posted to a
 * real channel from here: see docs/teams.md.
 *
 * Everything shown comes through `inert`, and the only links are those `markdownLink` writes from
 * a structured `url`. `message.markdown` is never used: it is Markdown built around tracker text,
 * which is exactly what must not reach a TextBlock.
 */
export function teamsPayload(message: NotifierMessage): TeamsPayload {
  const draft = draftOf(message);
  // Each pass removes one thing, and a draft holds at most 60 items, 6 sections, 10 facts and
  // 30 lines, so this ends. The count is a second guarantee that it does.
  for (let pass = 0; pass < 200; pass += 1) {
    const payload = wrap(render(draft));
    if (bytes(payload) <= MAX_PAYLOAD_BYTES || !shrink(draft)) return payload;
  }
  return wrap(render(draft));
}

/** A card before it is written out, in a form that things can be dropped from. Every string is already safe. */
interface Draft {
  /** Title and headline, or the lines of a text-only message. */
  head: TextBlock[];
  /** How many lines of a text-only message are not shown. */
  hiddenLines: number;
  facts: Array<{ title: string; value: string }>;
  sections: Array<{ title: string; items: string[]; hidden: number }>;
  action?: OpenUrlAction;
}

function draftOf(message: NotifierMessage): Draft {
  // Read once, and as unknown: the type says what a card should be, not what arrived.
  const card: unknown = message.card;
  if (!isRecord(card) || typeof card.title !== 'string' || typeof card.headline !== 'string') {
    return textDraft(message.text);
  }
  const draft: Draft = {
    head: [
      {
        type: 'TextBlock',
        text: inert(card.title, LIMITS.title),
        weight: 'Bolder',
        size: 'Medium',
        wrap: true,
      },
      { type: 'TextBlock', text: inert(card.headline, LIMITS.headline), wrap: true },
    ],
    hiddenLines: 0,
    facts: [],
    sections: [],
  };
  for (const fact of list(card.facts).slice(0, LIMITS.facts)) {
    if (!isRecord(fact) || typeof fact.label !== 'string' || typeof fact.value !== 'string') continue;
    draft.facts.push({
      title: inert(fact.label, LIMITS.factLabel),
      value: inert(fact.value, LIMITS.factValue),
    });
  }
  for (const section of list(card.sections).slice(0, LIMITS.sections)) {
    if (!isRecord(section) || typeof section.title !== 'string') continue;
    const all = list(section.items);
    const items: string[] = [];
    for (const item of all.slice(0, LIMITS.items)) {
      if (!isRecord(item) || typeof item.text !== 'string') continue;
      items.push(
        markdownLink(item.text, typeof item.url === 'string' ? item.url : undefined, LIMITS.itemText),
      );
    }
    draft.sections.push({
      title: inert(section.title, LIMITS.sectionTitle),
      items,
      hidden: Math.max(0, all.length - LIMITS.items),
    });
  }
  if (isRecord(card.link) && typeof card.link.text === 'string' && typeof card.link.url === 'string') {
    const url = linkTarget(card.link.url);
    // A button's title is not read as Markdown. It is made inert all the same: it costs nothing for
    // a title Rangefinder wrote, and it keeps one rule for every string in the card.
    if (url !== undefined) {
      draft.action = { type: 'Action.OpenUrl', title: inert(card.link.text, LIMITS.linkText), url };
    }
  }
  return draft;
}

/** One block a line, so line breaks survive whatever a TextBlock does with a single newline. */
function textDraft(text: unknown): Draft {
  const lines = (typeof text === 'string' ? text : '')
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .filter((line) => line.trim() !== '');
  const shown = lines.slice(0, MAX_TEXT_LINES);
  const head: TextBlock[] = (shown.length > 0 ? shown : ['']).map((line) => ({
    type: 'TextBlock',
    text: inert(line, MAX_TEXT_LINE),
    wrap: true,
  }));
  return { head, hiddenLines: lines.length - shown.length, facts: [], sections: [] };
}

function render(draft: Draft): AdaptiveCard {
  const body: Array<TextBlock | FactSet> = [...draft.head];
  if (draft.hiddenLines > 0) body.push(more(`and ${draft.hiddenLines} more lines`));
  if (draft.facts.length > 0) body.push({ type: 'FactSet', facts: draft.facts });
  for (const section of draft.sections) {
    body.push({
      type: 'TextBlock',
      text: section.title,
      isSubtle: true,
      weight: 'Bolder',
      spacing: 'Medium',
      wrap: true,
    });
    for (const text of section.items) body.push({ type: 'TextBlock', text, spacing: 'Small', wrap: true });
    if (section.hidden > 0) body.push(more(`and ${section.hidden} more`));
  }
  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    msteams: { width: 'Full' },
    body,
    ...(draft.action === undefined ? {} : { actions: [draft.action] }),
  };
}

const more = (text: string): TextBlock => ({
  type: 'TextBlock',
  text,
  isSubtle: true,
  spacing: 'Small',
  wrap: true,
});

/**
 * Makes the draft one thing smaller, and says whether it could. Whole things only: a string is
 * never cut by bytes, so what is left is always valid text and valid JSON.
 *
 * Items go first, from the end of whichever section shows the most (the later one when two are
 * level), so every section keeps its first items and the reader is told how many are missing.
 * The rest cannot be reached by a card within the port's bounds; it is here so that one outside
 * them still arrives as something.
 */
function shrink(draft: Draft): boolean {
  let longest: Draft['sections'][number] | undefined;
  for (const section of draft.sections) {
    if (section.items.length > 0 && section.items.length >= (longest?.items.length ?? 0)) longest = section;
  }
  if (longest !== undefined) {
    longest.items.pop();
    longest.hidden += 1;
    return true;
  }
  if (draft.head.length > 2) {
    draft.head.pop();
    draft.hiddenLines += 1;
    return true;
  }
  if (draft.sections.pop() !== undefined) return true;
  if (draft.facts.pop() !== undefined) return true;
  if (draft.action !== undefined) {
    draft.action = undefined;
    return true;
  }
  if (draft.head.length > 1) {
    draft.head.pop();
    draft.hiddenLines += 1;
    return true;
  }
  return false;
}

function wrap(content: AdaptiveCard): TeamsPayload {
  return {
    type: 'message',
    attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content }],
  };
}

const encoder = new TextEncoder();
const bytes = (payload: TeamsPayload): number => encoder.encode(JSON.stringify(payload)).length;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
