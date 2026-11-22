import { expect, test } from 'vitest';
import { adfToText } from './adf.js';

const p = (...text: string[]) => ({
  type: 'paragraph',
  content: text.map((t) => ({ type: 'text', text: t })),
});

test('paragraphs become lines', () => {
  expect(adfToText({ type: 'doc', version: 1, content: [p('One'), p('Two ', 'and more')] })).toBe(
    'One\nTwo and more',
  );
});
test('hard breaks, headings, lists and code blocks keep their line structure', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Scenario' }] },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Given a' }, { type: 'hardBreak' }, { type: 'text', text: 'When b' }],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [p('Then c')] },
          { type: 'listItem', content: [p('And d')] },
        ],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: 'Given x\nWhen y' }] },
    ],
  };
  expect(adfToText(doc)).toBe('Scenario\nGiven a\nWhen b\nThen c\nAnd d\nGiven x\nWhen y');
});
test('mentions, emoji and inline cards contribute their text', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { text: '@Sam' } },
          { type: 'text', text: ' see ' },
          { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
          { type: 'emoji', attrs: { shortName: ':ok:' } },
        ],
      },
    ],
  };
  expect(adfToText(doc)).toBe('@Sam see https://example.com/x:ok:');
});
test('a plain string, null, or junk is handled without throwing', () => {
  expect(adfToText('already text\r\nline two')).toBe('already text\nline two');
  expect(adfToText(null)).toBe('');
  expect(adfToText(undefined)).toBe('');
  expect(adfToText({ nonsense: true })).toBe('');
  expect(adfToText(42)).toBe('');
});

test('blocks of a kind it does not know are still separate lines', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'expand', content: [{ type: 'text', text: 'hi' }] },
      { type: 'somethingNew', content: [{ type: 'text', text: 'there' }] },
    ],
  };
  expect(adfToText(doc)).toBe('hi\nthere');
});
test('an empty paragraph leaves a blank line, so sections stay apart', () => {
  const doc = { type: 'doc', content: [p('Then c'), { type: 'paragraph', content: [] }, p('Notes')] };
  expect(adfToText(doc)).toBe('Then c\n\nNotes');
});
test('entries that are not nodes are skipped, and nesting is bounded', () => {
  expect(adfToText({ type: 'doc', content: [null, 3, 'x', p('ok')] })).toBe('ok');
  let node: { type: string; content: unknown[] } = { type: 'doc', content: [] };
  const root = node;
  for (let i = 0; i < 50000; i += 1) {
    const child = { type: 'listItem', content: [] as unknown[] };
    node.content.push(child);
    node = child;
  }
  expect(adfToText(root)).toBe('');
});
