import {
  doraMeasures,
  type FlowResponse,
  flowMeasures,
  forecast,
  historySince,
  REPORT_BANNER,
  type Report,
  type ReportLine,
  type Stage,
  type StageHistory,
} from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { ReportingPage } from './ReportingPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const now = new Date('2026-11-25T09:00:00.000Z');
const monday = Date.parse('2026-11-23T00:00:00.000Z');
const since = historySince(now, 12);

const released = (key: string, at: number): StageHistory => ({
  key,
  kind: 'slice',
  owningTeam: 'claims',
  transitions: (
    [
      ['committed', at - 6 * DAY],
      ['in-build', at - 4 * DAY],
      ['released', at],
    ] as Array<[Stage, number]>
  ).map(([stage, ms]) => ({ stage, at: new Date(ms).toISOString() })),
});
const history: StageHistory[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((week) => released(`A-${week}`, monday - week * WEEK + DAY)),
  {
    key: 'B-1',
    kind: 'slice',
    owningTeam: 'claims',
    transitions: [{ stage: 'in-build', at: new Date(monday - 9 * DAY).toISOString() }],
  },
];
const measured = flowMeasures({
  history,
  since,
  now,
  limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
  countBy: 'slice',
  defectsRead: true,
});
const evil = '<img src=x onerror=alert(1)>';

const flow = (more: Partial<FlowResponse> = {}): FlowResponse => ({
  team: null,
  generatedAt: now.toISOString(),
  flow: measured,
  columns: [
    { stage: 'ready', count: 1, limit: 6, state: 'under' },
    { stage: 'in-build', count: 5, limit: 4, state: 'over', defects: 1 },
    { stage: 'in-review', count: 0, limit: null, state: 'under' },
    { stage: 'handover', count: 0, limit: null, state: 'under' },
    { stage: 'in-testing', count: 3, limit: 3, state: 'at' },
  ],
  countBy: 'task',
  dora: doraMeasures(null, { since, until: now }),
  forecast: forecast({ weekly: [1, 1, 1, 1, 1, 1, 1, 1, 1], count: 2, from: now }),
  queue: [
    { key: 'B-1', title: `Track a claim ${evil}`, stage: 'in-build', url: null },
    { key: 'B-2', title: 'Withdraw a claim', stage: 'ready', url: null },
  ],
  notes: [],
  missing: [],
  ...more,
});

const line = (more: Partial<ReportLine> = {}): ReportLine => ({
  rule: 'open-question',
  ref: {
    kind: 'slice',
    key: 'CLAIM-2',
    title: `See a claim ${evil}`,
    url: 'https://jira.example/browse/CLAIM-2',
  },
  says: 'An open question whose answer would change what gets built.',
  quoted: ['Who approves a claim over the limit?', 'Who would know: Head of claims'],
  by: '2026-12-01',
  ...more,
});
const report = (more: Partial<Report> = {}): { report: Report } => ({
  report: {
    period: { since: '2026-11-16T00:00:00.000Z', until: '2026-11-23T00:00:00.000Z', note: null },
    team: null,
    unknown: null,
    generatedAt: now.toISOString(),
    delivered: {
      groups: [
        {
          feature: 'Get a quote and buy',
          lines: [
            line({
              rule: 'delivered',
              ref: { kind: 'slice', key: 'QUOTE-6', title: 'Email a copy of the policy', url: null },
              says: 'Released on 2026-11-17.',
              quoted: ['A customer gets the policy by email.'],
              by: undefined,
            }),
          ],
        },
      ],
      notSwitchedOn: null,
      unlisted: [],
      rework:
        'Rework in the same period: 1 defect raised; 0 moves back to an earlier stage; 0 slices reopened after release.',
      notes: [],
    },
    inProgress: {
      lines: [
        {
          rule: 'column',
          ref: null,
          says: 'In build: 5 of 4 tasks and defects, over the limit.',
          quoted: [],
        },
      ],
      notes: [],
    },
    forecast: {
      basis: 'From the slices released in each of the last 9 whole weeks.',
      why: null,
      lines: [],
      notes: [],
    },
    decisionsNeeded: {
      lines: [
        line(),
        line({
          rule: 'release-undecided',
          ref: { kind: 'release', key: 'rel-1', title: '2026.12', url: null },
          says: 'Due on 2026-12-03. No decision to release, or not to, is recorded on its 1 slice.',
          quoted: [],
          by: '2026-12-03',
        }),
      ],
      notes: [],
    },
    changed: {
      lines: [
        line({
          rule: 'decision',
          says: 'Decided on 2026-11-20.',
          quoted: ['Use the old export', 'Recorded by Asha Rao'],
          by: undefined,
        }),
      ],
      notes: [],
    },
    trends: [{ label: 'Slices released', word: 'steady', says: '4 then 4: slices.' }],
    missing: [],
    ...more,
  },
});

