import { describe, expect, test } from 'vitest';
import {
  BlockerSchema,
  FeatureSchema,
  IntentBlockSchema,
  isLinkUrl,
  LinkUrlSchema,
  MAX_GROUPED_FROM,
  MAX_INTENT_BLOCK_TEXT,
  MAX_INTENT_BLOCKS,
  MAX_INTENT_BLOCKS_TEXT,
  MAX_INTENT_ITEM_TEXT,
  MAX_INTENT_LIST_ITEMS,
  SliceSchema,
  TaskSchema,
} from './slice.js';
import { StageSchema } from './stage.js';

test('a slice with no examples and no feature is valid', () => {
  const s = SliceSchema.parse({
    key: 'S-1',
    title: 't',
    featureKey: null,
    stage: 'ready',
    intent: '',
    examples: [],
    owningTeam: null,
    updatedAt: '2026-11-22T00:00:00.000Z',
  });
  expect(s.examples).toEqual([]);
});
test('an unknown stage is rejected', () => {
  expect(() => StageSchema.parse('in dev')).toThrow();
});
test('updatedAt must be an ISO date-time', () => {
  expect(() =>
    SliceSchema.parse({
      key: 'S-1',
      title: 't',
      featureKey: null,
      stage: 'ready',
      intent: '',
      examples: [],
      owningTeam: null,
      updatedAt: 'yesterday',
    }),
  ).toThrow();
});

const slice = {
  key: 'S-1',
  title: 't',
  featureKey: null,
  stage: 'ready',
  intent: '',
  examples: [],
  owningTeam: null,
  updatedAt: null,
};
const task = { key: 'T-1', sliceKey: 'S-1', title: 't', stage: 'ready', repo: null };

test('a slice or task given without blockers has none', () => {
  expect(SliceSchema.parse(slice).blockers).toEqual([]);
  expect(TaskSchema.parse(task).blockers).toEqual([]);
});
test('a blocker is a ticket and a title, or a title alone', () => {
  const blockers = [
    { key: 'PLAT-88', title: 'Signing certificate' },
    { key: null, title: 'Flagged' },
  ];
  const kept = blockers.map((blocker) => ({ ...blocker, url: null }));
  expect(SliceSchema.parse({ ...slice, blockers }).blockers).toEqual(kept);
  expect(TaskSchema.parse({ ...task, blockers }).blockers).toEqual(kept);
  expect(() => BlockerSchema.parse({ key: '', title: 't' })).toThrow();
  expect(() => BlockerSchema.parse({ title: 't' })).toThrow();
});
test('blockers are bounded in number and in length', () => {
  const one = { key: 'B-1', title: 't' };
  expect(SliceSchema.parse({ ...slice, blockers: Array(20).fill(one) }).blockers).toHaveLength(20);
  expect(() => SliceSchema.parse({ ...slice, blockers: Array(21).fill(one) })).toThrow();
  expect(() => TaskSchema.parse({ ...task, blockers: Array(21).fill(one) })).toThrow();
  expect(BlockerSchema.parse({ key: null, title: 'x'.repeat(200) }).title).toHaveLength(200);
  expect(() => BlockerSchema.parse({ key: null, title: 'x'.repeat(201) })).toThrow();
});

describe('links out', () => {
  test('a slice, task, feature or blocker given without a url has none', () => {
    expect(SliceSchema.parse(slice).url).toBeNull();
    expect(TaskSchema.parse(task).url).toBeNull();
    expect(FeatureSchema.parse({ key: 'F-1', title: 't' }).url).toBeNull();
    expect(BlockerSchema.parse({ key: 'B-1', title: 't' }).url).toBeNull();
  });
  test('an absolute https address is kept', () => {
    const url = 'https://example.atlassian.net/browse/S-1';
    expect(SliceSchema.parse({ ...slice, url }).url).toBe(url);
    expect(TaskSchema.parse({ ...task, url }).url).toBe(url);
    expect(FeatureSchema.parse({ key: 'F-1', title: 't', url }).url).toBe(url);
    expect(BlockerSchema.parse({ key: 'B-1', title: 't', url }).url).toBe(url);
  });
  test.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://example.com/browse/S-1',
    '//example.com/browse/S-1',
    '/browse/S-1',
    'browse/S-1',
    'https:example.com',
    'https:/example.com',
    'https://',
    'https://user:secret@example.com/',
    ' https://example.com/',
    'https://example.com/\n',
    'https://exa mple.com/',
    'https://example.com/\u0000',
    '',
    `https://example.com/${'a'.repeat(3000)}`,
  ])('%j never reaches an href', (url) => {
    expect(LinkUrlSchema.safeParse(url).success).toBe(false);
    expect(SliceSchema.safeParse({ ...slice, url }).success).toBe(false);
    expect(TaskSchema.safeParse({ ...task, url }).success).toBe(false);
    expect(FeatureSchema.safeParse({ key: 'F-1', title: 't', url }).success).toBe(false);
    expect(BlockerSchema.safeParse({ key: 'B-1', title: 't', url }).success).toBe(false);
  });
});

