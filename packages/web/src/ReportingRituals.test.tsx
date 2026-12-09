import {
  type Fortnight,
  fortnightView,
  type PassedOver,
  passedOverView,
  type Report,
  type RitualsResponse,
  type Stage,
  type StageHistory,
} from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { ReportingPage } from './ReportingPage';
import { jsonResponse } from './test/fixtures';

const DAY = 24 * 60 * 60 * 1000;
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const NOW = new Date(MONDAY + 2 * DAY);
const START = MONDAY - 14 * DAY;
const iso = (ms: number): string => new Date(ms).toISOString();
const evil = '<img src=x onerror=alert(1)>';

const item = (
  key: string,
  steps: Array<[Stage, number]>,
  more: Partial<StageHistory> = {},
): StageHistory => ({
  key,
  kind: 'slice',
  owningTeam: 'claims',
  transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
  ...more,
});
const proved = (key: string, at: number, days: [number, number, number]): StageHistory =>
  item(key, [
    ['committed', at - (days[0] + days[1] + days[2] + 3) * DAY],
    ['planning', at - (days[0] + days[1] + days[2]) * DAY],
    ['in-build', at - (days[1] + days[2]) * DAY],
    ['in-testing', at - days[2] * DAY],
    ['proved', at],
  ]);

const titles = new Map([
  ['S-1', { title: `Quote a policy ${evil}`, url: null }],
  ['S-2', { title: 'Email the policy', url: null }],
]);
const fortnight: Fortnight = fortnightView({
  history: [
    proved('S-1', START + 3 * DAY, [1, 6, 1]),
    proved('S-2', START + 8 * DAY, [2, 3, 1]),
    item(
      'D-1',
      [
        ['specifying', START + DAY],
        ['in-build', START + 2 * DAY],
        ['proved', START + 4 * DAY],
      ],
      {
        kind: 'defect',
      },
    ),
    item('S-9', [
      ['in-testing', START - DAY],
      ['in-build', START + 2 * DAY],
    ]),
  ],
  now: NOW,
  titles,
  defectsRead: true,
  reading: { weeks: 12, tickets: 4 },
});

const row = (key: string, stage: Stage, rank: string, team: string | null) => ({
  key,
  title: `Title ${key}`,
  url: null,
  stage,
  rank,
  owningTeam: team,
});
const passedOver: PassedOver = passedOverView({
  history: [
    item('A-1', [['committed', MONDAY - 20 * DAY]], { owningTeam: null }),
    item('B-1', [
      ['committed', MONDAY - 25 * DAY],
      ['specifying', MONDAY - 10 * DAY],
    ]),
  ],
  slices: [row('A-1', 'committed', '0|a', null), row('B-1', 'specifying', '0|c', 'claims')],
  team: null,
  now: NOW,
  since: new Date(MONDAY - 84 * DAY),
});

const rituals = (more: Partial<RitualsResponse> = {}): RitualsResponse => ({
  team: null,
  generatedAt: NOW.toISOString(),
  fortnight,
  passedOver,
  missing: [],
  ...more,
});

/** A report whose part 4 holds one line, so that a line added to it is seen beside it. */
const report = (): { report: Report } => ({
  report: {
    period: { since: '2026-11-16T00:00:00.000Z', until: '2026-11-23T00:00:00.000Z', note: null },
    team: null,
    unknown: null,
    generatedAt: NOW.toISOString(),
    delivered: { groups: [], notSwitchedOn: null, unlisted: [], rework: 'Rework.', notes: [] },
    inProgress: { lines: [], notes: [] },
    forecast: { basis: 'A range.', why: 'n/a: nothing.', lines: [], notes: [] },
    decisionsNeeded: {
      lines: [
        { rule: 'open-question', ref: null, says: 'An existing decision needed.', quoted: [], by: null },
      ],
      notes: [],
    },
    changed: { lines: [], notes: [] },
    trends: [],
    missing: [],
  },
});

