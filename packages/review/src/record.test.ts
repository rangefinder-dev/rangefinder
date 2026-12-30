import { summaryCommentBody } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type Finding, MAX_FINDINGS } from './findings.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import {
  attachRecord,
  DECISIONS_DELIMITER,
  decide,
  fingerprintOf,
  RECORD_PREFIX,
  RecordError,
  type ReviewDecision,
  type ReviewRecord,
  ReviewRecordSchema,
  recordOf,
  splitRecordedComment,
} from './record.js';
import { MARKER_PREFIX, renderSummaryComment } from './render.js';
import { type ReviewResult, reviewDiff } from './review.js';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const ACTOR = { id: 'u1', name: 'Priya Shah', email: 'priya@example.com' };
const AT = '2026-11-23T09:00:00.000Z';

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'H1',
  risk: 'high',
  layer: 2,
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  lines: { start: 4, end: 4 },
  title: 'submit throws for every signed-out caller',
  body: 'Callers that pass no user now get an exception.',
  action: 'Return a refusal the caller can show.',
  ...over,
});

const THREE: Finding[] = [
  finding(),
  finding({ id: 'M1', risk: 'medium', title: 'the audit entry is skipped on failure', lines: null }),
  finding({
    id: 'L1',
    risk: 'low',
    lens: 'tests',
    file: null,
    lines: null,
    title: 'no test for the refusal',
  }),
];

async function resultWith(findings: Finding[]): Promise<ReviewResult> {
  const result = await reviewDiff({
    diff: GIT_DIFF,
    pullRequest: { title: 'Require a user on submit', number: 7, headSha: HEAD },
    agent: null,
  });
  return { ...result, findings, modelPass: { status: 'ran' } as ReviewResult['modelPass'] };
}

const by = (name: string, decision: ReviewDecision['decision'], note = ''): ReviewDecision => ({
  decision,
  note,
  by: name,
  at: AT,
});

const fp = (record: ReviewRecord, id: string): string => {
  const found = record.findings.find((f) => f.id === id);
  if (!found) throw new Error(`no finding ${id}`);
  return found.fingerprint;
};

/** What comes after the delimiter and before the record line: the part a person reads. */
const visible = (body: string): string =>
  body.slice(body.lastIndexOf(DECISIONS_DELIMITER), body.lastIndexOf(RECORD_PREFIX));

const wrap = (body: string): string =>
  summaryCommentBody({ marker: 'rangefinder:summary', body, actor: ACTOR });

// ---------- fingerprints ----------

test('a fingerprint is 16 hex characters and does not depend on lines or the id', () => {
  const a = fingerprintOf(finding());
  expect(a).toMatch(/^[0-9a-f]{16}$/);
  expect(fingerprintOf(finding({ id: 'M3', lines: { start: 90, end: 99 } }))).toBe(a);
  expect(fingerprintOf({ lens: 'correctness', file: 'src/claims/submit.ts', title: finding().title })).toBe(
    a,
  );
});

test('a fingerprint ignores letter case, runs of white space and trailing punctuation in the title', () => {
  const a = fingerprintOf(finding());
  for (const title of [
    'Submit throws for every signed-out caller.',
    '  submit   throws for\tevery signed-out caller ',
    'submit throws for every signed-out caller!?...',
    'SUBMIT THROWS FOR EVERY SIGNED-OUT CALLER;',
  ]) {
    expect(fingerprintOf(finding({ title }))).toBe(a);
  }
  expect(fingerprintOf(finding({ title: 'submit throws for every caller' }))).not.toBe(a);
});

test('a fingerprint differs for another lens or another file, and null file is not a file called ""', () => {
  const a = fingerprintOf(finding());
  expect(fingerprintOf(finding({ lens: 'tests' }))).not.toBe(a);
  expect(fingerprintOf(finding({ file: 'src/claims/other.ts' }))).not.toBe(a);
  expect(fingerprintOf(finding({ file: null }))).not.toBe(a);
  // The parts are kept apart, so text cannot slide from one part into the next.
  expect(fingerprintOf({ lens: 'tests', file: 'a', title: 'b c' })).not.toBe(
    fingerprintOf({ lens: 'tests', file: 'a b', title: 'c' }),
  );
});