describe('the intent in blocks', () => {
  const blocks = [
    { type: 'heading', level: 2, text: 'Why' },
    { type: 'paragraph', text: 'One\nTwo' },
    {
      type: 'list',
      ordered: false,
      items: [
        { text: 'a', depth: 0 },
        { text: 'b', depth: 1 },
      ],
    },
    { type: 'code', text: 'x = 1' },
    { type: 'quote', text: 'said' },
    { type: 'rule' },
  ];
  test('a slice given without blocks has none', () => {
    expect(SliceSchema.parse(slice).intentBlocks).toEqual([]);
  });
  test('every kind of block is kept as given', () => {
    expect(SliceSchema.parse({ ...slice, intentBlocks: blocks }).intentBlocks).toEqual(blocks);
  });
  test('a block carries text and nothing else', () => {
    const bad = [
      { type: 'html', text: '<b>x</b>' },
      { type: 'paragraph', text: 'x', href: 'https://example.com' },
      { type: 'paragraph', text: 'x', marks: [{ type: 'strong' }] },
      { type: 'heading', level: 0, text: 'x' },
      { type: 'heading', level: 7, text: 'x' },
      { type: 'heading', level: 1.5, text: 'x' },
      { type: 'list', ordered: false, items: [{ text: 'x', depth: 6 }] },
      { type: 'list', ordered: false, items: [{ text: 'x', depth: -1 }] },
      { type: 'list', ordered: 'yes', items: [] },
      { type: 'rule', text: 'x' },
    ];
    for (const block of bad) expect(IntentBlockSchema.safeParse(block).success).toBe(false);
  });
  test('the sizes are bounded', () => {
    const para = { type: 'paragraph', text: 'x' };
    const ok = Array.from({ length: MAX_INTENT_BLOCKS }, () => para);
    expect(SliceSchema.safeParse({ ...slice, intentBlocks: ok }).success).toBe(true);
    expect(SliceSchema.safeParse({ ...slice, intentBlocks: [...ok, para] }).success).toBe(false);

    const item = { text: 'x', depth: 0 };
    const items = Array.from({ length: MAX_INTENT_LIST_ITEMS }, () => item);
    expect(IntentBlockSchema.safeParse({ type: 'list', ordered: true, items }).success).toBe(true);
    expect(
      IntentBlockSchema.safeParse({ type: 'list', ordered: true, items: [...items, item] }).success,
    ).toBe(false);

    expect(
      IntentBlockSchema.safeParse({ type: 'paragraph', text: 'x'.repeat(MAX_INTENT_BLOCK_TEXT) }).success,
    ).toBe(true);
    expect(
      IntentBlockSchema.safeParse({ type: 'paragraph', text: 'x'.repeat(MAX_INTENT_BLOCK_TEXT + 1) }).success,
    ).toBe(false);
    expect(
      IntentBlockSchema.safeParse({
        type: 'list',
        ordered: false,
        items: [{ text: 'x'.repeat(MAX_INTENT_ITEM_TEXT + 1), depth: 0 }],
      }).success,
    ).toBe(false);
  });
  test('the whole is bounded too', () => {
    const big = { type: 'paragraph', text: 'x'.repeat(MAX_INTENT_BLOCK_TEXT) };
    const count = Math.floor(MAX_INTENT_BLOCKS_TEXT / MAX_INTENT_BLOCK_TEXT);
    const full = Array.from({ length: count }, () => big);
    expect(SliceSchema.safeParse({ ...slice, intentBlocks: full }).success).toBe(true);
    expect(
      SliceSchema.safeParse({ ...slice, intentBlocks: [...full, { type: 'paragraph', text: 'x' }] }).success,
    ).toBe(false);
  });
});

test('an address is a link only when the host a person reads is the host it goes to', () => {
  for (const good of [
    'https://example.com/a?b=1#c',
    'https://sub.example.com:8443/x',
    'https://xn--pple-43d.com/',
  ]) {
    expect(isLinkUrl(good)).toBe(true);
  }
  for (const bad of [
    'https://good.example∕login.evil.example/x', // a look-alike slash: really a host under evil.example
    'https://аpple.com/login', // a Cyrillic letter in the host
    'https://good。example/',
    'https://good.exa​mple/',
    'https://@evil.example/x',
    'https://:@evil.example/x',
    'https://good.example\\@evil.example/x',
    'https://evil.example/‮moc.elpmaxe.doog', // a direction override, anywhere in it
    `https://${'a'.repeat(80)}.example/`, // a host too long to be shown whole
  ]) {
    expect(isLinkUrl(bad)).toBe(false);
  }
});

describe('a slice shown from several stories', () => {
  test('is not grouped unless it says so', () => {
    expect(SliceSchema.parse(slice).grouped).toBeNull();
  });

  test('names the stories it was made from, a bounded number of them', () => {
    expect(SliceSchema.parse({ ...slice, grouped: { from: ['CLAIM-1', 'CLAIM-2'] } }).grouped).toEqual({
      from: ['CLAIM-1', 'CLAIM-2'],
    });
    expect(SliceSchema.safeParse({ ...slice, grouped: { from: [] } }).success).toBe(false);
    expect(SliceSchema.safeParse({ ...slice, grouped: { from: [''] } }).success).toBe(false);
    const many = Array.from({ length: MAX_GROUPED_FROM + 1 }, (_, i) => `CLAIM-${i + 1}`);
    expect(SliceSchema.safeParse({ ...slice, grouped: { from: many.slice(1) } }).success).toBe(true);
    expect(SliceSchema.safeParse({ ...slice, grouped: { from: many } }).success).toBe(false);
  });
});
