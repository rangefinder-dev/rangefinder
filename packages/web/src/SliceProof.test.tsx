import type { SliceProofResponse } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { MovesEnabledContext } from './moves';
import { SliceProof } from './SliceProof';
import { jsonResponse, mockFetch } from './test/fixtures';

const ev = {
  exampleId: 'CLAIM-1-E1',
  exampleHash: '0123456789ab',
  result: 'passed',
  kind: 'automated',
  environment: 'pre-production',
  flag: 'on',
  at: '2026-11-07T14:30:00.000Z',
  commit: '5f3a9c1',
} as const;
const step = {
  audience: null,
  rehearsed: null,
  rehearsalNote: '',
  advice: [],
  reason: null,
  by: 'Tom Okafor',
  note: '',
};
const counts = {
  total: 2,
  passed: 1,
  overridden: 0,
  failed: 0,
  none: 1,
  void: 0,
  flagUnknown: 0,
  unconfirmed: 0,
};
const proof: SliceProofResponse = {
  canWrite: true,
  environments: ['test', 'pre-production', 'production'],
  proveIn: 'production',
  grid: [
    {
      exampleId: 'CLAIM-1-E1',
      hash: '0123456789ab',
      cells: [
        { environment: 'test', state: 'none', results: [] },
        { environment: 'pre-production', state: 'passed', results: [ev] },
        {
          environment: 'production',
          state: 'passed',
          results: [
            {
              ...ev,
              kind: 'person',
              commit: undefined,
              by: 'Priya <b>Nair</b>',
              environment: 'production',
              note: 'A kettle.',
            },
          ],
        },
      ],
    },
    {
      exampleId: 'CLAIM-1-E2',
      hash: 'ba9876543210',
      cells: [
        {
          environment: 'test',
          state: 'failed',
          results: [
            {
              ...ev,
              exampleId: 'CLAIM-1-E2',
              exampleHash: 'ba9876543210',
              result: 'failed',
              environment: 'test',
            },
          ],
        },
        { environment: 'pre-production', state: 'void', results: [] },
        { environment: 'production', state: 'none', results: [] },
      ],
    },
  ],
  system: [],
  proved: {
    environment: 'production',
    state: 'not-proved',
    counts,
    flagOff: 'not-needed',
    reasons: ['No passing evidence in production with the flag on: CLAIM-1-E2.'],
    pointedOut: [],
  },
  runs: [
    {
      at: ev.at,
      environment: 'pre-production',
      flag: 'on',
      commit: '5f3a9c1',
      tests: 418,
      tagged: 4,
      untagged: 414,
      failedUntagged: 0,
      skipped: 2,
      wholeSuite: false,
      unknown: ['CLAIM-1-E9'],
      oldWording: [],
    },
  ],
  grouped: false,
  flag: {
    level: 'gradual',
    rungs: ['off', 'testers', 'group', 'everyone'],
    source: 'recorded',
    steps: [
      { ...step, rung: 'off', at: '2026-11-03T08:00:00.000Z', note: 'Deployed dark.' },
      {
        ...step,
        rung: 'group',
        audience: 'Pilot: 200 policy holders',
        at: '2026-11-17T09:30:00.000Z',
        rehearsed: true,
        rehearsalNote: 'Turned off in pre-production.',
      },
    ],
    recordable: true,
    mismatch: null,
    dropped: 0,
  },
  dark: { label: 'dark', slice: false, tasks: ['CLAIM-13', 'CLAIM-14'], known: true },
  notes: [],
};
const empty: SliceProofResponse = {
  ...proof,
  grid: [],
  proved: {
    ...proof.proved,
    state: 'n/a',
    counts: { ...counts, total: 0, passed: 0, none: 0 },
    reasons: ['n/a: the slice has no acceptance examples, so there is nothing to prove it against.'],
  },
  runs: [],
  flag: { ...proof.flag, steps: [] },
  dark: { label: 'dark', slice: false, tasks: [], known: true },
};

