import type { SliceProofResponse } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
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
const proof: SliceProofResponse = {
  canWrite: true,
  environments: ['test', 'pre-production', 'production'],
  proveIn: 'production',
  grid: [
    {
      exampleId: 'CLAIM-1-E1',
      cells: [
        { environment: 'test', state: 'none', shown: null, others: [] },
        { environment: 'pre-production', state: 'passed', shown: ev, others: [] },
        {
          environment: 'production',
          state: 'passed',
          shown: {
            ...ev,
            kind: 'person',
            commit: undefined,
            by: 'Priya <b>Nair</b>',
            environment: 'production',
            note: 'A kettle.',
          },
          others: [],
        },
      ],
    },
    {
      exampleId: 'CLAIM-1-E2',
      cells: [
        {
          environment: 'test',
          state: 'failed',
          shown: { ...ev, exampleId: 'CLAIM-1-E2', result: 'failed', environment: 'test' },
          others: [],
        },
        { environment: 'pre-production', state: 'void', shown: null, others: [] },
        { environment: 'production', state: 'none', shown: null, others: [] },
      ],
    },
  ],
  system: [],
  proved: {
    environment: 'production',
    state: 'not-proved',
    counts: { total: 2, passed: 1, failed: 0, none: 1, void: 0, flagUnknown: 0 },
    flagOff: 'not-needed',
    reasons: ['No passing evidence in production with the flag on: CLAIM-1-E2.'],
  },
  lastRun: {
    at: ev.at,
    environment: 'pre-production',
    flag: 'on',
    commit: '5f3a9c1',
    tests: 418,
    tagged: 4,
    untagged: 414,
    failedUntagged: 0,
    unknown: ['CLAIM-1-E9'],
  },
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
    counts: { total: 0, passed: 0, failed: 0, none: 0, void: 0, flagUnknown: 0 },
    reasons: ['n/a: the slice has no acceptance examples, so there is nothing to prove it against.'],
  },
  lastRun: null,
  flag: { ...proof.flag, steps: [] },
  dark: { label: 'dark', slice: false, tasks: [], known: true },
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
      'Passedrun 5f3a9c1, 2026-11-07, flag on',
      'PassedPriya <b>Nair</b>, 2026-11-07, flag on',
    ]);
    const second = within(grid).getByRole('row', { name: /CLAIM-1-E2/ });
    expect(within(second).getByText('Void')).toBeVisible();
    expect(within(second).getByText('Failed')).toBeVisible();
    // A name with markup in it is text, never markup.
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/Not proved in production/)).toBeVisible();
    expect(screen.getByText(/No passing evidence in production with the flag on: CLAIM-1-E2/)).toBeVisible();
    expect(
      screen.getByText(/418 tests, 4 naming an example of this slice, 414 naming none \(0 of those failed\)/),
    ).toBeVisible();
    expect(screen.getByText(/CLAIM-1-E9/)).toBeVisible();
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
    });
    expect(await screen.findByText('Recorded.')).toBeVisible();
    expect(recorded).toBe(1);
  });

  it('points out what a step up the ladder draws, and records it only with a reason', async () => {
    const user = userEvent.setup();
    const advice = ['Turning it off has not been rehearsed.', 'The slice is not proved in production.'];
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

  it('a failure to read it leaves its own message and a way to try again', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    show();
    expect(await screen.findByText(/The tracker could not be reached/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});