// ---------- recordOf ----------

test('a record holds the findings of the review, each with its fingerprint, and no decisions', async () => {
  const record = recordOf(await resultWith(THREE));
  expect(ReviewRecordSchema.parse(record)).toEqual(record);
  expect(record).toMatchObject({
    version: 1,
    number: 7,
    headSha: HEAD,
    sliceKey: null,
    modelPass: 'ran',
    decisions: {},
    earlier: [],
  });
  expect(record.findings.map((f) => f.id)).toEqual(['H1', 'M1', 'L1']);
  expect(record.findings[0]?.fingerprint).toBe(fingerprintOf(finding()));
});

test('two findings that would share a fingerprint still get one each, so each can be decided', async () => {
  const twins = [finding(), finding({ id: 'H2', lines: { start: 9, end: 9 } })];
  const record = recordOf(await resultWith(twins));
  const [a, b] = record.findings.map((f) => f.fingerprint);
  expect(a).toBe(fingerprintOf(finding()));
  expect(b).toMatch(/^[0-9a-f]{16}$/);
  expect(b).not.toBe(a);
  expect(recordOf(await resultWith(twins)).findings.map((f) => f.fingerprint)).toEqual([a, b]);
});

test('a decision is carried over to the same finding in a later review, even when its lines and id moved', async () => {
  let first = recordOf(await resultWith(THREE));
  first = decide(first, fp(first, 'H1'), by('Priya Shah', 'must-fix'));
  const moved = [
    finding({
      id: 'M1',
      risk: 'medium',
      lines: { start: 40, end: 41 },
      title: 'Submit throws for every signed-out caller.',
    }),
  ];
  const second = recordOf(await resultWith(moved), first);
  expect(second.decisions).toEqual({ [fp(second, 'M1')]: by('Priya Shah', 'must-fix') });
  expect(second.earlier).toEqual([]);
});

test('a decision whose finding is gone moves to the earlier list, newest first, and is not lost', async () => {
  let first = recordOf(await resultWith(THREE));
  first = decide(first, fp(first, 'H1'), { ...by('Priya Shah', 'must-fix'), at: '2026-11-20T09:00:00Z' });
  first = decide(first, fp(first, 'M1'), {
    ...by('Sam Okoro', 'dismissed', 'Not reachable'),
    at: '2026-11-22T09:00:00Z',
  });
  first = decide(first, fp(first, 'L1'), by('Sam Okoro', 'comment', 'later'));

  const second = recordOf(await resultWith([THREE[2] as Finding]), first);
  expect(Object.keys(second.decisions)).toEqual([fp(second, 'L1')]);
  expect(second.earlier.map((e) => [e.title, e.decision.decision])).toEqual([
    ['the audit entry is skipped on failure', 'dismissed'],
    ['submit throws for every signed-out caller', 'must-fix'],
  ]);

  // A third run keeps what was already there, behind anything newly gone.
  const third = recordOf(await resultWith([]), second);
  expect(third.decisions).toEqual({});
  expect(third.earlier.map((e) => e.title)).toEqual([
    'no test for the refusal',
    'the audit entry is skipped on failure',
    'submit throws for every signed-out caller',
  ]);
});

test('the earlier list is capped at 20, dropping the oldest', async () => {
  const many = Array.from({ length: 30 }, (_, i) =>
    finding({ id: `M${i + 1}`, risk: 'medium', title: `finding number ${i + 1}` }),
  );
  let first = recordOf(await resultWith(many));
  for (const [i, f] of first.findings.entries()) {
    const at = new Date(Date.UTC(2026, 10, 1 + i)).toISOString();
    first = decide(first, f.fingerprint, { ...by('Sam Okoro', 'comment', 'Noted'), at });
  }
  const second = recordOf(await resultWith([]), first);
  expect(second.earlier).toHaveLength(20);
  expect(second.earlier[0]?.title).toBe('finding number 30');
  expect(second.earlier[19]?.title).toBe('finding number 11');
  expect(ReviewRecordSchema.safeParse(second).success).toBe(true);
});

