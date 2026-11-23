import { describe, expect, test } from 'vitest';
import { intentBlocksOf } from './intent-blocks.js';

const t = (text: string) => ({ type: 'text', text });
const p = (...lines: string[]) => ({
  type: 'paragraph',
  content: lines.flatMap((line, i) => (i === 0 ? [t(line)] : [{ type: 'hardBreak' }, t(line)])),
});
const h = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const ul = (...items: string[]) => ({
  type: 'bulletList',
  content: items.map((item) => ({ type: 'listItem', content: [p(item)] })),
});
const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });

describe('intentBlocksOf', () => {
  test('a description with no examples is all intent', () => {
    expect(intentBlocksOf('S-1', doc(h(2, 'Why'), p('Because'), ul('a', 'b')))).toEqual([
      { type: 'heading', level: 2, text: 'Why' },
      { type: 'paragraph', text: 'Because' },
      {
        type: 'list',
        ordered: false,
        items: [
          { text: 'a', depth: 0 },
          { text: 'b', depth: 0 },
        ],
      },
    ]);
  });

  test('the examples are left to the examples section, with the heading that introduced them', () => {
    expect(
      intentBlocksOf(
        'S-1',
        doc(
          p('Because'),
          h(2, 'Examples'),
          p('Scenario: happy'),
          p('Given a'),
          p('When b'),
          p('Then c'),
          p('After'),
        ),
      ),
    ).toEqual([{ type: 'paragraph', text: 'Because' }]);
  });

  test('examples written as a list are left out the same way', () => {
    expect(intentBlocksOf('S-1', doc(p('Because'), ul('Given a', 'When b', 'Then c')))).toEqual([
      { type: 'paragraph', text: 'Because' },
    ]);
  });

  test('a block that holds intent and then an example keeps only the intent', () => {
    expect(intentBlocksOf('S-1', doc(p('Because', 'and so', 'Given a', 'When b', 'Then c')))).toEqual([
      { type: 'paragraph', text: 'Because\nand so' },
    ]);
    expect(intentBlocksOf('S-1', doc(ul('one', 'two', 'Given a', 'When b', 'Then c')))).toEqual([
      {
        type: 'list',
        ordered: false,
        items: [
          { text: 'one', depth: 0 },
          { text: 'two', depth: 0 },
        ],
      },
    ]);
  });

  test('a description that is only examples has no intent blocks', () => {
    expect(intentBlocksOf('S-1', doc(p('Given a', 'When b', 'Then c')))).toEqual([]);
  });

  test('prose that happens to start with Given stays', () => {
    expect(intentBlocksOf('S-1', doc(p('Given the weather, we stay in'), p('So it goes')))).toEqual([
      { type: 'paragraph', text: 'Given the weather, we stay in' },
      { type: 'paragraph', text: 'So it goes' },
    ]);
  });

  test('a heading at the very end stays when nothing was cut', () => {
    expect(intentBlocksOf('S-1', doc(p('Because'), h(2, 'Notes')))).toEqual([
      { type: 'paragraph', text: 'Because' },
      { type: 'heading', level: 2, text: 'Notes' },
    ]);
  });

  test('junk gives no blocks', () => {
    expect(intentBlocksOf('S-1', null)).toEqual([]);
    expect(intentBlocksOf('S-1', 42)).toEqual([]);
  });
});

describe('link addresses and where the examples begin', () => {
  const link = (text: string, href: string) => ({
    type: 'text',
    text,
    marks: [{ type: 'link', attrs: { href } }],
  });
  const para = (...content: unknown[]) => ({ type: 'paragraph', content });

  test('the intent keeps a link address; the examples still begin where they did', () => {
    const description = doc(
      para(t('Because of '), link('the design', 'https://example.com/design'), t('.')),
      para(t('Given '), link('the policy', 'https://example.com/policy')),
      para(t('When b')),
      para(t('Then c')),
    );
    expect(intentBlocksOf('S-1', description)).toEqual([
      { type: 'paragraph', text: 'Because of the design (https://example.com/design).' },
    ]);
  });
});
