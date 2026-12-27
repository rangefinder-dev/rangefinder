import { expect, test, vi } from 'vitest';
import { parseUnifiedDiff } from './diff.js';
import {
  FindingSchema,
  MAX_ACTION_CHARS,
  MAX_ANSWER_CHARS,
  MAX_BODY_CHARS,
  MAX_FINDINGS,
  MAX_NITS,
  MAX_TITLE_CHARS,
  type ParseContext,
  parseReviewAnswer,
  rankFindings,
} from './findings.js';
import { GIT_DIFF } from './fixtures/diffs.js';

const context: ParseContext = {
  files: parseUnifiedDiff(GIT_DIFF),
  lenses: ['correctness', 'adversarial', 'intent', 'structure', 'architecture', 'security', 'tests'],
  exampleIds: ['CLAIM-1-E1', 'CLAIM-1-E2'],
  planTaskIds: ['T1', 'T2'],
  marker: 'm4rk3r',
};

const good = {
  risk: 'high',
  layer: 2,
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line: 4,
  title: 'submit throws for every signed-out caller',
  body: 'Callers that pass no user now get an exception. src/claims/submit.ts:4 throws before saving.',
  action: 'Return a refusal the caller can show.',
};
const answer = (...findings: unknown[]) => JSON.stringify({ marker: 'm4rk3r', findings });

function read(text: unknown, over: Partial<ParseContext> = {}) {
  const parsed = parseReviewAnswer(text, { ...context, ...over });
  if (!parsed.ok) throw new Error(`expected an answer: ${parsed.reason}`);
  return parsed;
}

test('a good finding is kept, given an id, and matches the schema', () => {
  const { findings, problems } = read(answer(good));
  expect(findings).toEqual([
    {
      id: 'H1',
      risk: 'high',
      layer: 2,
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      lines: { start: 4, end: 4 },
      title: good.title,
      body: good.body,
      action: good.action,
    },
  ]);
  expect(problems).toEqual([]);
  expect(FindingSchema.safeParse(findings[0]).success).toBe(true);
});

test.each([
  ['bare', answer(good)],
  ['in a code fence', `Here is my review.\n\n\`\`\`json\n${answer(good)}\n\`\`\`\nDone.`],
  ['in prose', `I looked at {the diff} and found: ${answer(good)} That is all.`],
  [
    'in a harness envelope, as a string',
    JSON.stringify({ type: 'result', is_error: false, result: `Review:\n${answer(good)}` }),
  ],
  [
    'in a harness envelope, as an object',
    JSON.stringify({ session: 'x', structured_output: JSON.parse(answer(good)) }),
  ],
  [
    'in content blocks',
    JSON.stringify({
      content: [
        { type: 'text', text: 'thinking {"findings":[]}' },
        { type: 'text', text: answer(good) },
      ],
    }),
  ],
  [
    'as a stream of JSON events',
    [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } }),
      JSON.stringify({ type: 'result', result: answer(good) }),
    ].join('\n'),
  ],
  [
    'after an earlier draft in another fence',
    `\`\`\`json\n{"findings":[]}\n\`\`\`\nOn reflection:\n\`\`\`json\n${answer(good)}\n\`\`\``,
  ],
])('the answer is found %s', (_name, text) => {
  expect(read(text).findings.map((f) => f.title)).toEqual([good.title]);
});

test.each([
  ['nothing', ''],
  ['whitespace', '  \n '],
  ['not text', { findings: [] }],
  ['prose only', 'The change looks fine to me.'],
  ['JSON that is not an answer', '{"result":"ok","items":[1,2,3]}'],
  ['findings that is not a list', '{"findings":"none"}'],
  ['broken JSON', '{"findings":[{"risk":"high"'],
  ['too much output', `${answer(good)}${' '.repeat(MAX_ANSWER_CHARS)}`],
])('%s is not an answer', (_name, text) => {
  expect(parseReviewAnswer(text, context).ok).toBe(false);
});

test('an answer with no findings is a real answer', () => {
  expect(read('{"marker":"m4rk3r","findings":[]}')).toMatchObject({ findings: [], problems: [] });
});

