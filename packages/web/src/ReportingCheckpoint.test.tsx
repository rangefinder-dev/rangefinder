import {
  type CheckpointResponse,
  checkpointView,
  type Report,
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
const WEEK = 7 * DAY;
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const NOW = new Date(MONDAY + 2 * DAY);
const iso = (ms: number): string => new Date(ms).toISOString();

const proved = (key: string, at: number, days: number): StageHistory => {
  const steps: Array<[Stage, number]> = [
    ['committed', at - (days + 2) * DAY],
    ['planning', at - days * DAY],
    ['in-build', at - (days - 1) * DAY],
    ['proved', at],
  ];
  return {
    key,
    kind: 'slice',
    owningTeam: 'claims',
    transitions: steps.map(([stage, when]) => ({ stage, at: iso(when) })),
  };
};
const history = Array.from({ length: 12 }, (_, week) =>
  [1, 2, 3].map((n) =>
    proved(`S-${week}-${n}`, MONDAY - (12 - week) * WEEK + n * DAY + 1000, week < 6 ? 6 : 3),
  ),
).flat();

const made = (adoption: string): CheckpointResponse => ({
  team: null,
  generatedAt: NOW.toISOString(),
  checkpoint: checkpointView({
    history,
    adoption,
    now: NOW,
    limits: {},
    countBy: 'slice',
    defectsRead: true,
    readSince: new Date(MONDAY - 26 * WEEK),
  }),
  missing: [],
});

const report = (): { report: Report } => ({
  report: {
    period: { since: '2026-11-16T00:00:00.000Z', until: '2026-11-23T00:00:00.000Z', note: null },
    team: null,
    unknown: null,
    generatedAt: NOW.toISOString(),
    delivered: { groups: [], notSwitchedOn: null, unlisted: [], rework: 'Rework.', notes: [] },
    inProgress: { lines: [], notes: [] },
    forecast: { basis: 'A range.', why: 'n/a: nothing.', lines: [], notes: [] },
    decisionsNeeded: { lines: [], notes: [] },
    changed: { lines: [], notes: [] },
    trends: [],
    missing: [],
  },
});

function serve(answer: (path: string) => Response = () => jsonResponse(200, made('2026-10-12'))) {
  const asked: string[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    asked.push(path);
    if (path.startsWith('/api/reporting/checkpoint')) return answer(path);
    if (path.startsWith('/api/reporting/rituals'))
      return jsonResponse(200, {
        team: null,
        generatedAt: NOW.toISOString(),
        fortnight: null,
        passedOver: null,
        missing: [],
      });
    if (path.startsWith('/api/reporting/report')) return jsonResponse(200, report());
    if (path.startsWith('/api/reporting/flow'))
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

describe('the six-week checkpoint on the Reporting page', () => {
  it('reads nothing until a day is given', async () => {
    const asked = serve();
    show();
    await screen.findByRole('heading', { name: 'Six-week checkpoint' });
    expect(asked.some((path) => path.startsWith('/api/reporting/checkpoint'))).toBe(false);
    expect(screen.getByLabelText(/the day the team began/i)).toBeVisible();
  });

  it('asks for the day given and shows the six weeks beside the six before, with the four questions', async () => {
    const asked = serve();
    show();
    await userEvent.type(await screen.findByLabelText(/the day the team began/i), '2026-10-12');
    await userEvent.click(screen.getByRole('button', { name: 'Show the checkpoint' }));
    const table = await screen.findByRole('table', { name: 'Six-week checkpoint' });
    expect(asked.some((path) => path.startsWith('/api/reporting/checkpoint?since=2026-10-12'))).toBe(true);
    const throughput = within(table).getByRole('row', { name: /Slices reaching proved/ });
    expect(throughput).toHaveTextContent('1818');
    const cycle = within(table).getByRole('row', { name: /Cycle time/ });
    expect(cycle).toHaveTextContent('median 6 days');
    expect(cycle).toHaveTextContent('median 3 days');
    for (const question of [
      'Are tickets clearer than they were?',
      'Is assembling a deployment quicker?',
      'Has the time to finish a slice changed?',
      'Is anything worse?',
    ]) {
      expect(screen.getByText(question)).toBeVisible();
    }
    expect(screen.getAllByText(/never per person/i).length).toBeGreaterThan(0);
    expect(table).not.toHaveTextContent(/score|better than|worse than/i);
  });

  it('says n/a and why where the six weeks have not all passed', async () => {
    serve(() => jsonResponse(200, made('2026-11-02')));
    show();
    await userEvent.type(await screen.findByLabelText(/the day the team began/i), '2026-11-02');
    await userEvent.click(screen.getByRole('button', { name: 'Show the checkpoint' }));
    expect(await screen.findByText(/3 of the 6 whole weeks have passed/)).toBeVisible();
  });

  it('says what the server refused, in words, for a day that is none', async () => {
    serve(() => jsonResponse(400, { error: 'bad_period' }));
    show();
    await userEvent.type(await screen.findByLabelText(/the day the team began/i), '2026-12-07');
    await userEvent.click(screen.getByRole('button', { name: 'Show the checkpoint' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/day/i);
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Six-week checkpoint' })).toBeNull());
  });

  it('keeps tracker-supplied text as text', async () => {
    serve(() => jsonResponse(200, { ...made('2026-10-12'), missing: ['<img src=x onerror=alert(1)>'] }));
    show();
    await userEvent.type(await screen.findByLabelText(/the day the team began/i), '2026-10-12');
    await userEvent.click(screen.getByRole('button', { name: 'Show the checkpoint' }));
    await screen.findByRole('table', { name: 'Six-week checkpoint' });
    expect(document.querySelector('img')).toBeNull();
  });
});