/** A pass, then a failure of the run; and a run and a person who disagree. */
const e2 = { ...ev, exampleId: 'CLAIM-1-E2', exampleHash: 'ba9876543210' } as const;
const troubled: SliceProofResponse = {
  ...proof,
  grid: [
    {
      exampleId: 'CLAIM-1-E1',
      hash: '0123456789ab',
      cells: [
        { environment: 'test', state: 'none', results: [] },
        {
          environment: 'pre-production',
          state: 'failed-since-passed',
          results: [
            { ...ev, result: 'failed', at: '2026-11-09T10:00:00.000Z', passedAt: ev.at, commit: 'c0ffee1' },
          ],
        },
        {
          environment: 'production',
          state: 'disagree',
          results: [
            {
              ...ev,
              kind: 'person',
              commit: undefined,
              by: 'Priya Nair',
              environment: 'production',
              note: 'Checked by hand.',
              at: '2026-11-10T10:00:00.000Z',
            },
            { ...ev, result: 'failed', environment: 'production', at: '2026-11-09T10:00:00.000Z' },
          ],
        },
      ],
    },
    {
      exampleId: 'CLAIM-1-E2',
      hash: 'ba9876543210',
      cells: [
        { environment: 'test', state: 'none', results: [] },
        { environment: 'pre-production', state: 'unconfirmed', results: [{ ...e2, unconfirmed: true }] },
        {
          environment: 'production',
          state: 'overridden',
          results: [
            {
              ...e2,
              kind: 'person',
              commit: undefined,
              by: 'Sam Lee',
              environment: 'production',
              override: true,
              note: 'The run fails on a broken fixture.',
              at: '2026-11-10T10:00:00.000Z',
            },
            { ...e2, result: 'failed', environment: 'production' },
          ],
        },
      ],
    },
  ],
  system: [
    {
      environment: 'production',
      flag: 'off',
      result: 'passed',
      kind: 'automated',
      at: ev.at,
      commit: '5f3a9c1',
      tests: 410,
      failed: 0,
      skipped: 3,
    },
  ],
  proved: {
    ...proof.proved,
    counts: { ...counts, passed: 1, overridden: 1, failed: 1, none: 0 },
    reasons: ['A run and a person disagree in production: CLAIM-1-E1.'],
    pointedOut: [
      'The run with the flag off was of commit 5f3a9c1; the newest run with the flag on was of c0ffee1.',
    ],
  },
  flag: {
    ...proof.flag,
    level: 'all-or-nothing',
    rungs: ['off', 'everyone'],
    steps: [proof.flag.steps[0] as never],
    dropped: 3,
  },
};

const on = { plan: false, review: false, boardSummary: true, release: true };
function show(modules: typeof on | { plan: boolean; review: boolean; boardSummary: boolean } | null = on) {
  return render(
    <ModulesContext.Provider value={modules}>
      <SliceProof sliceKey="CLAIM-1" />
    </ModulesContext.Provider>,
  );
}

afterEach(() => forgetEverything());