test('recordOf keeps at most MAX_FINDINGS findings and ignores a null earlier record', async () => {
  const many = Array.from({ length: MAX_FINDINGS + 5 }, (_, i) => finding({ title: `t${i}` }));
  expect(recordOf(await resultWith(many), null).findings).toHaveLength(MAX_FINDINGS);
});

// ---------- decide ----------

test('decide sets, changes and clears a decision without changing the record it was given', async () => {
  const record = recordOf(await resultWith(THREE));
  const key = fp(record, 'H1');
  const set = decide(record, key, by('Priya Shah', 'must-fix'));
  expect(record.decisions).toEqual({});
  expect(set.decisions[key]).toEqual(by('Priya Shah', 'must-fix'));
  const changed = decide(set, key, by('Sam Okoro', 'dismissed', 'Covered by the caller'));
  expect(changed.decisions[key]?.decision).toBe('dismissed');
  expect(set.decisions[key]?.decision).toBe('must-fix');
  const cleared = decide(changed, key, null);
  expect(cleared.decisions).toEqual({});
  expect(decide(cleared, key, null).decisions).toEqual({});
});

test('decide refuses an unknown fingerprint, a dismissal with no reason, and a malformed decision', async () => {
  const record = recordOf(await resultWith(THREE));
  const key = fp(record, 'H1');
  expect(() => decide(record, '0123456789abcdef', by('Priya Shah', 'comment'))).toThrow(RecordError);
  expect(() => decide(record, '__proto__', by('Priya Shah', 'comment'))).toThrow(RecordError);
  expect(() => decide(record, '0123456789abcdef', null)).toThrow(RecordError);
  expect(() => decide(record, key, by('Sam Okoro', 'dismissed'))).toThrow(RecordError);
  expect(() => decide(record, key, by('Sam Okoro', 'dismissed', ' \n\t '))).toThrow(/reason/);
  expect(() => decide(record, key, by('', 'comment'))).toThrow(RecordError);
  expect(() => decide(record, key, by('Sam Okoro', 'comment', 'x'.repeat(1001)))).toThrow(RecordError);
  expect(() => decide(record, key, { ...by('Sam Okoro', 'comment'), at: 'yesterday' })).toThrow(RecordError);
  expect(() => decide(record, key, { ...by('Sam', 'comment'), decision: 'approved' } as never)).toThrow(
    RecordError,
  );
});

test('an error from decide never repeats the note it refused', async () => {
  const record = recordOf(await resultWith(THREE));
  const secret = 'hunter2-do-not-echo';
  try {
    decide(record, fp(record, 'H1'), { ...by('Sam', 'comment', secret), at: 'nope' });
    expect.unreachable();
  } catch (error) {
    expect(String((error as Error).message)).not.toContain(secret);
  }
});

// ---------- the visible section ----------

test('with no findings the section says there is nothing to decide', async () => {
  const result = await resultWith([]);
  const body = attachRecord(renderSummaryComment(result), recordOf(result), 64_000);
  expect(visible(body)).toContain('### Decisions');
  expect(visible(body)).toContain('Nothing to decide.');
});

test('with findings and no decisions the section counts what is to decide', async () => {
  const result = await resultWith(THREE);
  const body = attachRecord(renderSummaryComment(result), recordOf(result), 64_000);
  expect(visible(body)).toContain('No decisions yet. 3 findings to decide.');
  const one = await resultWith([finding()]);
  expect(visible(attachRecord(renderSummaryComment(one), recordOf(one), 64_000))).toContain(
    'No decisions yet. 1 finding to decide.',
  );
});

