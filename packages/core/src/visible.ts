/**
 * What nobody can see: white space, control and format characters, everything Unicode says is
 * ignorable by default (the Hangul fillers, variation selectors, the combining grapheme joiner,
 * tags), the Braille blank, which is a letter that draws nothing, and combining marks, which
 * draw nothing with no letter to sit on (with a letter, the letter is what is seen).
 */
const NOT_VISIBLE = /[\s\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\u2800]+/gu;

/**
 * Whether a text has at least one character a person can see. The one test for every place a
 * person's reason is required: a gate comment, why no design is needed, the why of a position
 * or of a specification line, the reason of a decision, why no reviewer is named. Nothing else
 * is asked of a reason, and nothing else is meant to be.
 */
export function hasVisibleCharacter(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.replace(NOT_VISIBLE, '') !== '';
}

/** The text with the space around it gone, or nothing at all when none of it can be seen. */
export function visibleOrBlank(text: string | null | undefined): string {
  return hasVisibleCharacter(text) ? (text as string).trim() : '';
}

/**
 * Text with the characters that hide or reorder what is read taken out: zero-width and direction
 * marks (U+200B to U+200F), bidirectional embeddings and overrides (U+202A to U+202E), isolates
 * (U+2066 to U+2069), the line and paragraph separators, and every control character (C0 and C1)
 * except a line break and a tab. For words a person saves and anything printed that a model or
 * a person pasted, where a reordering character can make a line say something else.
 */
export function withoutHiddenCharacters(text: string): string {
  return text.replace(/(?![\n\t])[\p{Cc}\p{Zl}\p{Zp}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '');
}
