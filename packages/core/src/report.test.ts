import { describe, expect, it } from 'vitest';
import {
  columnSays,
  mdText,
  REPORT_BANNER,
  type Report,
  type ReportLine,
  ReportSchema,
  reportMarkdown,
  reportPeriod,
} from './report.js';

const line = (more: Partial<ReportLine> = {}): ReportLine => ({
  rule: 'open-question',
  ref: {
    kind: 'slice',
    key: 'CLAIM-2',
    title: 'See the status of a claim',
    url: 'https://jira.example/browse/CLAIM-2',
  },
  says: 'An open question whose answer would change what gets built.',
  quoted: ['Who approves a claim over the limit?', 'Who would know: the claims manager'],
  by: '2026-12-01',
  ...more,
});

const report = (more: Partial<Report> = {}): Report => ({
  period: { since: '2026-11-16T00:00:00.000Z', until: '2026-11-25T09:00:00.000Z' },
  team: 'claims',
  generatedAt: '2026-11-25T09:00:00.000Z',
  delivered: {
    groups: [
      {
        feature: 'Get a quote and buy',
        lines: [
          line({
            rule: 'delivered',
            ref: { kind: 'slice', key: 'QUOTE-6', title: 'Email a copy of the policy', url: null },
            says: 'Released on 2026-11-17.',
            quoted: ['A customer who has bought gets the policy by email.'],
            by: undefined,
          }),
        ],
      },
    ],
    notSwitchedOn: null,
    notes: [],
  },
  inProgress: { lines: [], notes: [] },
  forecast: { basis: 'From 12 whole weeks.', why: null, lines: [], notes: [] },
  decisionsNeeded: { lines: [line()], notes: [] },
  changed: { lines: [], notes: [] },
  trends: [{ label: 'Slices released', word: 'steady', says: '7 then 6 slices.' }],
  missing: [],
  ...more,
});

describe('the report period', () => {
  const now = new Date('2026-11-25T09:00:00.000Z');
  it('is, unless chosen, from the start of the last whole week (a Monday in UTC) to now', () => {
    expect(reportPeriod(now, undefined)).toEqual({
      since: new Date('2026-11-16T00:00:00.000Z'),
      until: now,
    });
  });
  it('takes a day to start from', () => {
    expect(reportPeriod(now, '2026-11-02')?.since.toISOString()).toBe('2026-11-02T00:00:00.000Z');
  });
  it('refuses a day that is none, is in the future, or is further back than the history reaches', () => {
    expect(reportPeriod(now, 'yesterday')).toBeNull();
    expect(reportPeriod(now, '2026-13-45')).toBeNull();
    expect(reportPeriod(now, '2026-11-26')).toBeNull();
    expect(reportPeriod(now, '2026-01-01')).toBeNull();
    expect(reportPeriod(now, '2026-05-25')).not.toBeNull();
  });
});