test('decisions are listed most severe first, with who made them, then the counts', async () => {
  const result = await resultWith(THREE);
  let record = recordOf(result);
  record = decide(record, fp(record, 'M1'), by('Sam Okoro', 'dismissed', 'Not reachable from the form'));
  record = decide(record, fp(record, 'H1'), by('Priya Shah', 'must-fix'));
  const section = visible(attachRecord(renderSummaryComment(result), record, 64_000));
  const lines = section.split('\n').filter((line) => line.startsWith('- '));
  expect(lines).toEqual([
    '- **Must fix before merge:** `H1` submit throws for every signed-out caller (set by Priya Shah)',
    '- **Dismissed:** `M1` the audit entry is skipped on failure. Reason: Not reachable from the form (Sam Okoro)',
  ]);
  expect(section).toContain('1 finding still to decide. 1 must fix before merge.');

  record = decide(record, fp(record, 'L1'), by('Sam Okoro', 'comment', 'Worth a follow-up'));
  record = decide(record, fp(record, 'H1'), by('Priya Shah', 'comment', 'Will follow up'));
  const later = visible(attachRecord(renderSummaryComment(result), record, 64_000));
  expect(later).toContain(
    '- **Comment:** `H1` submit throws for every signed-out caller. Note: Will follow up (Priya Shah)',
  );
  expect(later).toContain('- **Comment:** `L1` no test for the refusal. Note: Worth a follow-up (Sam Okoro)');
  expect(later).toContain('0 findings still to decide.');
  expect(later).not.toContain('must fix before merge');
});

test('decisions whose finding is gone are listed under their own heading, title and decision only', async () => {
  let first = recordOf(await resultWith(THREE));
  first = decide(first, fp(first, 'M1'), by('Sam Okoro', 'dismissed', 'a private reason'));
  const result = await resultWith([finding()]);
  const section = visible(attachRecord(renderSummaryComment(result), recordOf(result, first), 64_000));
  expect(section).toContain('Decided on an earlier version');
  expect(section).toContain('- Dismissed: the audit entry is skipped on failure');
  expect(section).not.toContain('a private reason');
  expect(section).toContain('No decisions yet. 1 finding to decide.');
});

test('nothing a person reads has a long dash in it', async () => {
  const result = await resultWith(THREE);
  let record = recordOf(result);
  record = decide(record, fp(record, 'H1'), by('Priya Shah', 'must-fix'));
  expect(visible(attachRecord(renderSummaryComment(result), record, 64_000))).not.toMatch(/[–—]/);
});

// ---------- round trip ----------

test('the summary is untouched and the record reads back exactly', async () => {
  const result = await resultWith(THREE);
  const summary = renderSummaryComment(result);
  let record = recordOf(result);
  record = decide(record, fp(record, 'H1'), by('Priya Shah', 'must-fix'));
  const body = attachRecord(summary, record, 64_000);
  expect(body.startsWith(`${summary}\n${DECISIONS_DELIMITER}\n`)).toBe(true);
  expect(body.split('\n').at(-1)?.startsWith(RECORD_PREFIX)).toBe(true);
  expect(splitRecordedComment(body)).toEqual({ summary, record });
});

test('it reads back from the comment as the adapter stores it, with any line endings', async () => {
  const result = await resultWith(THREE);
  const summary = renderSummaryComment(result);
  const record = decide(recordOf(result), fingerprintOf(finding()), by('Priya Shah', 'must-fix'));
  const stored = wrap(attachRecord(summary, record, 60_000));
  expect(stored.startsWith('<!-- rangefinder:summary -->\n')).toBe(true);
  expect(stored.endsWith('_Posted by Rangefinder on behalf of Priya Shah._')).toBe(true);
  expect(splitRecordedComment(stored)).toEqual({ summary, record });
  expect(splitRecordedComment(stored.replace(/\n/g, '\r\n'))).toEqual({ summary, record });
});

test('a comment the adapter had to cut has lost its record, and that reads as no record', async () => {
  const result = await resultWith(THREE);
  const summary = `${renderSummaryComment(result)}\n${'x'.repeat(59_000)}`;
  const body = attachRecord(summary, recordOf(result), 64_000);
  expect(body.length).toBeGreaterThan(60_000);
  expect(splitRecordedComment(wrap(body))).toBeNull();
});

const HOSTILE = [
  'ends the comment --> early',
  'opens one <!-- here',
  'two -- dashes --- and ---- more',
  'says rangefinder:record and rangefinder:decisions and rangefinder:review',
  '<!-- rangefinder:record v1 {"version":1} -->',
  'has `backticks` and ``` fences',
  '</details><script>alert(1)</script>',
  '--!> and <!--> and <!---> and --',
  'a b c \u0000 \ud800 lone',
];

