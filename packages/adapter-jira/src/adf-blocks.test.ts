import {
  IntentBlocksSchema,
  MAX_INTENT_BLOCK_TEXT,
  MAX_INTENT_BLOCKS,
  MAX_INTENT_BLOCKS_TEXT,
  MAX_INTENT_ITEM_TEXT,
  MAX_INTENT_LIST_ITEMS,
} from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { adfToBlocks } from './adf-blocks.js';

const t = (text: string, marks?: unknown) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({
  type: 'paragraph',
  content: content.map((c) => (typeof c === 'string' ? t(c) : c)),
});
const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content });
const li = (...content: unknown[]) => ({ type: 'listItem', content });
const ul = (...content: unknown[]) => ({ type: 'bulletList', content });
const ol = (...content: unknown[]) => ({ type: 'orderedList', content });

/** Whatever goes in, what comes out must fit the schema the rest of the system holds it to. */
function blocksOf(value: unknown) {
  const blocks = adfToBlocks(value);
  expect(IntentBlocksSchema.safeParse(blocks).success).toBe(true);
  return blocks;
}

describe('adfToBlocks', () => {
  test('headings keep their level and paragraphs their words', () => {
    expect(
      blocksOf(
        doc({ type: 'heading', attrs: { level: 2 }, content: [t('Why')] }, p('One ', 'and more'), {
          type: 'heading',
          attrs: { level: 6 },
          content: [t('Small')],
        }),
      ),
    ).toEqual([
      { type: 'heading', level: 2, text: 'Why' },
      { type: 'paragraph', text: 'One and more' },
      { type: 'heading', level: 6, text: 'Small' },
    ]);
  });

  test('a heading level that makes no sense is brought into range', () => {
    const heading = (level: unknown) => ({ type: 'heading', attrs: { level }, content: [t('H')] });
    expect(
      blocksOf(
        doc(heading(0), heading(99), heading('2'), heading(2.5), { type: 'heading', content: [t('H')] }),
      ),
    ).toEqual([
      { type: 'heading', level: 1, text: 'H' },
      { type: 'heading', level: 6, text: 'H' },
      { type: 'heading', level: 1, text: 'H' },
      { type: 'heading', level: 1, text: 'H' },
      { type: 'heading', level: 1, text: 'H' },
    ]);
  });

  test('a hard break inside a paragraph stays a line break in its text', () => {
    expect(blocksOf(doc(p('Line one', { type: 'hardBreak' }, 'Line two')))).toEqual([
      { type: 'paragraph', text: 'Line one\nLine two' },
    ]);
  });

  test('empty paragraphs are left out', () => {
    expect(blocksOf(doc(p('a'), p(), p('  '), p('b')))).toEqual([
      { type: 'paragraph', text: 'a' },
      { type: 'paragraph', text: 'b' },
    ]);
  });

  test('nested bullet lists are one list, each item with its depth', () => {
    expect(blocksOf(doc(ul(li(p('a'), ul(li(p('a1'), ul(li(p('a1x')))), li(p('a2')))), li(p('b')))))).toEqual(
      [
        {
          type: 'list',
          ordered: false,
          items: [
            { text: 'a', depth: 0 },
            { text: 'a1', depth: 1 },
            { text: 'a1x', depth: 2 },
            { text: 'a2', depth: 1 },
            { text: 'b', depth: 0 },
          ],
        },
      ],
    );
  });

  test('numbered lists are ordered, and nest the same way', () => {
    expect(blocksOf(doc(ol(li(p('first'), ol(li(p('inner')))), li(p('second')))))).toEqual([
      {
        type: 'list',
        ordered: true,
        items: [
          { text: 'first', depth: 0 },
          { text: 'inner', depth: 1 },
          { text: 'second', depth: 0 },
        ],
      },
    ]);
  });

  test('a list nested deeper than the limit is held at the limit', () => {
    let inner: unknown = ul(li(p('deepest')));
    for (let i = 0; i < 9; i += 1) inner = ul(li(p(`level ${i}`), inner));
    const [list] = blocksOf(doc(inner));
    expect(list?.type).toBe('list');
    if (list?.type !== 'list') return;
    expect(list.items).toHaveLength(10);
    expect(Math.max(...list.items.map((item) => item.depth))).toBe(5);
    expect(list.items.at(-1)).toEqual({ text: 'deepest', depth: 5 });
  });

  test('an item of several paragraphs keeps them as lines; task lists read as bullets', () => {
    expect(
      blocksOf(
        doc(ul(li(p('one'), p('two'))), {
          type: 'taskList',
          content: [{ type: 'taskItem', attrs: { state: 'TODO' }, content: [t('do it')] }],
        }),
      ),
    ).toEqual([
      { type: 'list', ordered: false, items: [{ text: 'one\ntwo', depth: 0 }] },
      { type: 'list', ordered: false, items: [{ text: 'do it', depth: 0 }] },
    ]);
  });

  test('a code block keeps its lines and its indentation', () => {
    expect(
      blocksOf(doc({ type: 'codeBlock', attrs: { language: 'ts' }, content: [t('if (x) {\n  y();\n}')] })),
    ).toEqual([{ type: 'code', text: 'if (x) {\n  y();\n}' }]);
  });

  test('a quote is its paragraphs, a line each', () => {
    expect(blocksOf(doc({ type: 'blockquote', content: [p('said'), p('and again')] }))).toEqual([
      { type: 'quote', text: 'said\nand again' },
    ]);
  });

  test('a rule is a rule', () => {
    expect(blocksOf(doc(p('a'), { type: 'rule' }, p('b')))).toEqual([
      { type: 'paragraph', text: 'a' },
      { type: 'rule' },
      { type: 'paragraph', text: 'b' },
    ]);
  });

  test('a table is one paragraph per row, the cells joined by a bar', () => {
    const cell = (type: string, ...content: unknown[]) => ({ type, content });
    const row = (...content: unknown[]) => ({ type: 'tableRow', content });
    expect(
      blocksOf(
        doc({
          type: 'table',
          content: [
            row(cell('tableHeader', p('Name')), cell('tableHeader', p('Limit'))),
            row(cell('tableCell', p('Phone')), cell('tableCell', p('500'), p('per claim'))),
            row(cell('tableCell'), cell('tableCell', p('x'))),
          ],
        }),
      ),
    ).toEqual([
      { type: 'paragraph', text: 'Name | Limit' },
      { type: 'paragraph', text: 'Phone | 500 per claim' },
      { type: 'paragraph', text: ' | x' },
    ]);
  });

  test('panels and expands contribute what is inside them', () => {
    expect(
      blocksOf(
        doc(
          { type: 'panel', attrs: { panelType: 'info' }, content: [p('note'), ul(li(p('item')))] },
          { type: 'expand', attrs: { title: 'More' }, content: [p('hidden')] },
        ),
      ),
    ).toEqual([
      { type: 'paragraph', text: 'note' },
      { type: 'list', ordered: false, items: [{ text: 'item', depth: 0 }] },
      { type: 'paragraph', text: 'hidden' },
    ]);
  });

  test('mentions, emoji, status lozenges, dates and cards become their text', () => {
    expect(
      blocksOf(
        doc(
          p(
            { type: 'mention', attrs: { id: '1', text: '@Sam' } },
            ' ',
            { type: 'emoji', attrs: { shortName: ':ok:' } },
            ' ',
            { type: 'status', attrs: { text: 'DONE', color: 'green' } },
            ' ',
            { type: 'date', attrs: { timestamp: '1763683200000' } },
            ' ',
            { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
          ),
        ),
      ),
    ).toEqual([{ type: 'paragraph', text: '@Sam :ok: DONE 2025-11-21 https://example.com/x' }]);
  });

  test('marks and links are dropped: only the words come through', () => {
    const blocks = blocksOf(
      doc(
        p(
          t('bold', [{ type: 'strong' }]),
          ' ',
          t('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
        ),
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'abc', type: 'file' } }] },
      ),
    );
    expect(blocks).toEqual([{ type: 'paragraph', text: 'bold click' }]);
    expect(JSON.stringify(blocks)).not.toContain('javascript');
  });

  test('a node of a kind it does not know contributes its text, never nothing', () => {
    expect(
      blocksOf(
        doc(
          { type: 'somethingNew', content: [t('there')] },
          { type: 'wrapperNew', content: [p('inside'), { type: 'leafNew', text: 'leaf words' }] },
          p('before ', { type: 'inlineNew', attrs: { text: 'labelled' } }, ' after'),
          { type: 'expand', content: [t('bare words')] },
          { content: [p('no type at all')] },
        ),
      ),
    ).toEqual([
      { type: 'paragraph', text: 'there' },
      { type: 'paragraph', text: 'inside' },
      { type: 'paragraph', text: 'leaf words' },
      { type: 'paragraph', text: 'before labelled after' },
      { type: 'paragraph', text: 'bare words' },
      { type: 'paragraph', text: 'no type at all' },
    ]);
  });

  test('a plain string is paragraphs split on blank lines', () => {
    expect(blocksOf('One\r\nstill one\r\n\r\n\r\nTwo')).toEqual([
      { type: 'paragraph', text: 'One\nstill one' },
      { type: 'paragraph', text: 'Two' },
    ]);
  });

  test('nothing, or junk, gives no blocks and does not throw', () => {
    for (const value of [null, undefined, 42, true, [], {}, { nonsense: true }, '', '   \n ', () => 1]) {
      expect(blocksOf(value)).toEqual([]);
    }
  });

  describe('hostile input', () => {
    test('entries of the wrong type are passed over', () => {
      expect(
        blocksOf({
          type: 'doc',
          content: [
            null,
            3,
            'x',
            [p('in an array')],
            { type: 'paragraph', content: 'not a list' },
            { type: 'paragraph', content: [{ type: 'text', text: 42 }, { type: 'text' }, null] },
            { type: 'heading', attrs: 'nope', content: [t('H')] },
            { type: 'bulletList', content: [p('not an item'), 7, li()] },
            { type: 42, content: [p('typed by number')] },
            { type: 'mention', attrs: { text: { toString: () => 'x' } } },
            { type: 'date', attrs: { timestamp: 'never' } },
            { type: 'date', attrs: { timestamp: '9'.repeat(40) } },
            p('ok'),
          ],
        }),
      ).toEqual([
        { type: 'heading', level: 1, text: 'H' },
        { type: 'list', ordered: false, items: [{ text: 'not an item', depth: 0 }] },
        { type: 'paragraph', text: 'typed by number' },
        { type: 'paragraph', text: 'ok' },
      ]);
    });

    test('nesting far too deep is cut off without overflowing the stack', () => {
      for (const type of ['listItem', 'bulletList', 'panel', 'blockquote', 'paragraph', 'tableRow', 'new']) {
        const root = { type: 'doc', content: [] as unknown[] };
        let node = root;
        for (let i = 0; i < 50_000; i += 1) {
          const child = { type, content: [] as unknown[] };
          node.content.push(child);
          node = child;
        }
        node.content.push(t('too deep to matter'));
        expect(JSON.stringify(blocksOf(root))).not.toContain('too deep');
      }
    });

    test('a huge number of blocks is cut to the limit, and says so', () => {
      const blocks = blocksOf(doc(...Array.from({ length: 100_000 }, (_, i) => p(`para ${i}`))));
      expect(blocks).toHaveLength(MAX_INTENT_BLOCKS);
      expect(blocks[0]).toEqual({ type: 'paragraph', text: 'para 0' });
      expect(blocks.at(-1)).toEqual({ type: 'paragraph', text: '…' });
    });

    test('a huge list is cut to the limit, and says so', () => {
      const [list, after] = blocksOf(
        doc(ul(...Array.from({ length: 100_000 }, (_, i) => li(p(`item ${i}`)))), p('after')),
      );
      expect(list?.type === 'list' && list.items).toHaveLength(MAX_INTENT_LIST_ITEMS);
      expect(list?.type === 'list' && list.items.at(-1)).toEqual({ text: '…', depth: 0 });
      expect(after).toEqual({ type: 'paragraph', text: 'after' });
    });

    test('a huge array of bare text does not hang', () => {
      const started = Date.now();
      // Built without spreading: half a million arguments is more than a call can take.
      const content = Array.from({ length: 500_000 }, () => t('word '));
      const blocks = blocksOf(doc({ type: 'paragraph', content }));
      expect(blocks).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(2000);
    });

    test('text that is too long is cut and marked with an ellipsis', () => {
      const long = 'x'.repeat(1_000_000);
      const blocks = blocksOf(
        doc(p(long), { type: 'codeBlock', content: [t(long)] }, ul(li(p(long))), {
          type: 'heading',
          attrs: { level: 1 },
          content: [t(long)],
        }),
      );
      const [para, code, list, heading] = blocks;
      expect(para).toEqual({ type: 'paragraph', text: `${'x'.repeat(MAX_INTENT_BLOCK_TEXT - 1)}…` });
      expect(code).toEqual({ type: 'code', text: `${'x'.repeat(MAX_INTENT_BLOCK_TEXT - 1)}…` });
      expect(list).toEqual({
        type: 'list',
        ordered: false,
        items: [{ text: `${'x'.repeat(MAX_INTENT_ITEM_TEXT - 1)}…`, depth: 0 }],
      });
      expect(heading?.type === 'heading' && heading.text.length).toBe(MAX_INTENT_BLOCK_TEXT);
    });

    test('a cut never leaves half of a character behind', () => {
      const [para] = blocksOf(doc(p('😀'.repeat(MAX_INTENT_BLOCK_TEXT))));
      const text = para?.type === 'paragraph' ? para.text : '';
      expect(text.length).toBeLessThanOrEqual(MAX_INTENT_BLOCK_TEXT);
      expect(text.endsWith('😀…')).toBe(true);
      expect(text.isWellFormed()).toBe(true);
    });

    test('the whole is bounded, and what is left out is marked', () => {
      const big = 'y'.repeat(MAX_INTENT_BLOCK_TEXT);
      const blocks = blocksOf(doc(...Array.from({ length: 150 }, () => p(big))));
      const total = blocks.reduce(
        (sum, block) => sum + (block.type === 'paragraph' ? block.text.length : 0),
        0,
      );
      expect(total).toBeLessThanOrEqual(MAX_INTENT_BLOCKS_TEXT);
      expect(blocks.length).toBeLessThan(150);
      const last = blocks.at(-1);
      expect(last?.type === 'paragraph' && last.text.endsWith('…')).toBe(true);
    });
  });
});