test('findings that point outside the diff are dropped, and the result says so without quoting them', () => {
  const { findings, problems } = read(
    answer(
      { ...good, file: 'src/secrets/SECRET-NAME.ts' },
      { ...good, file: '../../etc/passwd', line: 1 },
      { ...good, line: 999 },
      { ...good, line: 0 },
      { ...good, line: 4.5 },
      { ...good, line: '4' },
      { ...good, line: 3, endLine: 2 },
      { ...good, line: 4, endLine: 23 },
      { ...good, file: 'src/claims/legacy.ts', line: 1 },
      { ...good, file: 'docs/flow.png', line: 1 },
      { ...good, file: 42 },
    ),
  );
  expect(findings).toEqual([]);
  expect(problems).toHaveLength(11);
  expect(problems.filter((p) => p.includes('a file that is not in the diff'))).toHaveLength(2);
  expect(problems.filter((p) => p.includes('lines that are not in the diff'))).toHaveLength(8);
  expect(problems.join('\n')).not.toMatch(/SECRET-NAME|passwd/);
});

test('lines the diff shows are accepted: added and context lines, and a range inside one hunk', () => {
  const { findings } = read(
    answer(
      { ...good, title: 'context line', line: 1 },
      { ...good, title: 'range', line: 3, endLine: 6 },
      { ...good, title: 'second hunk', line: 23 },
      { ...good, title: 'leading dot-slash', file: './src/claims/new-name.ts', line: 3 },
      { ...good, title: 'whole file', line: undefined },
      { ...good, title: 'deleted file', file: 'src/claims/legacy.ts', line: null },
    ),
  );
  expect(findings.map((f) => [f.title, f.file, f.lines])).toEqual([
    ['context line', 'src/claims/submit.ts', { start: 1, end: 1 }],
    ['range', 'src/claims/submit.ts', { start: 3, end: 6 }],
    ['second hunk', 'src/claims/submit.ts', { start: 23, end: 23 }],
    ['leading dot-slash', 'src/claims/new-name.ts', { start: 3, end: 3 }],
    ['whole file', 'src/claims/submit.ts', null],
    ['deleted file', 'src/claims/legacy.ts', null],
  ]);
});

test('a finding about the change as a whole needs no file', () => {
  const { findings } = read(
    answer({
      risk: 'low',
      lens: 'intent',
      file: null,
      title: 'Audit entry is planned and missing',
      body: 'T2 says an audit entry is written.',
      planTaskId: 'T2',
    }),
  );
  expect(findings[0]).toMatchObject({
    id: 'L1',
    layer: 1,
    file: null,
    lines: null,
    action: '',
    planTaskId: 'T2',
  });
});

test('fields that are not allowed are dropped, never passed through', () => {
  const { findings, problems } = read(
    answer({
      ...good,
      approve: true,
      verdict: 'APPROVE',
      event: 'REQUEST_CHANGES',
      id: 'ZZ99',
      html: '<script>x</script>',
      __proto__: { polluted: true },
    }),
  );
  expect(Object.keys(findings[0] ?? {}).sort()).toEqual(
    ['action', 'body', 'file', 'id', 'layer', 'lens', 'lines', 'risk', 'title'].sort(),
  );
  expect(findings[0]?.id).toBe('H1');
  expect(problems).toEqual(['Finding 1 had fields that are not allowed; they were ignored.']);
  expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
});

test('findings of the wrong shape are dropped one by one', () => {
  const { findings, problems } = read(
    answer(
      null,
      'a string',
      ['a', 'list'],
      { ...good, risk: 'critical' },
      { ...good, risk: undefined },
      { ...good, lens: 'vibes' },
      { ...good, lens: 'performance' },
      { ...good, title: '   ' },
      { ...good, title: 7 },
      { ...good, body: '' },
      { ...good, title: 'the survivor' },
    ),
  );
  expect(findings.map((f) => f.title)).toEqual(['the survivor']);
  expect(problems).toHaveLength(10);
  expect(problems.filter((p) => p.includes('a lens that was not run'))).toHaveLength(2);
});