function serve(answers: { rituals?: unknown } = {}) {
  const asked: string[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    asked.push(path);
    if (path.startsWith('/api/reporting/rituals')) return jsonResponse(200, answers.rituals ?? rituals());
    if (path.startsWith('/api/reporting/report')) return jsonResponse(200, report());
    if (path.startsWith('/api/reporting/flow')) {
      return jsonResponse(200, {
        team: null,
        generatedAt: NOW.toISOString(),
        flow: null,
        columns: null,
        countBy: 'slice',
        dora: [],
        forecast: null,
        queue: [],
        notes: [],
        missing: [],
      });
    }
    return jsonResponse(404, { error: 'not_found' });
  });
  return asked;
}
function show() {
  return render(
    <MemoryRouter initialEntries={['/reporting']}>
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, reporting: true }}>
        <ReportingPage />
      </ModulesContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  forgetEverything();
  vi.restoreAllMocks();
});

describe('the fortnight on the Reporting page', () => {
  it('lists what was proved, slices linked and defects named as defects, with text from the tracker as text', async () => {
    serve();
    show();
    const list = await screen.findByRole('list', { name: 'Proved in the fortnight' });
    expect(within(list).getByRole('link', { name: 'S-1' })).toHaveAttribute('href', '/slices/S-1');
    expect(list).toHaveTextContent(evil);
    expect(document.querySelector('img')).toBeNull();
    expect(within(list).getByText(/D-1/)).toHaveTextContent('D-1 (defect)');
    expect(within(list).queryByRole('link', { name: 'D-1' })).toBeNull();
    // A title the tracker's lists do not hold is shown by its key alone, and the page says so.
    expect(screen.getByText(/Proved: 2 slices and 1 defect/)).toBeVisible();
  });

  it('gives the longest from planning to proved with the days in each stage', async () => {
    serve();
    show();
    const table = await screen.findByRole('table', { name: 'The longest from planning to proved' });
    const first = within(table).getAllByRole('row')[1] as HTMLElement;
    expect(first).toHaveTextContent('S-1');
    expect(first).toHaveTextContent('8 days');
    expect(first).toHaveTextContent('Planning 1');
    expect(first).toHaveTextContent('In build 6');
    expect(first).toHaveTextContent('In testing 1');
  });

  it('gives the stages where work waited longest, with how many stays and how long the longest', async () => {
    serve();
    show();
    const table = await screen.findByRole('table', { name: 'Where work waited' });
    const first = within(table).getAllByRole('row')[1] as HTMLElement;
    expect(first).toHaveTextContent('In build');
    expect(first).toHaveTextContent('6');
  });

  it('gives the rework in the fortnight', async () => {
    serve();
    show();
    expect(
      await screen.findByText(/Came back as rework: 1 move to an earlier stage by 1 slice/),
    ).toBeVisible();
  });

  it('says what was read and how far it reaches, beside the figures', async () => {
    serve();
    show();
    expect(await screen.findByText(/Read from the last 12 whole weeks/)).toBeVisible();
  });

  it('says it is never per person', async () => {
    serve();
    show();
    const heading = await screen.findByRole('heading', { name: 'The fortnight' });
    expect(heading.parentElement).toHaveTextContent(/never per person/i);
  });

  it('adds a line to the decisions needed in the report, which the person can then change', async () => {
    serve();
    show();
    await screen.findByRole('heading', { name: 'The fortnight' });
    const text = await screen.findByRole('textbox', { name: "A line for the report's decisions needed" });
    // Made by a rule from the figures, and the person's to change before it is added.
    expect((text as HTMLTextAreaElement).value).toMatch(/Work waited longest in In build/);
    await userEvent.clear(text);
    await userEvent.type(text, 'We need the test environment shared with another team.');
    await userEvent.click(
      screen.getByRole('button', { name: "Add this line to the report's decisions needed" }),
    );
    const part = await screen.findByRole('heading', { name: '4. Decisions needed from you' });
    const section = part.closest('section') as HTMLElement;
    await waitFor(() =>
      expect(
        within(section).getByText('We need the test environment shared with another team.'),
      ).toBeVisible(),
    );
    expect(within(section).getByText(/An existing decision needed/)).toBeVisible();
    expect(screen.getByText(/Added to part 4 of the report below/)).toBeVisible();
  });

  it('adds nothing where the line is empty', async () => {
    serve();
    show();
    const text = await screen.findByRole('textbox', { name: "A line for the report's decisions needed" });
    await userEvent.clear(text);
    expect(
      screen.getByRole('button', { name: "Add this line to the report's decisions needed" }),
    ).toBeDisabled();
  });

  it('says what could not be read in place of the fortnight, and never nought', async () => {
    serve({
      rituals: rituals({ fortnight: null, passedOver: null, missing: ['The history could not be read.'] }),
    });
    show();
    expect(await screen.findByText('The history could not be read.')).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Where work waited' })).toBeNull();
    expect(screen.queryByText(/^Proved: 0/)).toBeNull();
  });

  it('says defects are not known where the tracker reads none', async () => {
    const noDefects = fortnightView({
      history: [proved('S-1', START + 3 * DAY, [1, 6, 1])],
      now: NOW,
      titles,
      defectsRead: false,
      reading: { weeks: 12, tickets: 1 },
    });
    serve({ rituals: rituals({ fortnight: noDefects }) });
    show();
    expect(await screen.findByText(/Proved: 1 slice; defects are not known/)).toBeVisible();
  });
});

