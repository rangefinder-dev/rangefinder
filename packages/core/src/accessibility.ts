/**
 * Accessibility, as the book puts it (chapters 7 and 8): it belongs in each slice's design, not in
 * a pre-launch audit. The standing guidance names the level (usually WCAG AA) so that agents work
 * to it, and a slice with a design has one or two examples for people who use the product
 * differently, checked by a person with assistive tools. All of it is advice: no ready condition
 * asks for any of it, because the book does not make it one.
 *
 * Pure rules over text, fixed words and no configured pattern, so a browser can load this.
 */

/** What to say where the standing guidance names no level. One line. */
export const NO_ACCESSIBILITY_LEVEL =
  'The standing guidance names no accessibility level. Name the one to work to (usually WCAG 2.2 AA) in a file under .rangefinder/, so that an agent works to it and a reviewer can hold the work to it.';

/**
 * Whether a text names an accessibility level: WCAG, or its full name, and then A, AA or AAA as a
 * capital word on the same line. "See WCAG for details" names none.
 */
export function namesAccessibilityLevel(text: string): boolean {
  return /(?:\bWCAG\b|Web Content Accessibility Guidelines)[^\n]{0,60}?(?<![A-Za-z0-9])A{1,3}(?![A-Za-z0-9])/.test(
    text,
  );
}

/** The words people use for the tools and ways of working that some people rely on. */
const ASSISTIVE_WORDS = [
  'screen reader',
  'screen-reader',
  'screenreader',
  'voiceover',
  'nvda',
  'jaws',
  'talkback',
  'narrator',
  'screen magnif',
  'zoom to 200',
  'switch access',
  'switch control',
  'voice control',
  'dragon naturally',
  'braille',
  'assistive',
  'keyboard only',
  'keyboard-only',
  'only the keyboard',
  'without a mouse',
  'without using a mouse',
  'tab key',
];

/** Whether any part of an example names an assistive tool or a way of using the product without a mouse or sight. */
export function exampleMentionsAssistiveTools(example: {
  title?: string | undefined;
  given: string;
  when: string;
  then: string;
}): boolean {
  const text = `${example.title ?? ''} ${example.given} ${example.when} ${example.then}`.toLowerCase();
  return ASSISTIVE_WORDS.some((word) => text.includes(word));
}

/**
 * Advice for a slice: where its shape links a design and no example mentions assistive tools,
 * one line saying so. Nothing is held back for it.
 */
export function accessibilityAdvice(input: {
  designLinked: boolean;
  examples: ReadonlyArray<{ title?: string | undefined; given: string; when: string; then: string }>;
}): string[] {
  if (!input.designLinked) return [];
  if (input.examples.some(exampleMentionsAssistiveTools)) return [];
  return [
    'This slice has a design and no example for a person who uses it differently, such as one with a screen reader or only a keyboard. The book asks for one or two, checked by a person with assistive tools, because automated checks find some problems and not most. No ready condition asks for it.',
  ];
}