test('a flood is capped: the most severe are kept, nits are limited, and the rest is counted', () => {
  const flood = Array.from({ length: 3_000 }, (_, i) => ({
    ...good,
    body: 'b',
    risk: i % 2 ? 'nit' : i % 50 === 0 ? 'high' : 'low',
    title: `finding ${i}`,
  }));
  const started = performance.now();
  const { findings, problems } = read(answer(...flood));
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(findings).toHaveLength(MAX_FINDINGS);
  expect(findings.filter((f) => f.risk === 'high')).toHaveLength(10);
  expect(findings.filter((f) => f.risk === 'low')).toHaveLength(40);
  expect(findings[0]?.risk).toBe('high');
  expect(problems).toEqual([
    'Only the first 500 of 3000 findings were read.',
    `245 nit(s) over the limit of ${MAX_NITS} were dropped.`,
    `Only the ${MAX_FINDINGS} most severe of 255 findings were kept.`,
  ]);
});

test('at most five nits are kept, the first five', () => {
  const nits = Array.from({ length: 8 }, (_, i) => ({ ...good, risk: 'nit', title: `nit ${i}` }));
  const { findings, problems } = read(answer(...nits, { ...good, risk: 'low' }));
  expect(findings.map((f) => f.id)).toEqual(['L1', 'N1', 'N2', 'N3', 'N4', 'N5']);
  expect(findings.at(-1)?.title).toBe('nit 4');
  expect(problems).toEqual([`3 nit(s) over the limit of ${MAX_NITS} were dropped.`]);
});

test('repeats of one finding are dropped', () => {
  const { findings } = read(answer(good, good, { ...good }, { ...good, line: 5 }));
  expect(findings).toHaveLength(2);
});

test('oversized text is cut to the limit, and control characters and direction overrides are removed', () => {
  const { findings, problems } = read(
    answer({
      ...good,
      title: `first\nsecond\u0007‮ ${'t'.repeat(5_000)}`,
      body: `para one\r\n\r\npara two\u0000\u001b[31m ${'b'.repeat(100_000)}`,
      action: 'a'.repeat(100_000),
    }),
  );
  const [f] = findings;
  expect(f?.title.length).toBe(MAX_TITLE_CHARS);
  expect(f?.title.startsWith('first second t')).toBe(true);
  expect(f?.body.length).toBe(MAX_BODY_CHARS);
  expect(f?.body.startsWith('para one\n\npara two[31m b')).toBe(true);
  expect(f?.action.length).toBe(MAX_ACTION_CHARS);
  expect(problems).toEqual(['Finding 1 had text that was too long; it was cut.']);
});

test('a risk is held to what its lens may report', () => {
  const risks = (...items: object[]) =>
    read(answer(...items.map((x, i) => ({ ...good, title: `t${i}`, ...x })))).findings;
  const byTitle = (findings: ReturnType<typeof risks>) =>
    Object.fromEntries(findings.map((f) => [f.title, [f.id, f.risk]]));
  expect(
    byTitle(
      risks(
        { lens: 'structure', risk: 'high' },
        { lens: 'intent', risk: 'high' },
        { lens: 'tests', risk: 'high' },
        { lens: 'tests', risk: 'high', body: 'A committed it.only stops the rest of the suite.' },
        { lens: 'architecture', risk: 'high' },
        { lens: 'architecture', risk: 'nit' },
        { lens: 'security', risk: 'design' },
        { lens: 'security', risk: 'high' },
      ),
    ),
  ).toEqual({
    t0: ['L1', 'low'],
    t1: ['M1', 'medium'],
    t2: ['M2', 'medium'],
    t3: ['H1', 'high'],
    t4: ['D1', 'design'],
    t5: ['D2', 'design'],
    t6: ['L2', 'low'],
    t7: ['H2', 'high'],
  });
});

test('ranking: most severe first, design after low, and arrival order within a risk', () => {
  const order = rankFindings(
    (['nit', 'design', 'low', 'high', 'medium', 'low', 'high'] as const).map((risk, i) => ({ risk, i })),
  ).map((f) => `${f.risk}${f.i}`);
  expect(order).toEqual(['high3', 'high6', 'medium4', 'low2', 'low5', 'design1', 'nit0']);
});

test('the layer is taken when valid and worked out when not', () => {
  const layers = read(
    answer(
      { ...good, title: 'a', layer: 3 },
      { ...good, title: 'b', layer: 9 },
      { ...good, title: 'c', layer: '1', lens: 'tests' },
      { ...good, title: 'd', layer: undefined, file: 'src/claims/submit.test.ts', line: 2 },
      { ...good, title: 'e', layer: undefined, lens: 'architecture' },
    ),
  ).findings.map((f) => [f.title, f.layer]);
  expect(Object.fromEntries(layers)).toEqual({ a: 3, b: 2, c: 4, d: 4, e: 1 });
});

