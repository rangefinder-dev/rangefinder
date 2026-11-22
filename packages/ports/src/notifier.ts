import { z } from 'zod';

/**
 * The bounds of a card. They are small on purpose: a card is a summary to be read in a chat channel,
 * and every chat tool refuses a message that is too large. A notifier may rely on them only for a
 * card that has been through `NotifierCardSchema`; one handed over as a plain object must be clamped.
 */
export const NOTIFIER_CARD_LIMITS = {
  title: 200,
  headline: 500,
  facts: 10,
  factLabel: 60,
  factValue: 200,
  sections: 6,
  sectionTitle: 100,
  items: 10,
  itemText: 300,
  linkText: 100,
  url: 2_000,
} as const;

/**
 * An address a reader may be sent to. Only https, and with no user name or password in it: a link
 * in a team's channel is clicked on trust, so nothing else is allowed through.
 */
const HttpsUrlSchema = z
  .string()
  .max(NOTIFIER_CARD_LIMITS.url)
  .refine(isHttpsUrl, 'must be an https URL with no credentials in it');

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

const text = (max: number) => z.string().min(1).max(max);

/** The same message with its structure kept, for destinations that can show more than a paragraph. */
export const NotifierCardSchema = z.strictObject({
  /** What this is, such as "Walk the board". */
  title: text(NOTIFIER_CARD_LIMITS.title),
  /** The one sentence that matters most. */
  headline: text(NOTIFIER_CARD_LIMITS.headline),
  /** Short label and value pairs, such as the board's columns and their counts. */
  facts: z
    .array(
      z.strictObject({
        label: text(NOTIFIER_CARD_LIMITS.factLabel),
        value: text(NOTIFIER_CARD_LIMITS.factValue),
      }),
    )
    .max(NOTIFIER_CARD_LIMITS.facts),
  /** Short lists. An item may link to the thing it names. */
  sections: z
    .array(
      z.strictObject({
        title: text(NOTIFIER_CARD_LIMITS.sectionTitle),
        items: z
          .array(
            z.strictObject({ text: text(NOTIFIER_CARD_LIMITS.itemText), url: HttpsUrlSchema.optional() }),
          )
          .max(NOTIFIER_CARD_LIMITS.items),
      }),
    )
    .max(NOTIFIER_CARD_LIMITS.sections),
  /** One button, such as "Open the board". */
  link: z.strictObject({ text: text(NOTIFIER_CARD_LIMITS.linkText), url: HttpsUrlSchema }).optional(),
});
export type NotifierCard = z.infer<typeof NotifierCardSchema>;

export interface NotifierMessage {
  /** The message as plain text. Always present, so every destination has something it can show. */
  text: string;
  /** The same message in Markdown, for destinations that render it. */
  markdown?: string;
  /**
   * The same message as a structured card. A notifier that can show structure may use it; one that
   * cannot ignores it and sends the text, so `text` must still say everything that matters.
   */
  card?: NotifierCard;
}

/**
 * Somewhere a short message can be posted for a team to read, such as a chat channel.
 * Rejects with PortUnavailableError('notifier') when the message could not be handed over.
 */
export interface Notifier {
  send(message: NotifierMessage): Promise<void>;
}