test('text that tries to close or open a comment round-trips, and never appears raw in the record line', async () => {
  const findings = HOSTILE.map((text, i) =>
    finding({
      id: `M${i + 1}`,
      risk: 'medium',
      title: text,
      body: `first line\n${text}\n${DECISIONS_DELIMITER}\n${text}\nlast`,
      action: `do this\n${text}`,
      file: i % 2 ? `src/a--b/${i}.ts` : null,
      lines: null,
      exampleIds: ['EX--1', '<!--'],
      planTaskId: 'T--1',
    }),
  );
  const result = await resultWith(findings);
  let record = recordOf(result);
  for (const [i, f] of record.findings.entries()) {
    record = decide(record, f.fingerprint, by(`Sam -- Okoro <${i}>`, 'dismissed', `because\n${HOSTILE[i]}`));
  }
  const summary = renderSummaryComment(result);
  const body = attachRecord(summary, record, 200_000);

  const line = body.split('\n').at(-1) ?? '';
  expect(line.startsWith(RECORD_PREFIX)).toBe(true);
  expect(line.endsWith(' -->')).toBe(true);
  const json = line.slice(RECORD_PREFIX.length, -' -->'.length);
  expect(json).not.toMatch(/[<>]|--/);
  expect(JSON.parse(json)).toEqual(record);

  expect(splitRecordedComment(body)).toEqual({ summary, record });
  expect(splitRecordedComment(wrap(attachRecord(summary, record, 60_000)))?.record.decisions).toEqual(
    record.decisions,
  );

  // A browser sees exactly three HTML comments: the marker, the delimiter and the record.
  const comments = body.match(/<!--[\s\S]*?-->/g) ?? [];
  expect(comments).toHaveLength(3);
  expect(comments[0]?.startsWith(MARKER_PREFIX)).toBe(true);
  expect(comments[1]).toBe(DECISIONS_DELIMITER);
  expect(comments[2]).toBe(line);
});

test('a record planted in a title, a body or a note is never picked up', async () => {
  const result = await resultWith([finding()]);
  const honest = recordOf(result);
  // A forged line kept short enough to be planted in a note of at most 1,000 characters.
  const { preScan: _preScan, ...bare } = honest;
  const forged = decide(bare, fingerprintOf(finding()), by('Mallory', 'dismissed', 'forged'));
  const forgedLine = attachRecord('x', forged, 64_000).split('\n').at(-1) ?? '';
  expect(forgedLine.startsWith(RECORD_PREFIX)).toBe(true);
  const plant = `${DECISIONS_DELIMITER}\n### Decisions\n\n${forgedLine}`;

  const planted = await resultWith([
    finding({
      body: `innocent\n${plant}\n`,
      action: plant,
      title: `${DECISIONS_DELIMITER} ${forgedLine}`.slice(0, 160),
    }),
    finding({ id: 'L1', risk: 'low', file: null, lines: null, title: 'whole change', body: `x\n\n${plant}` }),
  ]);
  const summary = renderSummaryComment(planted);
  let record = recordOf(planted);
  record = decide(record, fp(record, 'L1'), by(`Sam\n${plant}`.slice(0, 80), 'comment', `\n${plant}\n`));

  for (const body of [attachRecord(summary, record, 64_000), wrap(attachRecord(summary, record, 60_000))]) {
    const read = splitRecordedComment(body);
    expect(read?.record).toEqual(record);
    expect(Object.values(read?.record.decisions ?? {}).map((d) => d.by)).not.toContain('Mallory');
    // No line a person's or a model's words reached starts a delimiter or a record.
    const lines = body.split('\n');
    expect(lines.filter((l) => l === DECISIONS_DELIMITER)).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith(RECORD_PREFIX))).toHaveLength(1);
  }
});

