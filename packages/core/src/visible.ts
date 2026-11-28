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