function show(modules: Record<string, boolean> = { reporting: true }) {
  return render(
    <MemoryRouter initialEntries={['/reporting']}>
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, ...modules }}>
        <ReportingPage />
      </ModulesContext.Provider>
    </MemoryRouter>,
  );
}
/** Answers each request by its address, however many times it is asked. */
function serve(answers: { flow?: unknown; report?: unknown; gates?: unknown } = {}) {
  const asked: string[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    asked.push(path);
    if (path.startsWith('/api/reporting/flow')) return jsonResponse(200, answers.flow ?? flow());
    if (path.startsWith('/api/reporting/report')) return jsonResponse(200, answers.report ?? report());
    if (path.startsWith('/api/reporting/gates') && answers.gates !== undefined) {
      return jsonResponse(200, answers.gates);
    }
    return jsonResponse(404, { error: 'not_found' });
  });
  return asked;
}
const markdown = (): string =>
  screen.getByRole('region', { name: 'The report as Markdown' }).textContent ?? '';

afterEach(() => {
  forgetEverything();
  vi.restoreAllMocks();
});

describe('the Reporting page', () => {
  it('says the module is switched off, and asks the server for nothing, when it is', () => {
    const fetchMock = mockFetch();
    show({ reporting: false });
    expect(screen.getByText(/Reporting is switched off for this deployment/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says once that these are measures of the system, not targets and never per person', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    expect(screen.getAllByText(REPORT_BANNER)).toHaveLength(1);
  });

  it('draws each weekly measure as a small chart whose numbers are also a table and in its name', async () => {
    serve();
    show();
    const chart = await screen.findByRole('img', { name: /^Slices released each week/ });
    // The numbers are in the chart's own name, so nothing depends on seeing it or on its colours.
    expect(chart).toHaveAccessibleName(/oldest first: not known, not known, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1\./);
    // In a part that folds away: there for whoever opens it, and for a screen reader.
    const table = screen.getByRole('table', { name: 'Throughput each week', hidden: true });
    expect(within(table).getAllByRole('row', { hidden: true })).toHaveLength(13);
    expect(within(table).getAllByRole('cell', { name: 'not known', hidden: true }).length).toBeGreaterThan(0);
    // Every bar carries its number as text.
    expect(chart.querySelectorAll('text.chart-value').length).toBe(10);
    // No chart is told apart by colour alone: none sets a colour that is not the page's own.
    for (const svg of document.querySelectorAll('svg.chart')) {
      expect(svg.innerHTML).not.toMatch(/fill="#|stroke="#|rgb\(/);
    }
  });

  it('holds work in progress against each limit in words, and says when it cannot be', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'Work in progress' });
    expect(screen.getAllByText(/In build: 5 of 4 tasks and defects, over the limit/).length).toBeGreaterThan(
      0,
    );
    // The limit is a dashed line with the word beside it, and is in the chart's name.
    // The charts fold away on a phone (and here, where no screen size is known): there, but folded.
    expect(
      screen.getByRole('img', {
        name: /^In build: slices and defects at the end of each week.*The limit is 4\.$/,
        hidden: true,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('limit 4')).toBeInTheDocument();
  });

  it('gives cycle time as a median and an 85th percentile with the count it rests on, or n/a and why', async () => {
    serve();
    show();
    expect(
      await screen.findByText(
        /The slice's, from committed to released: median 6 days, 85th percentile 6 days, from 9 slices/,
      ),
    ).toBeVisible();
    // The team's clock starts at in build, not at ready.
    expect(
      screen.getByText(
        /The team's, from planning to proved: median 4 days, 85th percentile 4 days, from 9 slices/,
      ),
    ).toBeVisible();
  });

  it('shows the five DORA measures as n/a with what each would need, and what stands beside it', async () => {
    serve();
    show();
    const table = await screen.findByRole('table', { name: 'The DORA measures' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(6);
    expect(within(table).getAllByText(/^n\/a: needs /)).toHaveLength(5);
    expect(within(table).getByText('Change lead time')).toBeVisible();
    expect(within(table).getByText(/the time from committed to released/)).toBeVisible();
  });

  it('gives the forecast as two dates for each slice, never one, with text from the tracker as text', async () => {
    serve();
    show();
    const table = await screen.findByRole('table', { name: 'Forecast' });
    const row = within(table).getByRole('row', { name: /B-1/ });
    // Half the trials by one date; the 85-in-a-hundred cell is never a second copy of it.
    expect(within(row).getAllByText(/^\d{4}-\d{2}-\d{2}$/)).toHaveLength(1);
    expect(within(row).getByRole('link', { name: 'B-1' })).toHaveAttribute('href', '/slices/B-1');
    expect(row).toHaveTextContent(evil);
    expect(document.querySelector('img')).toBeNull();
  });

  it('says what could not be read in place of the measures', async () => {
    serve({
      flow: flow({
        flow: null,
        forecast: null,
        queue: [],
        missing: ['The history of the tracker could not be read.'],
      }),
    });
    show();
    expect(await screen.findByText('The history of the tracker could not be read.')).toBeVisible();
    expect(screen.queryByRole('img', { name: /Slices released/ })).not.toBeInTheDocument();
    // Never a nought in place of what is not known.
    expect(screen.queryByText(/^0 slices/)).not.toBeInTheDocument();
  });

  it('shows the report in its five parts, each line linked to what it came from', async () => {
    serve();
    show();
    for (const name of [
      '1. Delivered',
      '2. In progress',
      '3. Forecast',
      '4. Decisions needed from you',
      '5. What has changed',
      'Trends',
    ]) {
      expect(await screen.findByRole('heading', { name })).toBeVisible();
    }
    expect(screen.getByRole('link', { name: 'QUOTE-6' })).toHaveAttribute('href', '/slices/QUOTE-6');
    // A release has a page only where the release module is on: here it is plain words.
    expect(screen.queryByRole('link', { name: 'rel-1' })).not.toBeInTheDocument();
    // Once at the top of the page, and once in part 4.
    expect(screen.getAllByText('"Who approves a claim over the limit?"').length).toBeGreaterThan(1);
    // Two dated decisions, each said at the top of the page and in part 4.
    expect(screen.getAllByText(/^By 2026-12-0\d\.$/)).toHaveLength(4);
    expect(document.querySelector('img')).toBeNull();
    expect(markdown()).toContain('## 4. Decisions needed from you');
    expect(markdown()).toContain('\\<img');
  });

  it('lets the person remove, change and add lines in parts 4 and 5, in the page only', async () => {
    const asked = serve();
    const user = userEvent.setup();
    show();
    const part = await screen.findByRole('region', { name: '4. Decisions needed from you' });
    expect(screen.getByText(/kept in this page only/)).toBeVisible();
    const before = asked.length;

    await user.click(within(part).getAllByRole('button', { name: /^Remove/ })[0] as HTMLElement);
    expect(within(part).queryByText('"Who approves a claim over the limit?"')).not.toBeInTheDocument();
    expect(markdown()).not.toContain('Who approves a claim over the limit?');
    expect(markdown()).toContain('No decision to release');

    // Pasted, since the test's typing reads square brackets as keys.
    await user.click(within(part).getByRole('textbox', { name: 'A line to add to part 4' }));
    await user.paste('Choose a vendor [now](https://evil.example)');
    await user.click(within(part).getByRole('button', { name: 'Add the line' }));
    expect(within(part).getByText('Choose a vendor [now](https://evil.example)')).toBeVisible();
    expect(markdown()).toContain('- Choose a vendor \\[now\\]\\(https\\://evil.example\\)');

    await user.click(within(part).getAllByRole('button', { name: /^Change/ })[0] as HTMLElement);
    const box = within(part).getByRole('textbox', { name: 'The line as it will read' });
    await user.clear(box);
    await user.type(box, 'decide by Thursday');
    await user.click(within(part).getByRole('button', { name: 'Keep the change' }));
    // The words are the person's; the release the line came from stays at its head.
    expect(markdown()).toContain('- **Release 2026.12** decide by Thursday');
    expect(markdown()).not.toContain('No decision to release');

    const changed = screen.getByRole('region', { name: '5. What has changed' });
    await user.click(within(changed).getByRole('button', { name: /^Remove/ }));
    expect(markdown()).toMatch(/## 5\. What has changed\n\n[^\n]+\n\nNothing recorded in the period\./);
    // None of it went anywhere.
    expect(asked.length).toBe(before);
  });

  it('copies the report as Markdown, and hands it over as a file through a Blob', async () => {
    serve();
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const made: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      made.push(blob);
      return 'blob:report';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    show();
    await user.click(await screen.findByRole('button', { name: 'Copy the report as Markdown' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain('## 1. Delivered');
    expect(await screen.findByText('Copied.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download the report' }));
    expect(made[0]?.type).toBe('text/markdown;charset=utf-8');
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:report');
  });

  it('hands the flow measures over as text or as JSON, made from what the page already holds', async () => {
    const asked = serve();
    const user = userEvent.setup();
    const made: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      made.push(blob);
      return 'blob:flow';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    show();
    await user.click(await screen.findByRole('button', { name: 'Download the measures as text' }));
    await user.click(screen.getByRole('button', { name: 'Download the measures as JSON' }));
    expect(made.map((blob) => blob.type)).toEqual([
      'text/plain;charset=utf-8',
      'application/json;charset=utf-8',
    ]);
    expect(await made[0]?.text()).toContain(REPORT_BANNER);
    expect(JSON.parse((await made[1]?.text()) ?? '')).toMatchObject({ team: null });
    expect(clicked).toHaveBeenCalledTimes(2);
    // Nothing more was asked of the server for either.
    expect(asked.filter((path) => path.startsWith('/api/reporting/flow'))).toHaveLength(1);
  });

  it('reads the report again for the day chosen to start from', async () => {
    const asked = serve();
    const user = userEvent.setup();
    show();
    const day = await screen.findByLabelText('From');
    await user.type(day, '2026-11-02');
    await user.click(screen.getByRole('button', { name: 'Make the report' }));
    await waitFor(() => expect(asked).toContain('/api/reporting/report?since=2026-11-02'));
  });

  it('says so when the day chosen is not one a report can start from', async () => {
    globalThis.fetch = vi.fn<typeof fetch>(async (input) =>
      String(input).startsWith('/api/reporting/flow')
        ? jsonResponse(200, flow())
        : jsonResponse(400, { error: 'bad_period' }),
    );
    show();
    expect(await screen.findByText(/A report cannot start from that day/)).toBeVisible();
  });

  it('is in the navigation only where the module is on', async () => {
    const me = (modules: Record<string, boolean>) => ({
      user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
      modules: { plan: false, review: false, boardSummary: false, ...modules },
    });
    globalThis.fetch = vi.fn<typeof fetch>(async (input) =>
      String(input) === '/api/me'
        ? jsonResponse(200, me({}))
        : jsonResponse(200, { slices: [], problems: [], teams: [], defaultTeam: null }),
    );
    const first = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await within(nav).findByRole('link', { name: 'Slices' });
    expect(within(nav).queryByRole('link', { name: 'Reporting' })).not.toBeInTheDocument();
    first.unmount();
    forgetEverything();
    globalThis.fetch = vi.fn<typeof fetch>(async (input) =>
      String(input) === '/api/me'
        ? jsonResponse(200, me({ reporting: true }))
        : jsonResponse(200, { slices: [], problems: [], teams: [], defaultTeam: null }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Reporting' })).toHaveAttribute('href', '/reporting');
  });

  // --- after review ---

  it('puts the decisions needed first, above the charts, each linked to part 4', async () => {
    serve();
    show();
    const first = await screen.findByRole('region', { name: 'Decisions needed from you (2)' });
    expect(
      within(first).getByText(/An open question whose answer would change what gets built/),
    ).toBeVisible();
    expect(within(first).getByRole('link', { name: 'See part 4 of the report' })).toHaveAttribute(
      'href',
      '#decisions-needed',
    );
    expect(document.getElementById('decisions-needed')).not.toBeNull();
    // Above the measures.
    const flowHeading = screen.getByRole('heading', { name: 'Flow' });
    expect(first.compareDocumentPosition(flowHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says when what is shown was read', async () => {
    serve();
    show();
    expect((await screen.findAllByText(/Read at 2026-11-25 09:00 UTC/)).length).toBeGreaterThan(0);
  });

  it('shows what weakens the figures beside them: under throughput, cycle time and work in progress', async () => {
    const caveat = '2 tickets have in their past "Waiting", a status that is not mapped.';
    serve({ flow: flow({ notes: [caveat] }) });
    show();
    await screen.findByRole('heading', { name: 'Throughput' });
    for (const name of ['Throughput', 'Cycle time', 'Work in progress']) {
      const section = screen.getByRole('heading', { name }).parentElement as HTMLElement;
      expect(within(section).getByText(caveat)).toBeInTheDocument();
    }
  });

  it('says beside a figure how many were left out of it', async () => {
    const weakened = structuredClone(measured);
    weakened.throughput.released.leftOut = 2;
    weakened.cycleTime.planningToTeamDone.leftOut =
      '3 slices left out: their histories show no entry into in build, so there is nowhere to start their clocks.';
    serve({ flow: flow({ flow: weakened }) });
    show();
    expect(
      await screen.findByText(
        /2 not counted: created already at or past released, so their histories show no entry/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/3 slices left out: their histories show no entry into in build/)).toBeVisible();
  });

  it('says n/a for defects, and draws no chart of noughts, where the tracker reads none', async () => {
    const none = flowMeasures({
      history,
      since,
      now,
      limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
      countBy: 'slice',
      defectsRead: false,
    });
    serve({ flow: flow({ flow: none }) });
    show();
    expect((await screen.findAllByText('n/a: this tracker reads no defects.')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('img', { name: /^Defects raised each week/ })).not.toBeInTheDocument();
  });

  it('shows the days an item was blocked, or that it is not known', async () => {
    const withBlocked = structuredClone(measured);
    const [first] = withBlocked.ageing.items;
    if (!first) throw new Error('nothing in flight');
    first.blockedDays = 2.5;
    serve({ flow: flow({ flow: withBlocked }) });
    show();
    const table = await screen.findByRole('table', { name: 'Items in flight by age' });
    expect(within(table).getByRole('columnheader', { name: 'Blocked days' })).toBeVisible();
    expect(within(table).getByRole('cell', { name: '2.5' })).toBeVisible();
  });

  it('keeps the work-in-progress charts in a part that folds, with the numbers now in its heading', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'Work in progress' });
    const fold = screen.getByText('Each week, column by column').closest('details');
    expect(fold).not.toBeNull();
    // What is in each column now is said whether or not the charts are open.
    expect(screen.getAllByText(/In build: 5 of 4 tasks and defects, over the limit/).length).toBeGreaterThan(
      0,
    );
  });

  it('shows rework under what was delivered, the period really covered, and what is overdue', async () => {
    serve({
      report: report({
        period: {
          since: '2026-11-16T00:00:00.000Z',
          until: '2026-11-23T00:00:00.000Z',
          note: 'The period asked for began on 2026-06-01. The history is read from 2026-08-31.',
        },
        decisionsNeeded: { lines: [line({ by: '2026-11-20' })], notes: [] },
      }),
    });
    show();
    expect(await screen.findByText(/^Rework in the same period: 1 defect raised/)).toBeVisible();
    expect(screen.getByText(/2026-11-16 to 2026-11-22, for every team/)).toBeVisible();
    expect(screen.getAllByText(/The period asked for began on 2026-06-01/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('By 2026-11-20 (overdue).').length).toBeGreaterThan(0);
    expect(markdown()).toContain('By 2026-11-20 (overdue).');
  });

  it('names the slices known only from the history, and never says nothing was released beside them', async () => {
    serve({
      report: report({
        delivered: {
          groups: [],
          notSwitchedOn: null,
          unlisted: [
            line({
              rule: 'delivered-unlisted',
              ref: { kind: 'slice', key: 'CLAIM-85', title: '', url: null },
              says: 'Released on 2026-11-18. Known from the history alone.',
              quoted: [],
              by: undefined,
            }),
          ],
          rework: 'Rework in the same period: n/a.',
          notes: [],
        },
      }),
    });
    show();
    expect(
      await screen.findByRole('heading', { name: 'Released, and no longer listed by the tracker' }),
    ).toBeVisible();
    expect(
      screen.getAllByText(/Released on 2026-11-18\. Known from the history alone\./).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Nothing was released in the period.')).not.toBeInTheDocument();
  });

  it('says a team is not known, never that it did nothing', async () => {
    const unknown =
      'Nothing is known for the team "Claims": no ticket carries that name. The teams that exist: claims, sales.';
    serve({
      flow: flow({ flow: null, columns: null, forecast: null, queue: [], missing: [unknown] }),
      report: report({
        team: 'Claims',
        unknown,
        delivered: {
          groups: [],
          notSwitchedOn: null,
          unlisted: [],
          rework: 'Rework in the same period: n/a: nothing is known for this team.',
          notes: [`What was delivered is not known for this team. ${unknown}`],
        },
        inProgress: { lines: [], notes: [`What is in progress is not known for this team. ${unknown}`] },
        forecast: { basis: '', why: 'n/a: nothing is known for this team.', lines: [], notes: [] },
        decisionsNeeded: { lines: [], notes: [] },
        changed: { lines: [], notes: [] },
        trends: [],
      }),
    });
    show();
    expect((await screen.findAllByText(/no ticket carries that name/)).length).toBeGreaterThan(0);
    for (const never of [
      'Nothing was released in the period.',
      'Nothing is being worked on.',
      'None found.',
      'Nothing recorded in the period.',
    ]) {
      expect(screen.queryByText(never)).not.toBeInTheDocument();
    }
    expect(screen.getAllByText('Not known for this team.').length).toBe(2);
    expect(screen.queryByRole('region', { name: /^Decisions needed from you/ })).not.toBeInTheDocument();
  });

  it("keeps the link to the ticket when a line's words are changed, on the page and in the Markdown", async () => {
    serve();
    const user = userEvent.setup();
    show();
    const part = await screen.findByRole('region', { name: '4. Decisions needed from you' });
    await user.click(within(part).getAllByRole('button', { name: /^Change/ })[0] as HTMLElement);
    const box = within(part).getByRole('textbox', { name: 'The line as it will read' });
    // What is changed is the line's words: the ticket it leads with is not typed over.
    expect((box as HTMLTextAreaElement).value).toMatch(
      /^An open question whose answer would change what gets built\./,
    );
    await user.clear(box);
    await user.click(box);
    await user.paste('Ask the claims manager by Friday');
    await user.click(within(part).getByRole('button', { name: 'Keep the change' }));
    expect(within(part).getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(markdown()).toContain(
      '- **[CLAIM-2](https://jira.example/browse/CLAIM-2)** Ask the claims manager by Friday',
    );
  });

  it('copies the report as plain text too, with no escapes and an ampersand left as it is', async () => {
    serve({
      report: report({
        decisionsNeeded: { lines: [line({ quoted: ['Terms & conditions [draft]'] })], notes: [] },
      }),
    });
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show();
    await user.click(await screen.findByRole('button', { name: 'Copy the report as plain text' }));
    const copied = writeText.mock.calls[0]?.[0] ?? '';
    expect(copied).toContain('"Terms & conditions [draft]"');
    expect(copied).not.toMatch(/&amp;|\\\[|\*\*/);
    expect(await screen.findByText('Copied as plain text.')).toBeVisible();
  });

  it('says in words what went wrong when the report could not be made or too many were asked for', async () => {
    for (const [status, error, words] of [
      [500, 'report_invalid', /could not be made: something in it did not fit/],
      [429, 'too_many_reports', /too many reports/i],
    ] as const) {
      forgetEverything();
      globalThis.fetch = vi.fn<typeof fetch>(async (input) =>
        String(input).startsWith('/api/reporting/flow')
          ? jsonResponse(200, flow())
          : jsonResponse(status, { error }),
      );
      const view = show();
      expect(await screen.findByText(words)).toBeVisible();
      view.unmount();
    }
  });

  it('gives the forecast as a range, says it is not a commitment, and never gives one date as if it were two', async () => {
    serve();
    show();
    expect(await screen.findByText(/not a commitment/)).toBeVisible();
    const table = screen.getByRole('table', { name: 'Forecast' });
    // One a week, every week: the history is too regular to give a range, and the table says so.
    expect(
      within(table).getAllByText(/the same week: the history was too regular to give a range/).length,
    ).toBeGreaterThan(0);
  });
});

describe('gate comments', () => {
  const gates = {
    team: null,
    generatedAt: '2026-11-26T09:00:00.000Z',
    gates: [
      { id: 'ready-conditions', name: 'Ready conditions' },
      { id: 'column-limit', name: 'Column limit' },
    ],
    weeks: [
      { week: '2026-11-09', counts: {} },
      { week: '2026-11-16', counts: { 'column-limit': 2 } },
      { week: '2026-11-23', counts: { 'column-limit': 1, 'ready-conditions': 3 } },
    ],
    slicesRead: 14,
    notes: ['Counted from the gate logs on the slices.'],
  };

  it('are counted by week and by gate, with a nought where there were none, and nobody is named', async () => {
    const asked = serve({ gates });
    show();
    const table = within(await screen.findByRole('region', { name: 'Gate comments by week' })).getByRole(
      'table',
    );
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Week starting', 'Ready conditions', 'Column limit']);
    expect(
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      ['0', '0'],
      ['0', '2'],
      ['3', '1'],
    ]);
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((cell) => cell.textContent),
    ).toEqual(['2026-11-09', '2026-11-16', '2026-11-23']);
    expect(screen.getByRole('heading', { level: 2, name: 'Gate comments' })).toBeVisible();
    expect(screen.getByText(/moves that broke a gate and went ahead with a comment/)).toBeVisible();
    expect(screen.getByText(/never by person/)).toBeVisible();
    expect(screen.getByText(/From the gate logs of 14 slices\./)).toBeVisible();
    expect(screen.getByText('Counted from the gate logs on the slices.')).toBeVisible();
    expect(asked.some((path) => path.startsWith('/api/reporting/gates'))).toBe(true);
    // There is no column, row or cell for a person.
    expect(table.textContent).not.toMatch(/who|by person|name/i);
  });

  it('a server that has no such count shows nothing of it, and no error', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Report' });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { level: 2, name: 'Gate comments' })).not.toBeInTheDocument(),
    );
  });
});

describe('spikes and enabling work on the Reporting page', () => {
  const withWork = flowMeasures({
    history: [
      ...history,
      {
        key: 'K-1',
        kind: 'spike',
        owningTeam: 'claims',
        transitions: [
          { stage: 'in-build', at: new Date(monday - WEEK + DAY).toISOString() },
          { stage: 'proved', at: new Date(monday - WEEK + 2 * DAY).toISOString() },
        ],
      },
      {
        key: 'K-2',
        kind: 'enabling',
        owningTeam: 'claims',
        transitions: [{ stage: 'in-build', at: new Date(monday - 8 * DAY).toISOString() }],
      },
    ],
    since,
    now,
    limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    countBy: 'slice',
    defectsRead: true,
  });

  it('are counted apart from slices, and the page says so in words and in the table', async () => {
    serve({ flow: flow({ flow: withWork }) });
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    expect(
      screen.getByText(
        'Spikes and enabling work reaching proved: 1 in the window. Counted apart: they are in no count of slices.',
      ),
    ).toBeVisible();
    const table = screen.getByRole('table', { name: 'Throughput each week', hidden: true });
    expect(
      within(table).getByRole('columnheader', {
        name: 'Spikes and enabling work reaching proved',
        hidden: true,
      }),
    ).toBeInTheDocument();
  });

  it('one that is ageing in a column says what it is, and is never called a defect', async () => {
    serve({ flow: flow({ flow: withWork }) });
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    const row = screen.getByRole('rowheader', { name: /K-2/, hidden: true });
    expect(row).toHaveTextContent('K-2 (enabling work)');
    expect(row).not.toHaveTextContent('defect');
    expect(within(row).getByRole('link', { hidden: true })).toHaveAttribute('href', '/slices/K-2');
  });

  it('with none in the history the page says nothing of them', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    expect(screen.queryByText(/Spikes and enabling work/)).not.toBeInTheDocument();
  });
});

describe('the forecast says whose rate it is, and when it is a small sample', () => {
  it('says whose rate the forecast is: every team together, or the team shown', async () => {
    serve();
    show();
    await screen.findByRole('table', { name: 'Forecast' });
    expect(screen.getByText(/Whose rate: every team's weeks added together\./)).toBeVisible();
  });

  it('says the team where one is shown', async () => {
    serve({ flow: flow({ team: 'claims' }) });
    show();
    await screen.findByRole('table', { name: 'Forecast' });
    expect(screen.getByText(/Whose rate: the claims team's own weeks\./)).toBeVisible();
  });

  it('says "small sample" with how few were released, where it is one, and not otherwise', async () => {
    const few = forecast({ weekly: [1, 0, 1, 0, 0, 1, 0, 1], count: 2, from: now });
    serve({ flow: flow({ forecast: few }) });
    show();
    expect(
      await screen.findByText(/Small sample: only 4 slices were released in these 8 weeks/),
    ).toBeVisible();
  });

  it('says nothing of a small sample where there are enough', async () => {
    serve({ flow: flow({ forecast: forecast({ weekly: [2, 2, 2, 2, 2, 2, 2, 2], count: 2, from: now }) }) });
    show();
    await screen.findByRole('table', { name: 'Forecast' });
    expect(screen.queryByText(/Small sample/)).not.toBeInTheDocument();
  });

  it('states the day the history is set to begin from, on the page and in the report', async () => {
    serve({
      flow: flow({ historyFrom: '2026-10-26' }),
      report: report({ historyFrom: '2026-10-26' }),
    });
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    expect(
      (await screen.findAllByText(/History before 2026-10-26 is ignored \(reporting\.historyFrom/)).length,
    ).toBeGreaterThan(0);
    expect(markdown()).toContain('History before 2026-10-26 is ignored');
  });

  it('says nothing of a day where none is set', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'Flow' });
    expect(screen.queryByText(/reporting\.historyFrom/)).not.toBeInTheDocument();
  });
});
