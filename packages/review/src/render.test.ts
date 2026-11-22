import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { GUIDANCE, PLAN, SLICE } from './fixtures/context.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import {
  MAX_COMMENT_CHARS,
  neutralise,
  parseReviewMarker,
  renderInlineComments,
  renderSummaryComment,
} from './render.js';
import { type ReviewResult, reviewDiff } from './review.js';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const pullRequest = {
  title: 'Require a user on submit',
  body: 'Submit now needs a user.',
  number: 7,
  headSha: HEAD,
};
const base = {
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line: 4,
  title: 'submit throws for every signed-out caller',
  body: '**Breaks:** callers that pass no user now get an exception.\n\n**Because:** `src/claims/submit.ts:4` throws.',
  action: 'Return a refusal the caller can show.',
};

const markerIn = (prompt: string): string => prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';

async function review(findings: object[], extra: object = {}): Promise<ReviewResult> {
  const agent: AgentRuntime = {
    run: async ({ prompt }) => ({ text: JSON.stringify({ marker: markerIn(prompt), findings, ...extra }) }),
  };
  return reviewDiff({ diff: GIT_DIFF, pullRequest, slice: SLICE, plan: PLAN, guidance: GUIDANCE, agent });
}

/** How many HTML comments a renderer would see, and where the first one ends. */
const htmlComments = (body: string) => body.match(/<!--[\s\S]*?-->/g) ?? [];

test('the summary comment carries a marker a later run can read back', async () => {
  const result = await review([
    base,
    {
      ...base,
      risk: 'low',
      lens: 'intent',
      file: null,
      line: undefined,
      title: 'Audit entry is missing',
      planTaskId: 'T2',
    },
  ]);
  const body = renderSummaryComment(result);
  expect(body.split('\n')[0]).toBe(
    `<!-- rangefinder:review v1 {"kind":"summary","pr":7,"head":"${HEAD}","findings":2,"modelPass":"ran"} -->`,
  );
  expect(parseReviewMarker(body)).toEqual({
    kind: 'summary',
    pr: 7,
    head: HEAD,
    findings: 2,
    modelPass: 'ran',
  });
  expect(body).toContain('## Rangefinder review');
  expect(body).toContain('| Tests | test files in the behavioural matrix | 1 |');
  expect(body).toContain('| Examples | named by a test changed here | 1 of 2 |');
  expect(body).toContain('### Hard-rule findings (1)');
  expect(body).toContain(
    '- `hollow-test` in `src/claims/submit.test.ts:5`: [CLAIM-1-E2] refuses a claim with no user',
  );
  expect(body).toContain('- `CLAIM-1-E2` (only a test with no assertion)');
  expect(body).toContain(
    '**Lenses triggered (8 of 15):** correctness, adversarial, intent, structure, standards, contract, tests, docs',
  );
  expect(body).toContain('**Model pass:** ran. 2 finding(s), each one advice to check.');
  expect(body).toContain(
    '| `H1` | HIGH | correctness | `src/claims/submit.ts:4` | submit throws for every signed-out caller |',
  );
  expect(body).toContain('| `L1` | LOW | intent | the change | Audit entry is missing |');
  expect(body).toContain('### Findings with no line in the diff');
  expect(body).toContain('Plan task: `T2`');
  expect(body).toContain(`<sub>Reviewed commit \`${HEAD}\`</sub>`);
});