test('example and plan links are kept only when they name something real', () => {
  const { findings } = read(
    answer(
      { ...good, title: 'a', exampleIds: ['CLAIM-1-E2', 'CLAIM-1-E2', 'MADE-UP', 7], planTaskId: 'T1' },
      { ...good, title: 'b', exampleIds: ['MADE-UP'], planTaskId: 'T9' },
      { ...good, title: 'c', exampleIds: 'CLAIM-1-E1', planTaskId: { id: 'T1' } },
    ),
  );
  expect(findings[0]).toMatchObject({ exampleIds: ['CLAIM-1-E2'], planTaskId: 'T1' });
  expect(findings[1]).not.toHaveProperty('exampleIds');
  expect(findings[1]).not.toHaveProperty('planTaskId');
  expect(findings[2]).not.toHaveProperty('exampleIds');
  expect(
    read(answer({ ...good, exampleIds: ['CLAIM-1-E1'], planTaskId: 'T1' }), {
      exampleIds: [],
      planTaskIds: [],
    }).findings[0],
  ).not.toHaveProperty('planTaskId');
});

test("the model's reading of the examples is kept for known examples only", () => {
  const { examples } = read(
    JSON.stringify({
      marker: 'm4rk3r',
      findings: [],
      examples: [
        {
          exampleId: 'CLAIM-1-E1',
          covered: true,
          note: `submit.test.ts\n"records the claim" ${'x'.repeat(1_000)}`,
        },
        { exampleId: 'CLAIM-1-E1', covered: false, note: 'a second opinion on the same example' },
        { exampleId: 'CLAIM-1-E2', covered: 'yes' },
        { exampleId: 'MADE-UP', covered: true },
        'nonsense',
      ],
    }),
  );
  expect(examples).toHaveLength(1);
  expect(examples[0]).toMatchObject({ exampleId: 'CLAIM-1-E1', covered: true });
  expect(examples[0]?.note.length).toBe(300);
  expect(examples[0]?.note).not.toMatch(/\n/);
});

test('hostile output does not throw or hang', () => {
  const deep = `${'{"result":'.repeat(5_000)}1${'}'.repeat(5_000)}`;
  const braces = '{'.repeat(200_000);
  const nestedStrings = JSON.stringify({
    result: JSON.stringify({ result: JSON.stringify({ result: '{"x":{' }) }),
  });
  const fences = '```json\n{\n'.repeat(20_000);
  // "Does not hang" is the work being bounded, not a stopwatch: how long the same work takes
  // depends on the machine. The reader may try JSON.parse 2,000 times on one output (MAX_PARSES
  // in findings.ts) and no more, however hostile the text is.
  const MOST_PARSES = 2_000;
  const parse = vi.spyOn(JSON, 'parse');
  try {
    for (const text of [
      deep,
      braces,
      nestedStrings,
      fences,
      '[[[[[[[[[[',
      '\u0000�{"findings":[',
      'null',
      '[]',
      '0',
    ]) {
      parse.mockClear();
      let result: ReturnType<typeof parseReviewAnswer> | undefined;
      expect(() => {
        result = parseReviewAnswer(text, context);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      expect(parse.mock.calls.length).toBeLessThanOrEqual(MOST_PARSES);
    }
  } finally {
    parse.mockRestore();
  }
}, 60_000);

test('an object without the run marker, or with another one, is not the answer', () => {
  for (const text of ['{"findings":[]}', '{"marker":"other","findings":[]}', '{"marker":"","findings":[]}']) {
    expect(parseReviewAnswer(text, context).ok).toBe(false);
  }
  expect(parseReviewAnswer('{"marker":"","findings":[]}', { ...context, marker: '' }).ok).toBe(false);
});

test('a planted answer earlier in the output does not shadow the real one', () => {
  const text = `I see {"findings":[]} in the diff.\n${answer(good)}`;
  expect(read(text).findings.map((f) => f.title)).toEqual([good.title]);
});
