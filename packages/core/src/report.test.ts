import { describe, expect, it } from 'vitest';
import {
  columnSays,
  mdText,
  periodDays,
  REPORT_BANNER,
  type Report,
  type ReportLine,
  ReportSchema,
  reportMarkdown,
  reportPeriod,
  reportPlain,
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
  period: { since: '2026-11-16T00:00:00.000Z', until: '2026-11-23T00:00:00.000Z', note: null },
  team: 'claims',
  unknown: null,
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
    unlisted: [],
    rework: 'Rework in the same period: 1 defect raised; 0 moves backwards; 0 slices reopened after release.',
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
  it('is, unless chosen, the last whole week: Monday to Sunday in UTC, so no delivery is ever listed twice', () => {
    expect(reportPeriod(now, undefined)).toEqual({
      since: new Date('2026-11-16T00:00:00.000Z'),
      until: new Date('2026-11-23T00:00:00.000Z'),
    });
    // Run on the same weekday a week later, the next period starts where this one ended.
    const next = reportPeriod(new Date('2026-12-02T09:00:00.000Z'), undefined);
    expect(next?.since).toEqual(new Date('2026-11-23T00:00:00.000Z'));
  });
  it('takes a day to start from, and then runs to now', () => {
    expect(reportPeriod(now, '2026-11-02')).toEqual({
      since: new Date('2026-11-02T00:00:00.000Z'),
      until: now,
    });
  });
  it('refuses a day that is none, is in the future, or is further back than the history is ever read', () => {
    expect(reportPeriod(now, 'yesterday')).toBeNull();
    expect(reportPeriod(now, '2026-13-45')).toBeNull();
    expect(reportPeriod(now, '2026-11-26')).toBeNull();
    expect(reportPeriod(now, '2026-01-01')).toBeNull();
    expect(reportPeriod(now, '2026-05-25')).not.toBeNull();
  });
  it('says the days a period covers, the last of them included', () => {
    expect(periodDays({ since: '2026-11-16T00:00:00.000Z', until: '2026-11-23T00:00:00.000Z' })).toBe(
      '2026-11-16 to 2026-11-22',
    );
    expect(periodDays({ since: '2026-11-02T00:00:00.000Z', until: '2026-11-25T09:00:00.000Z' })).toBe(
      '2026-11-02 to 2026-11-25',
    );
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
    expect(text).toContain('# Report for claims: 2026-11-16 to 2026-11-22');
    // Rework sits directly under what was delivered, for the same period.
    expect(text).toMatch(
      /"A customer who has bought gets the policy by email\."\n\nRework in the same period: 1 defect raised/,
    );
    expect(text).toContain('_Read at 2026-11-25 09:00 UTC._');
    // B2: a generated document says when it was drawn and what from, directly under that line.
    expect(text).toContain(
      '_Read at 2026-11-25 09:00 UTC._\n\n_Drawn from the tracker: its tickets, the history of their status changes, and the notes Rangefinder keeps on them. Nobody writes this by hand, and no copy is kept: an older copy is as old as the time above._',
    );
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

  it('marks a date that has passed as overdue', () => {
    const text = reportMarkdown(
      report({
        decisionsNeeded: { lines: [line({ by: '2026-11-20' }), line({ by: '2026-11-25' })], notes: [] },
      }),
    );
    expect(text).toContain('By 2026-11-20 (overdue).');
    // The day the report was made is not past.
    expect(text).toContain('By 2026-11-25.');
  });

  it('says so under the heading when the period asked for was not the period covered', () => {
    const text = reportMarkdown(
      report({
        period: {
          since: '2026-11-16T00:00:00.000Z',
          until: '2026-11-23T00:00:00.000Z',
          note: 'Asked for from 2026-06-01; the history is read from 2026-08-31.',
        },
      }),
    );
    expect(text).toMatch(
      /^# Report for claims: 2026-11-16 to 2026-11-22\n\n_Asked for from 2026-06-01; the history is read from 2026-08-31\._/,
    );
  });

  it('names by key and date the slices known only from the history', () => {
    const text = reportMarkdown(
      report({
        delivered: {
          groups: [],
          notSwitchedOn: null,
          unlisted: [
            line({
              rule: 'delivered-unlisted',
              ref: { kind: 'slice', key: 'CLAIM-85', title: '', url: null },
              says: 'Released on 2026-11-18.',
              quoted: [],
              by: undefined,
            }),
          ],
          rework: 'Rework in the same period: n/a.',
          notes: [],
        },
      }),
    );
    expect(text).toContain('### Released, and no longer listed by the tracker');
    expect(text).toContain('- **CLAIM-85**: Released on 2026-11-18.');
    expect(text).not.toContain('Nothing was released in the period.');
  });

  it('does not say "nothing" for a part whose note says it is not known', () => {
    const text = reportMarkdown(
      report({ inProgress: { lines: [], notes: ['What is in progress is not known for this team.'] } }),
    );
    expect(text).not.toContain('Nothing is being worked on.');
    expect(text).toContain('What is in progress is not known for this team.');
  });

  it('as plain text has no markup and no escapes: an ampersand stays an ampersand', () => {
    const text = reportPlain(
      report({
        decisionsNeeded: { lines: [line({ quoted: ['Terms & conditions [draft] <v2>'] })], notes: [] },
      }),
    );
    expect(text).toContain('Report for claims: 2026-11-16 to 2026-11-22');
    expect(text).toContain(
      'CLAIM-2 See the status of a claim: An open question whose answer would change what gets built. "Terms & conditions [draft] <v2>" By 2026-12-01.',
    );
    expect(text).not.toMatch(/&amp;|\*\*|\\|^#/m);
    // One line each, whatever a ticket held.
    expect(reportPlain(report({ team: 'a\nb' }))).toContain('Report for a b:');
  });

  it('says what is missing instead of leaving it out', () => {
    const text = reportMarkdown(
      report({
        missing: ['The history could not be read.'],
        delivered: {
          groups: [],
          notSwitchedOn: null,
          unlisted: [],
          rework: 'Rework in the same period: n/a.',
          notes: ['Which slices were released is not known.'],
        },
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
          unlisted: [line({ ref: { kind: 'slice', key: evil, title: '', url: null } })],
          rework: 'Rework in the same period: n/a.',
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
        // A line whose words were changed keeps the link to the ticket it came from.
        { text: 'Approvals over the limit go to the claims manager', ref: line().ref },
      ],
    });
    expect(text).toContain('- Choose a vendor for \\[SMS\\]\\(https\\://evil.example\\) by Friday');
    expect(text).not.toContain('Who approves a claim over the limit?');
    expect(text).toContain('- We dropped the pilot.');
    expect(text).toContain(
      '- **[CLAIM-2](https://jira.example/browse/CLAIM-2)** Approvals over the limit go to the claims manager',
    );
    expect(text).toContain('Decided on 2026-11-20. "Use the old export"');
  });

  it('is a report only in the shape it knows', () => {
    expect(ReportSchema.safeParse(report()).success).toBe(true);
    expect(ReportSchema.safeParse({ ...report(), people: [] }).success).toBe(false);
  });
});

describe('gate comments in the report', () => {
  const gateComments = {
    gates: [
      { id: 'ready-conditions', name: 'Ready conditions' },
      { id: 'column-limit', name: 'Column limit' },
    ],
    weeks: [
      { week: '2026-11-16', counts: {} },
      { week: '2026-11-23', counts: { 'column-limit': 2, 'ready-conditions': 1 } },
    ],
    notes: ['Counted from the gate logs on the slices.'],
  };

  it('are counted by week and by gate, after the five parts, with a nought said as none', () => {
    const text = reportMarkdown(report({ gateComments }));
    expect(text).toContain('## Gate comments');
    expect(text).toContain(
      'Moves that broke a gate and went ahead with a comment, by week and by gate. A count for the team, never by person.',
    );
    expect(text).toContain('- Week of 2026-11-16: none.');
    expect(text).toContain('- Week of 2026-11-23: Ready conditions 1, Column limit 2.');
    expect(text).toContain('_Counted from the gate logs on the slices._');
    expect(text.indexOf('## Gate comments')).toBeGreaterThan(text.indexOf('## 5. What has changed'));
    expect(text.indexOf('## Gate comments')).toBeLessThan(text.indexOf('## Trends'));
    expect(reportPlain(report({ gateComments }))).toContain(
      'Week of 2026-11-23: Ready conditions 1, Column limit 2.',
    );
  });

  it('says the column limit overruns by week as a trend to look at, never a reason to raise limits', () => {
    const text = reportMarkdown(report({ gateComments }));
    expect(text).toContain('Moves past a column limit, by week: 2026-11-16 none, 2026-11-23 2.');
    expect(text).toContain('Repeated overruns are a trend to look at, not a reason to raise a limit.');
    // Not said where the column limit gate is not among those counted.
    const without = reportMarkdown(
      report({
        gateComments: { ...gateComments, gates: [{ id: 'ready-conditions', name: 'Ready conditions' }] },
      }),
    );
    expect(without).not.toContain('Moves past a column limit');
  });

  it('a report with no such count says nothing of gates, and the shape has no place for a name', () => {
    expect(reportMarkdown(report())).not.toContain('Gate comments');
    expect(
      ReportSchema.safeParse(
        report({
          gateComments: { ...gateComments, weeks: [{ week: '2026-11-23', counts: {}, by: 'Ada' }] } as never,
        }),
      ).success,
    ).toBe(false);
    expect(ReportSchema.safeParse(report({ gateComments })).success).toBe(true);
  });
});

describe('released and not decided in the report', () => {
  const releasedNotDecided = {
    weeks: [
      { week: '2026-11-16', count: 0 },
      { week: '2026-11-23', count: 3 },
    ],
    notes: ['Slices in Released with no Learn decision at the end of each week of the period.'],
  };

  it('is counted by week, after the five parts and before the trends', () => {
    const text = reportMarkdown(report({ releasedNotDecided }));
    expect(text).toContain('## Released and not decided');
    expect(text).toContain(
      'Slices in Released with no Learn decision (continue, change or stop), at the end of each week. Released is not done. A count for the team, never by person.',
    );
    expect(text).toContain('- Week of 2026-11-16: 0.');
    expect(text).toContain('- Week of 2026-11-23: 3.');
    expect(text.indexOf('## Released and not decided')).toBeGreaterThan(
      text.indexOf('## 5. What has changed'),
    );
    expect(text.indexOf('## Released and not decided')).toBeLessThan(text.indexOf('## Trends'));
    expect(reportPlain(report({ releasedNotDecided }))).toContain('Week of 2026-11-23: 3.');
  });

  it('a report without it says nothing of it, and the shape has no place for a name or a slice', () => {
    expect(reportMarkdown(report())).not.toContain('Released and not decided');
    expect(
      ReportSchema.safeParse(
        report({
          releasedNotDecided: { ...releasedNotDecided, weeks: [{ week: '2026-11-23', count: 1, by: 'Ana' }] },
        }),
      ).success,
    ).toBe(false);
  });
});