describe('text from a ticket in Markdown', () => {
  it('is only ever text: nothing in it can be a link, markup, a tag, a table or a mention', () => {
    const hostile =
      '[click](https://evil.example) <img src=x onerror=alert(1)> **bold** | cell `code` # h @all www.evil.example';
    const out = mdText(hostile);
    expect(out).not.toMatch(/(?<!\\)[[\]()<>*`|#@]/);
    expect(out).not.toMatch(/(?<!\\):\/\//);
    expect(out).toContain('\\[click\\]');
  });
  it('is one line, with nothing invisible, and bounded', () => {
    expect(mdText('one\ntwo‮​three\r\n# four')).toBe('one two three \\# four');
    expect(mdText('x'.repeat(5000)).length).toBe(400);
  });
});

describe('a column in words', () => {
  it('says one task as one task, and what is over or at its limit', () => {
    const column = { stage: 'in-review' as const, count: 1, limit: null, state: 'under' };
    expect(columnSays(column, 'task')).toBe('In review: 1 task, and no limit.');
    expect(columnSays({ ...column, defects: 1 }, 'task')).toBe('In review: 1 defect, and no limit.');
    expect(columnSays({ ...column, count: 3 }, 'slice')).toBe('In review: 3 slices, and no limit.');
    expect(columnSays({ ...column, count: 0 }, 'task')).toBe('In review: none, and no limit.');
    expect(columnSays({ stage: 'in-build', count: 5, limit: 4, state: 'over', defects: 2 }, 'task')).toBe(
      'In build: 5 of 4 tasks and defects, over the limit.',
    );
  });
});

describe('the report as Markdown', () => {
  it('has the five parts in order, the trends, and the banner once', () => {
    const text = reportMarkdown(report());
    const headings = text.split('\n').filter((one) => one.startsWith('## '));
    expect(headings).toEqual([
      '## 1. Delivered',
      '## 2. In progress',
      '## 3. Forecast',
      '## 4. Decisions needed from you',
      '## 5. What has changed',
      '## Trends',
    ]);
    expect(text.split(REPORT_BANNER).length - 1).toBe(1);
    expect(text).toContain('# Report for claims: 2026-11-16 to 2026-11-25');
    expect(text).toContain('### Get a quote and buy');
    expect(text).toContain(
      '- **QUOTE-6** Email a copy of the policy: Released on 2026-11-17. "A customer who has bought gets the policy by email."',
    );
    expect(text).toContain(
      '- **[CLAIM-2](https://jira.example/browse/CLAIM-2)** See the status of a claim: An open question whose answer would change what gets built. "Who approves a claim over the limit?" "Who would know: the claims manager" By 2026-12-01.',
    );
    expect(text).toContain('- Slices released: steady. 7 then 6 slices.');
    expect(text.endsWith('\n')).toBe(true);
  });

  it("names a release by its name, never by the tracker's id for it", () => {
    const text = reportMarkdown(
      report({
        decisionsNeeded: {
          lines: [
            line({
              ref: { kind: 'release', key: 'rel-10012', title: '2026.12', url: null },
              says: 'Due.',
              quoted: [],
            }),
          ],
          notes: [],
        },
      }),
    );
    expect(text).toContain('- **Release 2026.12**: Due. By 2026-12-01.');
    expect(text).not.toContain('rel-10012');
  });

  it('says so where a part holds nothing, and where no date is known', () => {
    const text = reportMarkdown(report({ decisionsNeeded: { lines: [line({ by: null })], notes: [] } }));
    expect(text).toContain('No date known.');
    expect(text).toMatch(/## 5\. What has changed\n\n[^\n]+\n\nNothing recorded in the period\./);
  });

  it('says what is missing instead of leaving it out', () => {
    const text = reportMarkdown(
      report({
        missing: ['The history could not be read.'],
        delivered: { groups: [], notSwitchedOn: null, notes: ['Which slices were released is not known.'] },
      }),
    );
    expect(text).toContain('Which slices were released is not known.');
    expect(text).toContain('## What this report could not read');
    expect(text).toContain('- The history could not be read.');
  });

  it('neutralises every piece of text from a ticket, wherever it stands', () => {
    const evil = '](https://evil.example) <script>alert(1)</script> **x** @everyone\n## Injected';
    const text = reportMarkdown(
      report({
        team: evil,
        delivered: {
          groups: [
            {
              feature: evil,
              lines: [line({ ref: { kind: 'slice', key: evil, title: evil, url: null }, quoted: [evil] })],
            },
          ],
          notSwitchedOn: [line({ quoted: [evil] })],
          notes: [evil],
        },
        decisionsNeeded: { lines: [line({ quoted: [evil, evil] })], notes: [] },
        changed: {
          lines: [line({ ref: { kind: 'release', key: '10001', title: evil, url: null }, quoted: [evil] })],
          notes: [evil],
        },
        missing: [evil],
      }),
    );
    expect(text).not.toContain('<script>');
    expect(text).not.toContain('](https://evil.example)');
    expect(text).not.toMatch(/^## Injected/m);
    expect(text).not.toMatch(/(?<!\\)@everyone/);
    expect(text).not.toMatch(/(?<!\\)\*\*x/);
    // The only links are those the report itself made, to an address that passed the link check.
    const links = [...text.matchAll(/(?<!\\)\]\(([^)]*)\)/g)].map((found) => found[1]);
    expect(new Set(links)).toEqual(new Set(['https://jira.example/browse/CLAIM-2']));
  });

  it('never links to an address that is not a plain https one', () => {
    for (const url of ['javascript:alert(1)', 'http://jira.example/x', 'https://user@jira.example/x']) {
      const made = ReportSchema.safeParse(
        report({
          decisionsNeeded: {
            lines: [line({ ref: { kind: 'slice', key: 'A-1', title: 't', url } })],
            notes: [],
          },
        }),
      );
      expect(made.success).toBe(false);
    }
  });

  it("puts the preparer's own lines in parts 4 and 5 in place of the ones made, as text", () => {
    const text = reportMarkdown(report(), {
      decisionsNeeded: [{ text: 'Choose a vendor for [SMS](https://evil.example) by Friday' }],
      changed: [
        line({
          rule: 'decision',
          says: 'Decided on 2026-11-20.',
          quoted: ['Use the old export'],
          by: undefined,
        }),
        { text: 'We dropped the pilot.' },
      ],
    });
    expect(text).toContain('- Choose a vendor for \\[SMS\\]\\(https\\://evil.example\\) by Friday');
    expect(text).not.toContain('Who approves a claim over the limit?');
    expect(text).toContain('- We dropped the pilot.');
    expect(text).toContain('Decided on 2026-11-20. "Use the old export"');
  });

  it('is a report only in the shape it knows', () => {
    expect(ReportSchema.safeParse(report()).success).toBe(true);
    expect(ReportSchema.safeParse({ ...report(), people: [] }).success).toBe(false);
  });
});