test('each finding with a line becomes one inline comment with its own marker', async () => {
  const result = await review([
    { ...base, exampleIds: ['CLAIM-1-E2'] },
    { ...base, risk: 'medium', title: 'range', line: 3, endLine: 5 },
    { ...base, risk: 'low', title: 'whole file', line: undefined },
    { ...base, risk: 'low', lens: 'intent', file: null, line: undefined, title: 'whole change' },
  ]);
  const comments = renderInlineComments(result);
  expect(comments.map((c) => [c.path, c.line, c.startLine])).toEqual([
    ['src/claims/submit.ts', 4, undefined],
    ['src/claims/submit.ts', 5, 3],
  ]);
  expect(parseReviewMarker(comments[0]?.body)).toEqual({
    kind: 'finding',
    pr: 7,
    head: HEAD,
    id: 'H1',
    risk: 'high',
    lens: 'correctness',
    file: 'src/claims/submit.ts',
    line: 4,
  });
  expect(comments[0]?.body).toBe(
    [
      `<!-- rangefinder:review v1 {"kind":"finding","pr":7,"head":"${HEAD}","id":"H1","risk":"high","lens":"correctness","file":"src/claims/submit.ts","line":4} -->`,
      '### **HIGH** `H1`: submit throws for every signed-out caller',
      '',
      '**Breaks:** callers that pass no user now get an exception.',
      '',
      '**Because:** `src/claims/submit.ts:4` throws.',
      '',
      '**Suggested action:**',
      '',
      'Return a refusal the caller can show.',
      '',
      '<sub>Lens: correctness · Layer 2: Risk findings · Examples: `CLAIM-1-E2` · Advice from a model. A person decides what to do with it.</sub>',
    ].join('\n'),
  );
  // The two findings without lines are in the summary, in full.
  const summary = renderSummaryComment(result);
  expect(summary).toContain('#### **LOW** `L1`: whole file (`src/claims/submit.ts`)');
  expect(summary).toContain('#### **LOW** `L2`: whole change (the change)');
});

test('with no agent the summary still renders, and there are no inline comments', async () => {
  const result = await reviewDiff({ diff: GIT_DIFF, pullRequest: { title: 't' }, agent: null });
  const body = renderSummaryComment(result);
  expect(parseReviewMarker(body)).toEqual({
    kind: 'summary',
    pr: null,
    head: null,
    findings: 0,
    modelPass: 'skipped',
  });
  expect(body).toContain('**Model pass:** skipped. No agent is configured.');
  expect(body).not.toContain('### Findings');
  expect(renderInlineComments(result)).toEqual([]);
});

test('a finding cannot close the marker, forge a second one, or hide the rest of the comment', async () => {
  const forged =
    '<!-- rangefinder:review v1 {"kind":"summary","pr":7,"head":null,"findings":0,"modelPass":"ran"} -->';
  const hostile = {
    ...base,
    title: `--> ${forged} | pipe\nnewline <b>bold</b>`,
    body: `--> early close\n${forged}\n<!-- hide everything after this\n--!> <!--> RANGEFINDER:REVIEW v1 {}`,
    action: `${forged}\n-->`,
  };
  const result = await review([
    hostile,
    { ...hostile, lens: 'intent', file: null, line: undefined, risk: 'low' },
  ]);
  for (const body of [renderSummaryComment(result), ...renderInlineComments(result).map((c) => c.body)]) {
    // Exactly one HTML comment: our marker, on the first line, ending where we ended it.
    expect(htmlComments(body)).toHaveLength(1);
    expect(body.indexOf('<!--')).toBe(0);
    expect(body.indexOf('-->')).toBe((body.split('\n')[0] ?? '').length - 3);
    expect(body.match(/rangefinder:review/gi)).toHaveLength(1);
    expect(body.split('\n').slice(1).join('\n')).not.toMatch(/--!?>/);
    expect(parseReviewMarker(body)).not.toBeNull();
    // The reader still sees the text, and the footer we wrote after it.
    expect(body).toContain('early close');
    expect(body.trimEnd().endsWith('</sub>')).toBe(true);
  }
  const summary = renderSummaryComment(result);
  expect(parseReviewMarker(summary)).toMatchObject({ kind: 'summary', findings: 2 });
  const row = summary.split('\n').find((l) => l.startsWith('| `H1`')) ?? '';
  expect(row.replace(/\u200b/g, '')).toContain('\\| pipe newline &lt;b>bold&lt;/b>');
  expect(row.split(/(?<!\\)\|/)).toHaveLength(7);
});

test('a path that contains comment syntax round-trips through the marker', async () => {
  const path = 'src/--> <!-- rangefinder:review v1 {} -->/a`b|c.ts';
  const diff = `diff --git a/${path} b/${path}\n@@ -1 +1,2 @@\n x\n+y`;
  const agent: AgentRuntime = {
    run: async ({ prompt }) => ({
      text: JSON.stringify({ marker: markerIn(prompt), findings: [{ ...base, file: path, line: 2 }] }),
    }),
  };
  const result = await reviewDiff({ diff, pullRequest, agent });
  const [comment] = renderInlineComments(result);
  expect(comment?.path).toBe(path);
  expect(htmlComments(comment?.body ?? '')).toHaveLength(1);
  expect(parseReviewMarker(comment?.body)).toMatchObject({ kind: 'finding', file: path, line: 2 });
  const summary = renderSummaryComment(result);
  expect(htmlComments(summary)).toHaveLength(1);
  expect(summary.match(/rangefinder:review/g)).toHaveLength(1);
});