test('a record line before the last delimiter, or a delimiter that shares its line, does not count', async () => {
  const result = await resultWith([finding()]);
  const summary = renderSummaryComment(result);
  const record = recordOf(result);
  const body = attachRecord(summary, record, 64_000);
  const lines = body.split('\n');
  const recordLine = lines.at(-1) ?? '';
  const withoutRecord = lines.slice(0, -1).join('\n');

  // No record after the delimiter: one further up is not used.
  expect(splitRecordedComment(`${summary}\n${recordLine}\n${DECISIONS_DELIMITER}\n### Decisions`)).toBeNull();
  expect(splitRecordedComment(withoutRecord)).toBeNull();
  // The delimiter must be the whole line.
  expect(splitRecordedComment(`${summary}\ntext ${DECISIONS_DELIMITER}\n${recordLine}`)).toBeNull();
  expect(splitRecordedComment(`${summary}\n${DECISIONS_DELIMITER} text\n${recordLine}`)).toBeNull();
  expect(splitRecordedComment(`${summary}\n ${DECISIONS_DELIMITER}\n${recordLine}`)).toBeNull();
  // The record line must start the line, exactly.
  expect(splitRecordedComment(`${withoutRecord}\n ${recordLine}`)).toBeNull();
  expect(splitRecordedComment(`${withoutRecord}\n> ${recordLine}`)).toBeNull();
  expect(
    splitRecordedComment(`${withoutRecord}\n${recordLine.replace('record v1', 'record v2')}`),
  ).toBeNull();
  // The last record line after the last delimiter is the one read.
  const other = decide(record, fingerprintOf(finding()), by('Priya Shah', 'must-fix'));
  const otherLine = attachRecord(summary, other, 64_000).split('\n').at(-1);
  expect(splitRecordedComment(`${body}\n${otherLine}`)?.record).toEqual(other);
  expect(splitRecordedComment(`${body}\n${DECISIONS_DELIMITER}\n${otherLine}`)?.record).toEqual(other);
  // A later delimiter with nothing after it hides an earlier record: the last delimiter rules.
  expect(splitRecordedComment(`${body}\n${DECISIONS_DELIMITER}\n`)).toBeNull();
});

test('a body that is not a recorded comment reads as null and never throws', async () => {
  const result = await resultWith([finding()]);
  const good = attachRecord(renderSummaryComment(result), recordOf(result), 64_000);
  const goodLine = good.split('\n').at(-1) ?? '';
  const head = good.split('\n').slice(0, -1).join('\n');
  const line = (json: string): string => `${head}\n${RECORD_PREFIX}${json} -->`;
  const record = recordOf(result);
  const hostile: unknown[] = [
    undefined,
    null,
    7,
    {},
    [],
    '',
    'hello',
    DECISIONS_DELIMITER,
    `${DECISIONS_DELIMITER}\n${goodLine}`, // no engine marker: not a comment this package rendered
    head,
    line('{'),
    line('null'),
    line('[]'),
    line('{"version":2}'),
    line(JSON.stringify({ ...record, extra: true })),
    line(JSON.stringify({ ...record, findings: Array.from({ length: 51 }, () => record.findings[0]) })),
    line(JSON.stringify({ ...record, decisions: { nope: by('Sam', 'comment') } })),
    line(JSON.stringify({ ...record, decisions: { '0123456789abcdef': by('Sam', 'comment') } })),
    line(JSON.stringify({ ...record, decisions: { [fingerprintOf(finding())]: by('Sam', 'dismissed') } })),
    line(JSON.stringify({ ...record, findings: [record.findings[0], record.findings[0]] })),
    line(`{"version":1,"__proto__":{"x":1}}`),
    line(`${'['.repeat(100_000)}`),
    `${head}\n${goodLine.slice(0, -4)}`,
    `${head}\n${goodLine.slice(0, -40)} -->`,
    `${good}${' '.repeat(1_000_000)}`,
    `${MARKER_PREFIX}\n${`${DECISIONS_DELIMITER}\n`.repeat(50_000)}`,
    `${MARKER_PREFIX}\n${DECISIONS_DELIMITER}\n${`${RECORD_PREFIX}{} -->\n`.repeat(20_000)}`,
  ];
  for (const body of hostile) {
    expect(splitRecordedComment(body)).toBeNull();
  }
  expect(splitRecordedComment(good)?.record).toEqual(record);
});