describe('slices passed over on the Reporting page', () => {
  it('lists the slice a team skipped, how many times, and where it stands now', async () => {
    serve();
    show();
    const table = await screen.findByRole('table', { name: 'Slices passed over' });
    const first = within(table).getAllByRole('row')[1] as HTMLElement;
    expect(first).toHaveTextContent('A-1');
    expect(first).toHaveTextContent('1');
    expect(first).toHaveTextContent('Still in Committed');
  });

  it('says how long the top of Committed has waited unclaimed', async () => {
    serve();
    show();
    const line = await screen.findByText(/The top of Committed,/);
    expect(line).toHaveTextContent(
      'The top of Committed, A-1 Title A-1, has waited 22 days unclaimed (since 2026-11-03).',
    );
  });

  it('gives the advice in its own words, and says nothing reorders the list', async () => {
    serve();
    show();
    expect(await screen.findByText(/move people, not the order/)).toBeVisible();
  });

  it('says the order is not known where some slice has no rank', async () => {
    const unknown: PassedOver = {
      ...passedOver,
      why: 'n/a: 1 slice in Committed has no rank, so the order the slices were meant to be taken in is not known, and nothing can be said to have been passed over.',
      skipped: [],
      advice: null,
      top: null,
    };
    serve({ rituals: rituals({ passedOver: unknown }) });
    show();
    expect(await screen.findByText(/has no rank, so the order the slices were meant/)).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Slices passed over' })).toBeNull();
  });

  it('says how many a team passed over that another team has since claimed, and names none', async () => {
    const counted: PassedOver = {
      ...passedOver,
      claimedByOthers: 2,
      notes: [
        ...passedOver.notes,
        '2 slices this team passed over have since been claimed by another team: counted here, and not named on this page.',
      ],
    };
    serve({ rituals: rituals({ team: 'claims', passedOver: counted }) });
    show();
    expect(
      await screen.findByText(/2 slices this team passed over have since been claimed by another team/),
    ).toBeVisible();
  });

  it('shows no person anywhere on it', async () => {
    serve();
    show();
    await screen.findByRole('table', { name: 'Slices passed over' });
    expect(document.body.textContent).not.toMatch(/assignee|claimed by [A-Z][a-z]+ [A-Z]/);
  });
});