describe('the Proof section of a slice', () => {
  it('is not there, and asks for nothing, unless the release module is on', () => {
    const fetchMock = mockFetch();
    const { container } = show({ plan: true, review: true, boardSummary: true });
    expect(container).toBeEmptyDOMElement();
    show(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows each example against each environment, with who or which run', async () => {
    mockFetch(jsonResponse(200, proof));
    show();
    const grid = await screen.findByRole('region', { name: 'Examples against environments' });
    expect(screen.getByRole('heading', { level: 2, name: 'Proof' })).toBeVisible();
    for (const name of ['Example', 'test', 'pre-production', 'production']) {
      expect(within(grid).getByRole('columnheader', { name })).toBeVisible();
    }
    const first = within(grid).getByRole('row', { name: /CLAIM-1-E1/ });
    expect(
      within(first)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'None',
      'PassedPassed: run 5f3a9c1, 2026-11-07, flag on',
      // A person's note is on the page as text, where a phone can read it: never a tooltip.
      'PassedPassed: Priya <b>Nair</b>, 2026-11-07, flag on“A kettle.”',
    ]);
    expect(document.querySelector('[title]')).toBeNull();
    // The short hash of each example's wording is beside it, to copy into a test's tag.
    expect(within(first).getByRole('rowheader')).toHaveTextContent('CLAIM-1-E1@012345');
    const second = within(grid).getByRole('row', { name: /CLAIM-1-E2/ });
    expect(within(second).getByText('Void')).toBeVisible();
    expect(within(second).getByText('Failed')).toBeVisible();
    // A name with markup in it is text, never markup.
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/Evidence not complete in production/)).toBeVisible();
    expect(screen.getByText(/No passing evidence in production with the flag on: CLAIM-1-E2/)).toBeVisible();
    const runs = screen.getByRole('list', { name: 'Runs reported' });
    expect(within(runs).getByRole('listitem')).toHaveTextContent(
      /2026-11-07 in pre-production, flag on, run 5f3a9c1: 418 tests, 4 naming an example of this slice, 414 naming none \(0 of those failed\), 2 skipped/,
    );
    expect(screen.getByText(/CLAIM-1-E9/)).toBeVisible();
  });

  it('says which examples have test evidence and which have only a person’s check, for the environment it is about', async () => {
    mockFetch(
      jsonResponse(200, {
        ...proof,
        proved: { ...proof.proved, environment: 'pre-production' },
      }),
    );
    show();
    await screen.findByRole('region', { name: 'Examples against environments' });
    const lines = screen.getByRole('list', { name: 'What the evidence rests on' });
    expect(
      within(lines)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual([
      'Test evidence in pre-production: 1 example (CLAIM-1-E1).',
      'No passing evidence yet in pre-production: 1 example (CLAIM-1-E2).',
    ]);
  });

  it('shows the exploratory time the tester recorded, beside the tester’s questions', async () => {
    mockFetch(
      jsonResponse(200, {
        ...proof,
        exploratory: { minutes: 45, line: 'The late claim.', by: 'Ana Lima', at: '2026-11-27T09:00:00.000Z' },
      }),
    );
    show();
    expect(await screen.findByText(/Exploratory time: 45 minutes\. The late claim\./)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record exploratory time' })).toBeVisible();
  });

  it('a pass by a person alone is said to be only a person’s check', async () => {
    mockFetch(jsonResponse(200, proof));
    show();
    const lines = await screen.findByRole('list', { name: 'What the evidence rests on' });
    expect(lines).toHaveTextContent('Only a person\u2019s check in production: 1 example (CLAIM-1-E1).');
    expect(lines).not.toHaveTextContent('Test evidence');
  });

  it('with an environment map, every evidence line says stand-in, real or not known, the column says it too, and an example proved only against a stand-in is pointed out', async () => {
    mockFetch(
      jsonResponse(200, {
        ...proof,
        stoodAgainst: { test: 'stand-in', 'pre-production': 'real', production: 'not-known' },
        standInOnly: ['CLAIM-1-E2'],
      }),
    );
    show();
    const grid = await screen.findByRole('region', { name: 'Examples against environments' });
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      'Example',
      'test (a stand-in)',
      'pre-production (the real system)',
      'production (stand-in or real: not known)',
    ]);
    const first = within(grid).getByRole('row', { name: /CLAIM-1-E1/ });
    expect(
      within(first)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'None',
      'PassedPassed: run 5f3a9c1, 2026-11-07, flag on, against the real system',
      'PassedPassed: Priya <b>Nair</b>, 2026-11-07, flag on, stand-in or real: not known“A kettle.”',
    ]);
    const second = within(grid).getByRole('row', { name: /CLAIM-1-E2/ });
    expect(within(second).getAllByRole('cell')[0]).toHaveTextContent(
      'FailedFailed: run 5f3a9c1, 2026-11-07, flag on, against a stand-in',
    );
    expect(
      screen.getByText(
        'Evidence only against a stand-in: CLAIM-1-E2. No environment that talks to the real system holds a pass for it. Advice only: nothing is held for this.',
      ),
    ).toBeVisible();
  });

  it('shows the ladder with where the flag stands, its history, and what is dark', async () => {
    mockFetch(jsonResponse(200, proof));
    show();
    const ladder = await screen.findByRole('list', { name: 'Flag ladder' });
    const rungs = within(ladder).getAllByRole('listitem');
    expect(rungs.map((rung) => rung.textContent)).toEqual([
      'Off',
      'On for testers',
      'On for a group',
      'On for everyone',
    ]);
    expect(rungs[2]).toHaveAttribute('aria-current', 'step');
    expect(
      screen.getByText(
        /On for a group \(Pilot: 200 policy holders\) since 2026-11-17, recorded by Tom Okafor/,
      ),
    ).toBeVisible();
    const history = screen.getByRole('region', { name: 'Flag history' });
    expect(within(history).getAllByRole('row')).toHaveLength(3);
    expect(
      within(history).getByText(/Turning it off was rehearsed: Turned off in pre-production\./),
    ).toBeVisible();
    expect(screen.getByText(/CLAIM-13, CLAIM-14/)).toBeVisible();
    expect(screen.getByText('Dark')).toBeVisible();
  });

  it('shows what the flag service says beside the record, marked as read from there, with a difference as advice and the record untouched', async () => {
    const service = {
      service: 'LaunchDarkly',
      flagKey: 'claims.photo-upload',
      status: 'read',
      existence: 'there',
      environment: 'production',
      rung: 'everyone',
      audience: null,
      environments: [
        { name: 'test', on: true },
        { name: 'production', on: true },
      ],
      changedAt: '2026-12-01T10:00:00.000Z',
      advice: [
        'The ladder records the flag as on for a group, and LaunchDarkly shows it as on for everyone in production. Whichever is behind is for its owner to put right: nothing is changed.',
      ],
    };
    mockFetch(jsonResponse(200, { ...proof, flag: { ...proof.flag, service } }));
    show();
    // What people recorded is still said first, as theirs.
    expect(
      await screen.findByText(
        /On for a group \(Pilot: 200 policy holders\) since 2026-11-17, recorded by Tom Okafor/,
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Read from LaunchDarkly: on for everyone in production, last changed 2026-12-01. Other environments: test on.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/Whichever is behind is for its owner to put right: nothing is changed/),
    ).toBeVisible();
    expect(screen.getAllByText(/Whichever is behind/)).not.toHaveLength(0);
  });

  it('says so plainly when the flag service could not be asked, and when there is no name to ask for', async () => {
    const down = {
      service: 'LaunchDarkly',
      flagKey: 'x',
      status: 'unavailable',
      existence: null,
      environment: 'production',
      rung: null,
      audience: null,
      environments: [],
      changedAt: null,
      advice: [],
    };
    mockFetch(jsonResponse(200, { ...proof, flag: { ...proof.flag, service: down } }));
    const first = show();
    expect(
      await screen.findByText('LaunchDarkly could not be asked, so only the record is shown.'),
    ).toBeVisible();
    first.unmount();
    forgetEverything();
    mockFetch(
      jsonResponse(200, {
        ...proof,
        flag: { ...proof.flag, service: { ...down, status: 'no-name', flagKey: null } },
      }),
    );
    show();
    expect(await screen.findByText(/LaunchDarkly was not asked: no name is known/)).toBeVisible();
  });

  it('the ladder shows the flag’s one name and where it comes from; two different names are pointed out; with none a person records one, and the approved plan’s is not replaced from here', async () => {
    const sent: unknown[] = [];
    const fetchMock = mockFetch();
    const named = (name: unknown) => ({ ...proof, flag: { ...proof.flag, name } });
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        sent.push([String(url), JSON.parse(String(init.body))]);
        return jsonResponse(200, named({ name: 'claims.photo-upload', from: 'person', pointedOut: [] }));
      }
      return jsonResponse(200, named({ name: null, from: null, pointedOut: [] }));
    });
    const first = show();
    expect(await screen.findByText('No name is known for this slice’s flag.')).toBeVisible();
    await userEvent.type(
      screen.getByLabelText('The flag’s name, as it is in the code'),
      'claims.photo-upload',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Record the flag’s name' }));
    expect(await screen.findByText('Flag name: claims.photo-upload, as a person recorded it.')).toBeVisible();
    expect(sent).toEqual([['/api/slices/CLAIM-1/proof/flag-name', { name: 'claims.photo-upload' }]]);
    first.unmount();
    forgetEverything();
    mockFetch(
      jsonResponse(
        200,
        named({
          name: 'claims.photo-upload',
          from: 'approved-plan',
          pointedOut: [
            'Two names for one flag: the approved plan names it claims.photo-upload, and Raj recorded it as x.',
          ],
        }),
      ),
    );
    show();
    expect(await screen.findByText('Flag name: claims.photo-upload, from the approved plan.')).toBeVisible();
    expect(screen.getByText(/Two names for one flag/)).toBeVisible();
    // The approved plan's name is the plan's to change: no form here records over it.
    expect(screen.queryByLabelText('The flag’s name, as it is in the code')).toBeNull();
  });

  it('offers the move to Released when the server says the flag is on for everyone and the slice is not there yet: the person’s own move, a gate asking for its comment in the same place; nothing is sent until the button is pressed', async () => {
    const sent: unknown[] = [];
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      const path = String(url);
      if (path === '/api/connection') {
        return jsonResponse(200, { enabled: true, connected: true, via: 'token', displayName: 'Ana' });
      }
      if (path === '/api/issues/CLAIM-1/move') {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        if (body.comment === undefined) {
          return jsonResponse(409, {
            error: 'comment_needed',
            message: 'This move needs a comment saying why.',
            gates: [
              { id: 'health-signals', name: 'Released without health signals', reason: 'None is written.' },
            ],
          });
        }
        return jsonResponse(200, {
          now: { key: 'CLAIM-1', stage: 'released', status: 'Released', priority: null, rank: null },
          written: 'Jira now has it in Released.',
          beside: [],
        });
      }
      return jsonResponse(200, { ...proof, offerReleased: true });
    });
    render(
      <MovesEnabledContext.Provider value={true}>
        <MemoryRouter>
          <ModulesContext.Provider value={on}>
            <SliceProof sliceKey="CLAIM-1" />
          </ModulesContext.Provider>
        </MemoryRouter>
      </MovesEnabledContext.Provider>,
    );
    expect(
      await screen.findByText(
        'The flag is recorded as on for everyone, and this slice is not in Released. If it is released, move it there: it is your own move, and every gate is asked as usual. Rangefinder never moves it for you.',
      ),
    ).toBeVisible();
    expect(sent).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Move to Released' }));
    expect(await screen.findByText(/None is written\./)).toBeVisible();
    await userEvent.type(
      screen.getByLabelText('Why this move is made all the same'),
      'They follow this week.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move with this comment' }));
    expect(await screen.findByText('Jira now has it in Released.')).toBeVisible();
    expect(sent).toEqual([
      { toStage: 'released' },
      { toStage: 'released', comment: 'They follow this week.', gates: ['health-signals'] },
    ]);
  });

  it('offers nothing when the server does not say so', async () => {
    mockFetch(jsonResponse(200, proof));
    show();
    await screen.findByRole('heading', { level: 2, name: 'Proof' });
    expect(screen.queryByText(/If it is released, move it there/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move to Released' })).toBeNull();
  });

  it('shows a gate comment whole, with the step it was given with and no other', async () => {
    const LONG = `${'The expectation is written on Monday. '.repeat(25)}END`;
    mockFetch(
      jsonResponse(200, {
        ...proof,
        flag: {
          ...proof.flag,
          gateAnswers: [
            {
              rung: 'group',
              at: '2026-11-17T09:30:00.000Z',
              comment: LONG,
              gates: ['expectation-before-on'],
            },
          ],
        },
      }),
    );
    show();
    await screen.findByRole('list', { name: 'Flag ladder' });
    const rows = screen.getAllByRole('row');
    const group = rows.find((row) => row.textContent?.includes('Pilot: 200 policy holders'));
    const off = rows.find((row) => row.textContent?.includes('Deployed dark.'));
    expect(group).toHaveTextContent(`Gate comment (expectation-before-on): ${LONG}`);
    expect(off).not.toHaveTextContent('Gate comment');
  });

  it('a gate answer whose step was not recorded is shown apart and says so; one taken up by a later step says when it was given', async () => {
    mockFetch(
      jsonResponse(200, {
        ...proof,
        flag: {
          ...proof.flag,
          gateAnswers: [
            {
              rung: 'group',
              at: '2026-11-17T09:30:00.000Z',
              givenAt: '2026-11-16T08:00:00.000Z',
              comment: 'Agreed with the product owner.',
              gates: ['expectation-before-on'],
            },
            {
              rung: 'everyone',
              at: '2026-11-18T10:00:00.000Z',
              comment: 'We look on Friday.',
              gates: ['expectation-before-on'],
              unrecorded:
                'the step it answers was not recorded: the ticket holds no step of the flag to on for everyone made at that moment.',
            },
          ],
        },
      }),
    );
    show();
    await screen.findByRole('list', { name: 'Flag ladder' });
    const rows = screen.getAllByRole('row');
    const group = rows.find((row) => row.textContent?.includes('Pilot: 200 policy holders'));
    expect(group).toHaveTextContent(
      'Gate comment (expectation-before-on), given on 2026-11-16 with a try at this step that was not recorded: Agreed with the product owner.',
    );
    // Never in the history as if it were a step: the table has the steps it had.
    expect(within(screen.getByRole('region', { name: 'Flag history' })).getAllByRole('row')).toHaveLength(3);
    const apart = screen.getByRole('list', { name: 'Gate answers with no step recorded' });
    expect(within(apart).getAllByRole('listitem')).toHaveLength(1);
    expect(apart).toHaveTextContent(
      'Gate answer (expectation-before-on) for a step to on for everyone, given on 2026-11-18: the step it answers was not recorded: the ticket holds no step of the flag to on for everyone made at that moment. The comment: We look on Friday.',
    );
  });

  it('shows nothing that is empty', async () => {
    mockFetch(jsonResponse(200, empty));
    show();
    expect(await screen.findByText(/No step of the flag is recorded/)).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Examples against environments' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Flag history' })).toBeNull();
    expect(screen.queryByText('Dark')).toBeNull();
    expect(screen.queryByText(/tests,/)).toBeNull();
  });

  it('says so when nothing can be recorded, and offers no form', async () => {
    mockFetch(jsonResponse(200, { ...proof, canWrite: false, flag: { ...proof.flag, recordable: false } }));
    show();
    expect(await screen.findByText(/Writing to the tracker is switched off/)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("records a person's proof only when they press the button, and says nothing of who they are", async () => {
    const user = userEvent.setup();
    const after = structuredClone(proof);
    const fetchMock = mockFetch(jsonResponse(200, proof), jsonResponse(200, after));
    let recorded = 0;
    render(
      <ModulesContext.Provider value={on}>
        <SliceProof sliceKey="CLAIM-1" onRecorded={() => recorded++} />
      </ModulesContext.Provider>,
    );
    await user.click(await screen.findByText('Record a proof of your own'));
    await user.selectOptions(screen.getByLabelText('Example'), 'CLAIM-1-E2');
    await user.selectOptions(screen.getByLabelText('Environment'), 'production');
    await user.click(screen.getByLabelText('Passed'));
    await user.click(screen.getByLabelText('Flag on'));
    await user.type(screen.getByLabelText('Note'), 'Blurred receipt refused.');
    // Choosing sends nothing: only the button does.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Record my proof' }));
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe('/api/slices/CLAIM-1/proof/evidence');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      exampleId: 'CLAIM-1-E2',
      environment: 'production',
      result: 'passed',
      flag: 'on',
      note: 'Blurred receipt refused.',
      override: false,
    });
    expect(await screen.findByText('Recorded.')).toBeVisible();
    expect(recorded).toBe(1);
  });

  it('points out what a step up the ladder draws, and records it only with a reason', async () => {
    const user = userEvent.setup();
    const advice = [
      'Turning it off has not been rehearsed.',
      'The evidence for the slice is not complete in production.',
    ];
    const fetchMock = mockFetch(
      jsonResponse(200, proof),
      jsonResponse(409, { error: 'flag_advice', advice }),
      jsonResponse(200, proof),
    );
    show();
    await user.click(await screen.findByText('Record a step of the flag'));
    await user.selectOptions(screen.getByLabelText('The flag is now'), 'everyone');
    await user.click(screen.getByLabelText('No, turning it off was not rehearsed'));
    await user.click(screen.getByRole('button', { name: 'Record this step' }));
    const pointed = await screen.findByRole('group', { name: 'Before you confirm' });
    for (const line of advice) expect(within(pointed).getByText(line)).toBeVisible();
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      rung: 'everyone',
      rehearsed: false,
      reason: null,
    });
    // Without a reason nothing more is sent.
    await user.click(within(pointed).getByRole('button', { name: 'Record it all the same' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Say why you are going ahead.')).toBeVisible();
    await user.type(within(pointed).getByLabelText('Why you are going ahead'), 'The regulator set the date.');
    await user.click(within(pointed).getByRole('button', { name: 'Record it all the same' }));
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      rung: 'everyone',
      rehearsed: false,
      reason: 'The regulator set the date.',
    });
    expect(await screen.findByText('Recorded.')).toBeVisible();
  });

  it('asks for a comment when the step turns the flag on for users and no expectation is written: one box answers the gate and the advice, and the step is then recorded', async () => {
    const user = userEvent.setup();
    const gate = {
      id: 'expectation-before-on',
      name: 'On for users without an expectation',
      reason:
        'Nobody has written down what this slice is expected to show once it is on, or when it will be looked at.',
    };
    const fetchMock = mockFetch(
      jsonResponse(200, proof),
      jsonResponse(409, {
        error: 'comment_needed',
        gates: [gate],
        advice: ['The evidence for the slice is not complete in production.'],
      }),
      jsonResponse(200, proof),
    );
    show();
    await user.click(await screen.findByText('Record a step of the flag'));
    await user.selectOptions(screen.getByLabelText('The flag is now'), 'everyone');
    await user.click(screen.getByLabelText('Yes, turning it off was rehearsed'));
    await user.click(screen.getByRole('button', { name: 'Record this step' }));
    const pointed = await screen.findByRole('group', { name: 'Before you confirm' });
    expect(within(pointed).getByText(`${gate.name}: ${gate.reason}`)).toBeVisible();
    expect(
      within(pointed).getByText('The evidence for the slice is not complete in production.'),
    ).toBeVisible();
    expect(
      within(pointed).getByText(
        'This asks for a comment and never stops you: with your comment the step is recorded, and the comment is kept in the gate log.',
      ),
    ).toBeVisible();
    await user.type(within(pointed).getByLabelText('Why you are going ahead'), 'We write it on Monday.');
    await user.click(within(pointed).getByRole('button', { name: 'Record it all the same' }));
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      rung: 'everyone',
      reason: 'We write it on Monday.',
      comment: 'We write it on Monday.',
      gates: ['expectation-before-on'],
    });
    expect(await screen.findByText('Recorded.')).toBeVisible();
  });

  it('draws every result a cell holds: a failure after a pass, and a run and a person who disagree', async () => {
    mockFetch(jsonResponse(200, troubled));
    show();
    const grid = await screen.findByRole('region', { name: 'Examples against environments' });
    const first = within(grid).getAllByRole('row')[1] as HTMLElement;
    const cells = within(first).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('Failed since it passed');
    expect(cells[1]).toHaveTextContent('Failed: run c0ffee1, 2026-11-09, flag on (it passed on 2026-11-07)');
    expect(cells[2]).toHaveTextContent('Run and person disagree');
    // Both results are drawn: neither hides the other.
    expect(cells[2]).toHaveTextContent('Passed: Priya Nair, 2026-11-10, flag on');
    expect(cells[2]).toHaveTextContent('Failed: run 5f3a9c1, 2026-11-09, flag on');
    const second = within(grid).getAllByRole('row')[2] as HTMLElement;
    const others = within(second).getAllByRole('cell');
    expect(others[1]).toHaveTextContent('Unconfirmed wording');
    expect(others[2]).toHaveTextContent('Overridden');
    expect(others[2]).toHaveTextContent('Passed, as an override of the failing run: Sam Lee');
    expect(others[2]).toHaveTextContent('The run fails on a broken fixture.');
    // The system with the flag off carries the run's numbers, and what is worth a look is said.
    expect(
      screen.getByText(
        /The system with the flag off in production: passed, run 5f3a9c1, 2026-11-07 \(410 tests, 0 failed outside the slice's examples, 3 skipped\)/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/Worth a look: The run with the flag off was of commit 5f3a9c1/)).toBeVisible();
    expect(screen.getByText(/3 older steps are no longer kept/)).toBeVisible();
  });

  it('a person confirms that a test still fits reworded wording, only by pressing the button', async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch(jsonResponse(200, troubled), jsonResponse(200, troubled));
    show();
    const button = await screen.findByRole('button', {
      name: 'Confirm the test still fits CLAIM-1-E2 in pre-production',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.click(button);
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(url).toBe('/api/slices/CLAIM-1/proof/confirm');
    expect(JSON.parse(String(init?.body))).toEqual({
      exampleId: 'CLAIM-1-E2',
      environment: 'pre-production',
    });
  });

  it('an override of a failing run is its own named choice, and needs its reason', async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch(jsonResponse(200, troubled), jsonResponse(200, troubled));
    show();
    await user.click(await screen.findByText('Record a proof of your own'));
    await user.click(screen.getByLabelText('Passed'));
    await user.click(screen.getByLabelText('Flag on'));
    await user.click(screen.getByLabelText(/This overrides a failing run: I have proved/));
    await user.click(screen.getByRole('button', { name: 'Record my proof' }));
    expect(screen.getByText('An override needs its reason in the note.')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.type(screen.getByLabelText('Note'), 'Broken fixture.');
    await user.click(screen.getByRole('button', { name: 'Record my proof' }));
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      override: true,
      note: 'Broken fixture.',
    });
  });

  it('a slice shown from several platform stories is recorded for like any other: the forms are offered', async () => {
    mockFetch(jsonResponse(200, { ...proof, grouped: true }));
    show();
    expect(await screen.findByText('Record a proof of your own')).toBeVisible();
    expect(screen.queryByText(/Nothing can be recorded/)).toBeNull();
  });

  it('shows no ladder where slices are released behind no flag', async () => {
    mockFetch(
      jsonResponse(200, {
        ...proof,
        flag: { ...proof.flag, level: 'none', rungs: [], steps: [], recordable: false },
      }),
    );
    show();
    expect(await screen.findByText(/Slices here are released behind no flag/)).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Flag ladder' })).toBeNull();
    expect(screen.queryByText('Record a step of the flag')).toBeNull();
  });

  it('explains a note Rangefinder cannot read in the fixed phrase', async () => {
    const user = userEvent.setup();
    mockFetch(
      jsonResponse(200, proof),
      jsonResponse(409, { error: 'note_unreadable', reason: 'It was not read, so it was not changed.' }),
    );
    show();
    await user.click(await screen.findByText('Record a proof of your own'));
    await user.click(screen.getByLabelText('Passed'));
    await user.click(screen.getByLabelText('Flag on'));
    await user.click(screen.getByRole('button', { name: 'Record my proof' }));
    expect(await screen.findByText('It was not read, so it was not changed.')).toBeVisible();
  });

  it('a failure to read it leaves its own message and a way to try again', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    show();
    expect(await screen.findByText(/The tracker could not be reached/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});