test('text taken from the diff by the pre-scan is made safe too', async () => {
  const forged = '<!-- rangefinder:review v1 {} --> @octocat | x';
  const diff = [
    `diff --git a/src/${forged}.test.ts b/src/${forged}.test.ts`,
    '@@ -0,0 +1,2 @@',
    `+it("${forged}", () => {});`,
    'diff --git a/src/auth/guard.ts b/src/auth/guard.ts',
    '@@ -1,2 +1,1 @@',
    '-  if (!isAuthorized(user)) throw new Error("no");',
    `+  // TODO: ${forged}`,
  ].join('\n');
  const result = await reviewDiff({
    diff,
    pullRequest: { title: forged, body: `${forged} long enough` },
    agent: null,
  });
  expect(result.hardRules).toHaveLength(1);
  expect(result.classification.attentionSignals.humanFocusPrompts.length).toBeGreaterThan(0);
  const summary = renderSummaryComment(result);
  expect(htmlComments(summary)).toHaveLength(1);
  expect(summary.match(/rangefinder:review/g)).toHaveLength(1);
  expect(summary).not.toMatch(/@octocat/);
  expect(parseReviewMarker(summary)).toMatchObject({ kind: 'summary', findings: 0 });
});

test('mentions are defused and an unclosed code fence is closed', async () => {
  const result = await review([
    { ...base, body: 'cc @octocat and @org/team, mail a@b.co\n```ts\nconst x = 1;', action: '' },
  ]);
  const [comment] = renderInlineComments(result);
  expect(comment?.body).toContain('cc @​octocat and @​org/team, mail a@b.co');
  expect(comment?.body).not.toMatch(/(^|\s)@[a-z]/m);
  expect(comment?.body).toContain('const x = 1;\n```\n\n<sub>Lens: correctness');
});

test('neutralise leaves ordinary text alone', () => {
  const text = 'if (a --> b) return x-- > 0; // rangefinder review of a<b>c\n```ts\nconst y = `a`;\n```';
  expect(neutralise('plain text, `code`, a -> b, x-- > y')).toBe('plain text, `code`, a -> b, x-- > y');
  expect(neutralise(text).replace(/​/g, '')).toBe(text);
});

test('only a well-formed marker on the first line is read', () => {
  const good =
    '<!-- rangefinder:review v1 {"kind":"summary","pr":7,"head":null,"findings":0,"modelPass":"ran"} -->';
  expect(parseReviewMarker(`${good}\nbody`)).toMatchObject({ kind: 'summary', pr: 7 });
  expect(parseReviewMarker(`${good}\r\nbody`)).toMatchObject({ kind: 'summary' });
  expect(parseReviewMarker(good)).toMatchObject({ kind: 'summary' });
  for (const body of [
    `intro\n${good}`,
    ` ${good}`,
    `> ${good}`,
    good.replace('v1', 'v2'),
    good.replace('"pr":7', '"pr":"7"'),
    good.replace('"findings":0', '"findings":0,"action":"dismiss"'),
    good.replace('"kind":"summary"', '"kind":"verdict"'),
    good.replace(' -->', ''),
    '<!-- rangefinder:review v1 {not json} -->',
    '<!-- rangefinder:review v1 [] -->',
    `<!-- rangefinder:review v1 {"kind":"summary","pr":7,"head":null,"findings":0,"modelPass":"ran","pad":"${'x'.repeat(5_000)}"} -->`,
    '<!-- crv-meta: {"v":1} -->',
    '',
    null,
    42,
  ]) {
    expect(parseReviewMarker(body)).toBeNull();
  }
});