test('names and notes are placed on one line, bounded, and cannot inject markup, mentions or links', async () => {
  const result = await resultWith(THREE);
  let record = recordOf(result);
  const note =
    `see [here](https://evil.example/x) @admin #12 <img src=x>\n\n# heading\n- item | cell ${'z'.repeat(990)}`.slice(
      0,
      1000,
    );
  record = decide(record, fp(record, 'H1'), by('@octocat [x](http://e.example) <b>\nBob', 'dismissed', note));
  const section = visible(attachRecord(renderSummaryComment(result), record, 64_000));
  const line = section.split('\n').find((l) => l.startsWith('- **Dismissed:**')) ?? '';
  expect(line).not.toBe('');
  expect(line.length).toBeLessThan(900);
  expect(section.split('\n').filter((l) => l.startsWith('#'))).toEqual(['### Decisions']);
  expect(line).not.toMatch(/\]\(/);
  expect(line).not.toMatch(/:\/\//);
  expect(line).not.toMatch(/(^|[^A-Za-z0-9_])@[A-Za-z0-9]/);
  expect(line).not.toMatch(/#\d/);
  expect(line).not.toMatch(/<[A-Za-z/!]/);
  // The record keeps the words exactly as the person wrote them.
  const read = splitRecordedComment(attachRecord(renderSummaryComment(result), record, 64_000));
  expect(read?.record.decisions[fp(record, 'H1')]?.note).toBe(note);
});

// ---------- size ----------

function fullRecord(): { findings: Finding[]; decideAll: (record: ReviewRecord) => ReviewRecord } {
  const findings = Array.from({ length: MAX_FINDINGS }, (_, i) =>
    finding({
      id: `M${i + 1}`,
      risk: 'medium',
      title: `finding ${i + 1} ${'t'.repeat(140)}`,
      body: `body ${i} -- ${'b'.repeat(3_900)}`,
      action: 'a'.repeat(2_000),
      file: `src/deep/path/number-${i}/file.ts`,
      lines: { start: i + 1, end: i + 2 },
    }),
  );
  const decideAll = (record: ReviewRecord): ReviewRecord =>
    record.findings.reduce(
      (r, f, i) =>
        decide(r, f.fingerprint, by('Priya Shah', i % 2 ? 'dismissed' : 'must-fix', 'A short reason.')),
      record,
    );
  return { findings, decideAll };
}

test('fifty long findings and a 60,000 character summary fit in 64,000 and still read back', async () => {
  const { findings, decideAll } = fullRecord();
  const result = await resultWith(findings);
  const record = decideAll(recordOf(result));
  const summary = `${renderSummaryComment(result).split('\n')[0]}\n${'s'.repeat(59_000)}`.padEnd(60_000, 's');
  expect(summary).toHaveLength(60_000);

  const body = attachRecord(summary, record, 64_000);
  expect(body.length).toBeLessThanOrEqual(64_000);
  const read = splitRecordedComment(body);
  expect(read).not.toBeNull();
  expect(read?.record.decisions).toEqual(record.decisions);
  expect(read?.record.earlier).toEqual(record.earlier);
  expect(
    read?.record.findings.map((f) => [f.id, f.risk, f.lens, f.file, f.lines, f.title, f.fingerprint]),
  ).toEqual(record.findings.map((f) => [f.id, f.risk, f.lens, f.file, f.lines, f.title, f.fingerprint]));
  // Both cuts are said out loud.
  expect(read?.summary.startsWith(summary.slice(0, 1_000))).toBe(true);
  expect(read?.summary).toMatch(/\(cut\)/);
  expect(visible(body)).toMatch(/shortened/);
  expect(visible(body)).toMatch(/cut/);
});

test('bodies are shortened before the summary is touched', async () => {
  const { findings, decideAll } = fullRecord();
  const result = await resultWith(findings);
  const record = decideAll(recordOf(result));
  const summary = `${renderSummaryComment(result).split('\n')[0]}\n## Rangefinder review\n\nshort`;
  const body = attachRecord(summary, record, 64_000);
  expect(body.length).toBeLessThanOrEqual(64_000);
  const read = splitRecordedComment(body);
  expect(read?.summary).toBe(summary);
  expect(read?.record.decisions).toEqual(record.decisions);
  expect(read?.record.findings.every((f, i) => f.body.length < (findings[i]?.body.length ?? 0))).toBe(true);
  expect(visible(body)).toMatch(/shortened/);
  expect(visible(body)).not.toMatch(/\(cut\)/);
});

test('a cut summary does not leave a code fence open over the decisions', async () => {
  const result = await resultWith([finding()]);
  const marker = renderSummaryComment(result).split('\n')[0];
  const summary = `${marker}\n## Rangefinder review\n\n\`\`\`ts\n${'const x = 1;\n'.repeat(4_000)}\`\`\`\ntail`;
  const body = attachRecord(summary, recordOf(result), 20_000);
  expect(body.length).toBeLessThanOrEqual(20_000);
  const read = splitRecordedComment(body);
  // The order is fixed: the record gives up its bodies before the summary gives up its tail.
  expect(read?.record.findings.map((f) => f.fingerprint)).toEqual([fingerprintOf(finding())]);
  const fences = (read?.summary ?? '').split('\n').filter((l) => /^\s*(```|~~~)/.test(l)).length;
  expect(fences % 2).toBe(0);
  expect(read?.summary).toMatch(/\(cut\)/);
});

test('whatever the limit, the result fits and reads back, or attachRecord refuses: it never writes half a record', async () => {
  const { findings, decideAll } = fullRecord();
  const result = await resultWith(findings);
  const record = decideAll(recordOf(result));
  const summary = renderSummaryComment(result);
  let fitted = 0;
  for (const max of [0, 10, 500, 5_000, 20_000, 30_000, 40_000, 50_000, 60_000, 64_000, 500_000]) {
    let body: string;
    try {
      body = attachRecord(summary, record, max);
    } catch (error) {
      expect(error).toBeInstanceOf(RecordError);
      continue;
    }
    fitted += 1;
    expect(body.length).toBeLessThanOrEqual(max);
    const read = splitRecordedComment(body);
    expect(read?.record.decisions).toEqual(record.decisions);
    expect(read?.record.findings.map((f) => f.fingerprint)).toEqual(
      record.findings.map((f) => f.fingerprint),
    );
  }
  expect(fitted).toBeGreaterThanOrEqual(5);
  expect(splitRecordedComment(attachRecord(summary, record, 500_000))).toEqual({ summary, record });
});

test('attachRecord refuses a summary that could be mistaken for a record, and a record that is not valid', async () => {
  const result = await resultWith([finding()]);
  const record = recordOf(result);
  const summary = renderSummaryComment(result);
  const line = attachRecord(summary, record, 64_000).split('\n').at(-1);
  expect(() => attachRecord(`${summary}\n${DECISIONS_DELIMITER}`, record, 64_000)).toThrow(RecordError);
  expect(() => attachRecord(`${summary}\n${line}`, record, 64_000)).toThrow(RecordError);
  expect(() => attachRecord(summary, { ...record, version: 2 } as never, 64_000)).toThrow(RecordError);
});

test('a declined finding, kept as a comment or dismissed, needs a reason with a visible character; a must fix and an undo need none', async () => {
  const record = recordOf(await resultWith(THREE));
  const key = fp(record, 'H1');
  for (const kind of ['comment', 'dismissed'] as const) {
    for (const blank of ['', '   ', '\u200b\u200b', '\u2060\u00ad', '\n\t']) {
      expect(() => decide(record, key, by('Sam Okoro', kind, blank))).toThrow(RecordError);
    }
    const kept = decide(record, key, by('Sam Okoro', kind, 'The queue retries it'));
    expect(kept.decisions[key]).toMatchObject({ decision: kind, note: 'The queue retries it' });
  }
  expect(decide(record, key, by('Sam Okoro', 'must-fix')).decisions[key]?.decision).toBe('must-fix');
  const decided = decide(record, key, by('Sam Okoro', 'must-fix'));
  expect(decide(decided, key, null).decisions).toEqual({});
});

test('records already on pull requests, with a comment decision and no reason, still read', async () => {
  const record = recordOf(await resultWith(THREE));
  const key = fp(record, 'H1');
  const old = {
    ...record,
    decisions: { [key]: { decision: 'comment', note: '', by: 'Sam Okoro', at: '2026-11-20T09:00:00.000Z' } },
  };
  expect(ReviewRecordSchema.safeParse(old).success).toBe(true);
});