describe('where a link goes', () => {
  const link = (href: unknown) => [{ type: 'link', attrs: { href } }];
  const textOf = (value: unknown) => blocksOf(value).map((b) => ('text' in b ? b.text : b.type));

  test('a link with a label keeps its address beside the label', () => {
    expect(
      textOf(doc(p('See ', t('the design doc', link('https://example.com/design')), ' first.'))),
    ).toEqual(['See the design doc (https://example.com/design) first.']);
  });

  test('a link whose text is its address is written once', () => {
    expect(
      textOf(doc(p('See ', t('https://example.com/design', link('https://example.com/design'))))),
    ).toEqual(['See https://example.com/design']);
    // The address already in the words is not said again either.
    expect(textOf(doc(p(t('at https://example.com/a now', link('https://example.com/a')))))).toEqual([
      'at https://example.com/a now',
    ]);
  });

  test.each([
    'javascript:alert(1)',
    'http://example.com/plain',
    'data:text/html,x',
    '/browse/CLAIM-1',
    'https://user:secret@example.com/',
    `https://example.com/${'a'.repeat(3000)}`,
    '',
    7,
    null,
    { href: 'https://example.com/' },
  ])('an address that may not be a link is dropped and the label kept: %j', (href) => {
    expect(textOf(doc(p(t('click', link(href)), ' here')))).toEqual(['click here']);
  });

  test('a link is found among other marks, and strange marks are passed over', () => {
    const marks = [{ type: 'strong' }, null, 'link', { type: 'link' }, ...link('https://example.com/x')];
    expect(textOf(doc(p(t('bold link', marks))))).toEqual(['bold link (https://example.com/x)']);
    expect(textOf(doc(p(t('odd', 'link'), t(' marks', { type: 'link' }))))).toEqual(['odd marks']);
  });

  test('a link written in several pieces gives its address once, after the last piece', () => {
    const href = 'https://example.com/design';
    expect(
      textOf(
        doc(
          p(
            t('the ', link(href)),
            t('design', [{ type: 'strong' }, ...link(href)]),
            t(' doc', link(href)),
            ' and ',
            t('another', link('https://example.com/other')),
          ),
        ),
      ),
    ).toEqual(['the design doc (https://example.com/design) and another (https://example.com/other)']);
    // In pieces that together are the address, it is still written once.
    expect(textOf(doc(p(t('https://example.com/', link(href)), t('design', link(href)))))).toEqual([href]);
  });

  test('links keep their address in headings, list items, quotes and table cells', () => {
    const a = t('doc', link('https://example.com/a'));
    expect(
      blocksOf(
        doc(
          { type: 'heading', attrs: { level: 2 }, content: [a] },
          ul(li(p(a))),
          { type: 'blockquote', content: [p(a)] },
          {
            type: 'table',
            content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(a)] }] }],
          },
        ),
      ),
    ).toEqual([
      { type: 'heading', level: 2, text: 'doc (https://example.com/a)' },
      { type: 'list', ordered: false, items: [{ text: 'doc (https://example.com/a)', depth: 0 }] },
      { type: 'quote', text: 'doc (https://example.com/a)' },
      { type: 'paragraph', text: 'doc (https://example.com/a)' },
    ]);
  });

  test('cards give their address when it may be a link, and nothing otherwise', () => {
    for (const type of ['inlineCard', 'blockCard', 'embedCard']) {
      expect(textOf(doc(p('see ', { type, attrs: { url: 'https://example.com/card' } })))).toEqual([
        'see https://example.com/card',
      ]);
      for (const url of ['javascript:alert(1)', 'https://u:p@example.com/', 5, null]) {
        expect(textOf(doc(p('see ', { type, attrs: { url } }, 'this')))).toEqual(['see this']);
      }
    }
    // A plain http address is kept as words; the page never makes a link of it.
    expect(textOf(doc(p('see ', { type: 'inlineCard', attrs: { url: 'http://example.com/x' } })))).toEqual([
      'see http://example.com/x',
    ]);
    // A card can sit among the blocks, not only inside a line.
    expect(textOf(doc({ type: 'blockCard', attrs: { url: 'https://example.com/block' } }))).toEqual([
      'https://example.com/block',
    ]);
  });

  test('a great many links, or marks, stay within every bound', () => {
    const many = Array.from({ length: 5_000 }, (_, n) => t(`l${n}`, link(`https://example.com/${n}`)));
    const marks = Array.from({ length: 100_000 }, () => ({ type: 'strong' }));
    const started = performance.now();
    const blocks = blocksOf(doc(p(...many), p(t('heavy', [...marks, ...link('https://example.com/late')]))));
    expect(performance.now() - started).toBeLessThan(1_000);
    const first = blocks[0];
    expect(first?.type === 'paragraph' && first.text.length <= MAX_INTENT_BLOCK_TEXT).toBe(true);
    // Marks are looked at only so far: a link hidden behind a hundred thousand others is not found.
    expect(blocks[1]).toEqual({ type: 'paragraph', text: 'heavy' });
  });
});
