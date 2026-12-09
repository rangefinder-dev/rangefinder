import { expect, test } from 'vitest';
import {
  accessibilityAdvice,
  exampleMentionsAssistiveTools,
  NO_ACCESSIBILITY_LEVEL,
  namesAccessibilityLevel,
} from './accessibility.js';

test('guidance that names a WCAG level names an accessibility level', () => {
  expect(namesAccessibilityLevel('All screens meet WCAG 2.2 AA.')).toBe(true);
  expect(namesAccessibilityLevel('Work to WCAG 2.1 level AAA where we can')).toBe(true);
  expect(namesAccessibilityLevel('Web Content Accessibility Guidelines 2.2, level AA')).toBe(true);
  expect(namesAccessibilityLevel('conform to WCAG 2.2 Level A at least')).toBe(true);
});

test('guidance that only mentions accessibility, or WCAG without a level, names none', () => {
  expect(namesAccessibilityLevel('We care about accessibility.')).toBe(false);
  expect(namesAccessibilityLevel('See WCAG for details.')).toBe(false);
  expect(namesAccessibilityLevel('WCAG is a standard, and a good one')).toBe(false);
  expect(namesAccessibilityLevel('')).toBe(false);
});

test('a level on another line than WCAG is not read as its level', () => {
  expect(namesAccessibilityLevel('Follow WCAG\n\nA team of three owns this.')).toBe(false);
});

test('an example mentions assistive tools by the plain names people use', () => {
  const said = (text: string) =>
    exampleMentionsAssistiveTools({ title: '', given: text, when: '', then: '' });
  expect(said('a person using a screen reader')).toBe(true);
  expect(said('a person who uses only the keyboard')).toBe(true);
  expect(said('VoiceOver reads the error')).toBe(true);
  expect(said('a person with a policy')).toBe(false);
  const inThen = exampleMentionsAssistiveTools({
    title: '',
    given: 'x',
    when: 'y',
    then: 'NVDA announces it',
  });
  expect(inThen).toBe(true);
});

test('advice: a linked design and no example mentioning assistive tools gets one line, and no design gets none', () => {
  const plain = { title: '', given: 'a policy holder', when: 'they claim', then: 'it is queued' };
  expect(accessibilityAdvice({ designLinked: true, examples: [plain] })).toHaveLength(1);
  expect(accessibilityAdvice({ designLinked: true, examples: [plain] })[0]).toContain('assistive');
  expect(accessibilityAdvice({ designLinked: false, examples: [plain] })).toEqual([]);
  expect(
    accessibilityAdvice({
      designLinked: true,
      examples: [plain, { ...plain, given: 'someone using a screen reader' }],
    }),
  ).toEqual([]);
});

test('the words about a missing level say what to do and are one line', () => {
  expect(NO_ACCESSIBILITY_LEVEL).toContain('WCAG');
  expect(NO_ACCESSIBILITY_LEVEL).not.toMatch(/[\n—]/);
});