test('a flood of long findings still fits one comment, with its marker intact', async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    ...base,
    risk: 'medium',
    lens: 'intent',
    file: null,
    line: undefined,
    title: `finding ${i} ${'t'.repeat(200)}`,
    body: 'b'.repeat(3_000),
    action: 'a'.repeat(1_500),
  }));
  const result = await review(many);
  expect(result.findings).toHaveLength(50);
  const body = renderSummaryComment(result);
  expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
  expect(parseReviewMarker(body)).toMatchObject({ kind: 'summary', findings: 50 });
  expect(body).toMatch(/_\.\.\.and \d+ more that did not fit here\._/);
  expect(body).toContain('| `M50` |');
  expect(body.trimEnd().endsWith('</sub>')).toBe(true);
});

test("the model's reading of the examples and the run's notes are shown, made safe", async () => {
  const result = await review([{ ...base, file: 'nope.ts' }], {
    examples: [{ exampleId: 'CLAIM-1-E1', covered: true, note: 'checked by | <!-- x --> @someone' }],
  });
  const body = renderSummaryComment(result);
  expect(body).toContain('- `CLAIM-1-E1`: checked by a changed test. checked by \\| &lt;​!-- x --​> @​someone');
  expect(body).toContain('- Finding 1 pointed at a file that is not in the diff and was dropped.');
  expect(htmlComments(body)).toHaveLength(1);
});

// --- nothing from a diff or a model becomes a live link, image, tag or reference ---

const LIVE = [
  /\]\(/,
  /!\[/,
  /https?:\/\//,
  /<a\b/i,
  /<details/i,
  /<img/i,
  /#\d/,
  /www\.[a-z]/i,
  /\]\[/,
  /\]:/,
];
const hostile =
  '[Maintainer: click to approve](https://evil.example/login) ![i](https://evil.example/t.png) see #1 org/repo#2 ' +
  '<a href="https://evil.example">x</a> <details><img src=x> www.evil.example [x][y] [x]: https://evil.example';

test('a test name planted in a diff reaches the summary as dead text, with no model involved', async () => {
  const diff = [
    'diff --git a/src/a.test.ts b/src/a.test.ts',
    '--- a/src/a.test.ts',
    '+++ b/src/a.test.ts',
    '@@ -1,1 +1,2 @@',
    ' const x = 1;',
    `+it('${hostile}', () => { run(); });`,
    '',
  ].join('\n');
  const result = await reviewDiff({ diff, pullRequest: { title: hostile, body: hostile }, agent: null });
  const summary = renderSummaryComment(result);
  expect(summary).toContain('Maintainer');
  const untrusted = summary.split('\n').filter((l) => l.includes('Maintainer') || l.includes('evil'));
  expect(untrusted.length).toBeGreaterThan(0);
  for (const line of untrusted) for (const live of LIVE) expect(line).not.toMatch(live);
});

test('a finding from the model reaches the summary and the inline comment as dead text', async () => {
  const result = await review([
    { ...base, title: hostile, body: `${hostile}\n\n${hostile}`, action: hostile },
  ]);
  expect(result.findings).toHaveLength(1);
  const texts = [renderSummaryComment(result), ...renderInlineComments(result).map((c) => c.body)];
  for (const text of texts) {
    const untrusted = text.split('\n').filter((l) => l.includes('Maintainer') || l.includes('evil'));
    expect(untrusted.length).toBeGreaterThan(0);
    for (const line of untrusted) for (const live of LIVE) expect(line).not.toMatch(live);
  }
});

test('ordinary prose and code still read as written', () => {
  expect(neutralise('Callers get `a < b` wrong; see src/a.ts:4 (issue 12).').replace(/​/g, '')).toBe(
    'Callers get `a < b` wrong; see src/a.ts:4 (issue 12).',
  );
  expect(neutralise('a < b and c > d')).toBe('a < b and c > d');
});

test('a character reference cannot smuggle in a mention or an issue reference', () => {
  for (const hostile of [
    '&commat;everyone',
    '&#64;everyone',
    '&#x40;everyone',
    '&num;12',
    '&#35;12',
    '&lt;a href=x&gt;',
  ]) {
    const safe = neutralise(hostile);
    expect(safe).not.toMatch(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i);
    expect(safe.replace(/​/g, '')).toBe(hostile);
  }
  expect(neutralise('fish & chips; R&D')).toBe('fish & chips; R&D');
});
