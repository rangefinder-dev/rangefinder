import type { ReleasePackResponse } from '@rangefinder-dev/core/model';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { ReleasesPage } from './ReleasesPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const versions = {
  versions: [
    { id: 'rel-2026-11', name: '2026.11', released: false, releaseDate: '2026-11-28', description: '' },
    {
      id: 'rel-2026-10',
      name: '2026.10 <i>x</i>',
      released: true,
      releaseDate: '2026-11-02',
      description: '',
    },
  ],
  notes: [],
};
const item = {
  kind: 'slice' as const,
  url: null,
  stage: 'proved' as const,
  sliceKey: null,
  feature: 'Make a claim',
  dark: false,
  darkTasks: [],
  proved: null,
  rung: null,
  audience: null,
  mismatch: null,
  merged: { state: 'merged' as const, why: '' },
};
const made = { release: '2026.11', versionId: 'rel-2026-11' };
const pack: ReleasePackResponse = {
  version: versions.versions[0] as ReleasePackResponse['version'],
  flagLevel: 'gradual',
  proveIn: 'production',
  darkLabel: 'dark',
  items: [
    {
      ...item,
      key: 'CLAIM-1',
      title: 'Claim for one item',
      group: 'proved',
      reason: 'Evidence complete in production: 2 of 2 examples with the flag on.',
      darkTasks: ['CLAIM-13'],
      rung: 'group',
    },
    {
      ...item,
      key: 'CLAIM-6',
      kind: 'task',
      sliceKey: 'CLAIM-3',
      title: 'Attach a photo <script>alert(1)</script>',
      group: 'dark',
      dark: true,
      reason: 'Carries the dark label, and no step of its flag is recorded.',
    },
    {
      ...item,
      key: 'QUOTE-4',
      title: 'Apply a discount code',
      group: 'attention',
      reason:
        'Not merged: pull request #19 is still open. Not dark, and evidence not complete in production. The example changed after it was proved, so its evidence is void: QUOTE-4-E1.',
      mismatch: 'The flag is recorded as on for everyone, but the stage is not Released.',
      merged: { state: 'open', why: 'pull request #19 is still open' },
    },
  ],
  defects: {
    fixed: [
      {
        key: 'QUOTE-71',
        title: 'Postcode refused',
        url: null,
        stage: 'proved',
        priority: 'Medium',
        urgent: false,
      },
    ],
    open: [],
    deferred: [
      {
        key: 'CLAIM-70',
        title: 'Upload fails',
        url: null,
        stage: 'in-build',
        priority: 'Highest',
        urgent: true,
      },
    ],
    deferredNotListed: 2,
    known: true,
  },
  changedAfterProof: [{ key: 'QUOTE-4', title: 'Apply a discount code', examples: ['QUOTE-4-E1'] }],
  documents: {
    changeLog: '# Technical change log: 2026.11\n\n- #17 CLAIM-13 \\<b\\>\n',
    releaseNotes: '# Release notes: 2026.11\n\n- **Claim for one item**\n',
    testSummary: '# Test summary: 2026.11\n',
  },
  hash: 'ab'.repeat(32),
  tickets: ['CLAIM-1', 'CLAIM-6', 'QUOTE-4'],
  decisions: [],
  canDecide: true,
  whyNot: null,
  notes: ['2 tickets are of a type Rangefinder reads as neither a slice, a task nor a defect.'],
};

const on = { plan: false, review: false, boardSummary: true, release: true };
function show(path = '/releases/rel-2026-11', modules: Record<string, boolean> | null = on) {
  return render(
    <ModulesContext.Provider value={modules as never}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/releases" element={<ReleasesPage />} />
          <Route path="/releases/:id" element={<ReleasesPage />} />
        </Routes>
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
}
function answering(packAnswer: () => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url) === '/api/releases') return jsonResponse(200, versions);
    if (init?.method === 'POST') return packAnswer();
    return packAnswer();
  });
  return fetchMock;
}

afterEach(() => forgetEverything());

describe('the release page', () => {
  it('with the module off says so and asks for nothing', () => {
    const fetchMock = mockFetch();
    show('/releases/rel-2026-11', { plan: false, review: false, boardSummary: true });
    expect(screen.getByText(/Proof and release are switched off/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists the releases to choose between, the unreleased and those released lately', async () => {
    answering(() => jsonResponse(200, pack));
    show('/releases');
    const list = await screen.findByRole('list', { name: 'Releases' });
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['2026.11', '/releases/rel-2026-11'],
      ['2026.10 <i>x</i>', '/releases/rel-2026-10'],
    ]);
    expect(within(list).getByText(/released 2026-11-02/)).toBeVisible();
    expect(document.querySelector('i')).toBeNull();
  });

  it('where a fix version is a deployment, release notes are shown for each release, named for the release', async () => {
    const hash = 'cd'.repeat(32);
    answering(() =>
      jsonResponse(200, {
        ...pack,
        bySubject: {
          deployment: { id: 'rel-2026-11', name: '2026.11', changeLogHash: hash, testSummaryHash: hash },
          releases: [
            {
              key: 'REL-1',
              name: 'Claims pilot',
              out: false,
              slices: ['CLAIM-1'],
              releaseNotes: '# Release notes: Claims pilot\n',
              hash,
            },
          ],
          inNoRelease: ['QUOTE-3'],
        },
      }),
    );
    show();
    expect(await screen.findByRole('heading', { name: 'Release notes of each release' })).toBeVisible();
    expect(screen.getByText('Release notes: Claims pilot')).toBeVisible();
    expect(screen.getByText(/No release holds: QUOTE-3/)).toBeVisible();
  });

  it('shows the three groups at a glance, each ticket with its reason', async () => {
    answering(() => jsonResponse(200, pack));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' })).toBeVisible();
    const group = (name: string) => screen.getByRole('region', { name });
    expect(within(group('Proved and ready (1)')).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute(
      'href',
      '/slices/CLAIM-1',
    );
    expect(
      within(group('Proved and ready (1)')).getByText(/Evidence complete in production: 2 of 2 examples/),
    ).toBeVisible();
    expect(
      within(group('Proved and ready (1)')).getByText(/Dark tasks in this release: CLAIM-13/),
    ).toBeVisible();
    const dark = group('Dark and safe to ship (1)');
    // A task opens its slice's page; its title is text, whatever it holds.
    expect(within(dark).getByRole('link', { name: 'CLAIM-6' })).toHaveAttribute('href', '/slices/CLAIM-3');
    expect(within(dark).getByText('Attach a photo <script>alert(1)</script>')).toBeVisible();
    expect(within(dark).getByText('Dark')).toBeVisible();
    const attention = group('Needs attention (1)');
    expect(within(attention).getByText(/Not merged: pull request #19 is still open/)).toBeVisible();
    expect(within(attention).getByText(/The example changed after it was proved/)).toBeVisible();
    expect(
      within(attention).getByText(/The flag is recorded as on for everyone, but the stage is not Released/),
    ).toBeVisible();
    expect(document.querySelector('script')).toBeNull();
    expect(
      screen.getByText(/1 ticket proved and ready, 1 dark and safe to ship, 1 needs attention/),
    ).toBeVisible();
    expect(screen.getByText(/QUOTE-71/)).toBeVisible();
    expect(screen.getByText(/and 2 more/)).toBeVisible();
    expect(screen.getByText(/neither a slice, a task nor a defect/)).toBeVisible();
  });

  it('with an environment map, each slice says what its proving environment talks to, and one proved only against a stand-in is pointed out as advice', async () => {
    const mapped = {
      ...pack,
      items: pack.items.map((one) =>
        one.key === 'CLAIM-1' ? { ...one, provedAgainst: 'stand-in', standInOnly: ['CLAIM-1-E2'] } : one,
      ),
    };
    answering(() => jsonResponse(200, mapped));
    show();
    await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' });
    const group = screen.getByRole('region', { name: 'Proved and ready (1)' });
    expect(within(group).getByText('Evidence in production is against a stand-in.')).toBeVisible();
    expect(
      within(group).getByText(
        'Evidence only against a stand-in: CLAIM-1-E2. No environment that talks to the real system holds a pass for it. Advice only: nothing is held for this.',
      ),
    ).toBeVisible();
    // Nothing is said beside a ticket the server said nothing of.
    expect(screen.getAllByText(/Evidence in production is/)).toHaveLength(1);
  });

  it('says beside the documents when they were drawn, what from, and how long a drawn copy is held', async () => {
    answering(() =>
      jsonResponse(200, {
        ...pack,
        drawn: { at: '2026-11-23T09:00:00.000Z', from: 'the tickets and the notes', heldSeconds: 5 },
      }),
    );
    show();
    expect(
      await screen.findByText(
        'Drawn on 2026-11-23 at 09:00 UTC from the tickets and the notes. None is written by hand. A drawn copy is served again for up to 5 seconds, so what is shown may be that much older than its source; nothing older is kept.',
      ),
    ).toBeVisible();
  });

  it('shows each slice’s one flag name where one is known, and points out two different names', async () => {
    answering(() =>
      jsonResponse(200, {
        ...pack,
        items: pack.items.map((one) =>
          one.key === 'CLAIM-1'
            ? {
                ...one,
                flagName: {
                  name: 'claims.photo-upload',
                  from: 'approved-plan',
                  pointedOut: ['Two names for one flag: a and b.'],
                },
              }
            : one,
        ),
      }),
    );
    show();
    await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' });
    const group = screen.getByRole('region', { name: 'Proved and ready (1)' });
    expect(within(group).getByText('Flag: claims.photo-upload.')).toBeVisible();
    expect(within(group).getByText('Two names for one flag: a and b.')).toBeVisible();
    expect(screen.getAllByText(/^Flag: /)).toHaveLength(1);
  });

  it('shows what the flag service says of a slice’s flag beside the record, marked as read from there, with a difference as advice', async () => {
    const flagService = {
      service: 'LaunchDarkly',
      flagKey: 'claims.photo-upload',
      status: 'read',
      existence: 'there',
      environment: 'production',
      rung: 'group',
      audience: '25% of users',
      environments: [{ name: 'production', on: true }],
      changedAt: '2026-12-01T10:00:00.000Z',
      advice: [
        'The ladder records the flag as off, and LaunchDarkly shows it as on for a group in production.',
      ],
    };
    answering(() =>
      jsonResponse(200, {
        ...pack,
        items: pack.items.map((one) => (one.key === 'CLAIM-1' ? { ...one, flagService } : one)),
      }),
    );
    show();
    await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' });
    const group = screen.getByRole('region', { name: 'Proved and ready (1)' });
    expect(
      within(group).getByText(
        'Read from LaunchDarkly: on for a group (25% of users) in production, last changed 2026-12-01.',
      ),
    ).toBeVisible();
    expect(
      within(group).getByText(/The ladder records the flag as off, and LaunchDarkly shows it/),
    ).toBeVisible();
    expect(screen.getAllByText(/Read from LaunchDarkly/)).toHaveLength(1);
  });

  it('offers the move to Released beside a slice the server says it of, and beside no other', async () => {
    answering(() =>
      jsonResponse(200, {
        ...pack,
        items: pack.items.map((one) => (one.key === 'CLAIM-1' ? { ...one, offerReleased: true } : one)),
      }),
    );
    show();
    await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' });
    const group = screen.getByRole('region', { name: 'Proved and ready (1)' });
    expect(
      within(group).getByText(
        'The flag is recorded as on for everyone, and this slice is not in Released. If it is released, move it there: it is your own move, and every gate is asked as usual. Rangefinder never moves it for you.',
      ),
    ).toBeVisible();
    expect(screen.getAllByText(/If it is released, move it there/)).toHaveLength(1);
  });

  it('a slice shown from several stories is one ticket, with each of its stories and what it is to the release', async () => {
    const grouped: ReleasePackResponse = {
      ...pack,
      items: [
        {
          ...item,
          key: 'CLAIM-30',
          title: 'See a claim change status',
          group: 'attention',
          reason:
            'Not dark, and evidence not complete in production. Of its 3 stories, CLAIM-30 and CLAIM-31 carry this release; CLAIM-32 does not.',
          stories: [
            {
              key: 'CLAIM-30',
              title: '[iOS] See a claim <b>change</b>',
              url: null,
              inRelease: true,
              dark: false,
            },
            { key: 'CLAIM-31', title: '[And] See a claim change', url: null, inRelease: true, dark: true },
            { key: 'CLAIM-32', title: '[Web] See a claim change', url: null, inRelease: false, dark: null },
            {
              key: 'CLAIM-29',
              title: '[TV] See a claim change',
              url: null,
              inRelease: true,
              dark: false,
              left: true,
            },
          ],
        },
      ],
    };
    answering(() => jsonResponse(200, grouped));
    show();
    const attention = await screen.findByRole('region', { name: 'Needs attention (1)' });
    expect(within(attention).getAllByRole('link', { name: 'CLAIM-30' })).toHaveLength(1);
    const stories = within(attention).getByRole('list', { name: 'The stories of CLAIM-30' });
    const lines = within(stories)
      .getAllByRole('listitem')
      .map((line) => line.textContent);
    expect(lines).toEqual([
      'CLAIM-30 [iOS] See a claim <b>change</b>: in this release',
      'CLAIM-31 [And] See a claim change: in this release, carries the dark label',
      'CLAIM-32 [Web] See a claim change: not in this release',
      'CLAIM-29 [TV] See a claim change: in this release; no longer shown as part of this slice, and counted here with it',
    ]);
    expect(within(attention).getByText(/Shown as one slice from 4 stories/)).toBeVisible();
  });

  it('shows each document as text, to copy or to download', async () => {
    const user = userEvent.setup();
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    answering(() => jsonResponse(200, pack));
    show();
    await user.click(await screen.findByText('Technical change log'));
    const region = screen.getByRole('region', { name: 'Technical change log' });
    expect(region.textContent).toContain('- #17 CLAIM-13 \\<b\\>');
    expect(region.querySelector('b')).toBeNull();
    await user.click(
      within(region.parentElement as HTMLElement).getByRole('button', {
        name: 'Copy the technical change log',
      }),
    );
    expect(copied).toEqual([pack.documents.changeLog]);
    expect(await screen.findByText('Copied.')).toBeVisible();
    // A download is a Blob handed to the browser: never a data: address, which some browsers refuse or cut short.
    const made: Blob[] = [];
    const revoked: string[] = [];
    const clicked: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        made.push(blob);
        return 'blob:made';
      },
      revokeObjectURL: (url: string) => void revoked.push(url),
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(`${this.download}|${this.getAttribute('href')}`);
    });
    await user.click(
      within(region.parentElement as HTMLElement).getByRole('button', {
        name: 'Download the technical change log',
      }),
    );
    expect(clicked).toEqual(['2026.11-change-log.md|blob:made']);
    expect(made[0]?.type).toBe('text/markdown;charset=utf-8');
    expect(await made[0]?.text()).toBe(pack.documents.changeLog);
    expect(revoked).toEqual(['blob:made']);
    expect(document.querySelector('a[href^="data:"]')).toBeNull();
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('downloads all three documents as one Markdown file', async () => {
    const user = userEvent.setup();
    answering(() => jsonResponse(200, pack));
    show();
    const button = await screen.findByRole('button', { name: 'Download release pack' });
    const made: Blob[] = [];
    const clicked: string[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (blob: Blob) => {
        made.push(blob);
        return 'blob:pack';
      },
      revokeObjectURL: () => {},
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(`${this.download}|${this.getAttribute('href')}`);
    });
    await user.click(button);
    expect(clicked).toEqual(['2026.11-release-pack.md|blob:pack']);
    const text = (await made[0]?.text()) ?? '';
    expect(made[0]?.type).toBe('text/markdown;charset=utf-8');
    expect(text).toContain(`Pack ${pack.hash.slice(0, 12)}`);
    expect(text).toContain(pack.documents.changeLog.trim());
    expect(text).toContain(pack.documents.releaseNotes.trim());
    expect(text).toContain(pack.documents.testSummary.trim());
    expect(text.indexOf('# Technical change log')).toBeLessThan(text.indexOf('# Release notes'));
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('the owner records a decision bound to the pack they were shown, only on pressing the button', async () => {
    const user = userEvent.setup();
    const decided = {
      ...pack,
      decisions: [
        {
          release: '2026.11',
          versionId: 'rel-2026-11',
          decision: 'release' as const,
          reason: 'Proved.',
          by: 'Ana Lima',
          email: 'ana@example.test',
          at: '2026-11-24T10:00:00.000Z',
          packHash: pack.hash,
          tickets: pack.tickets,
          current: true,
          samePack: true,
          slices: 1,
          of: 1,
        },
      ],
    };
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === '/api/releases') return jsonResponse(200, versions);
      return jsonResponse(200, init?.method === 'POST' ? decided : pack);
    });
    show();
    expect(await screen.findByText('No decision is recorded for this release.')).toBeVisible();
    await user.click(screen.getByLabelText('Do not release'));
    await user.click(screen.getByLabelText('Release'));
    expect(fetchMock.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    // A decision needs a reason.
    await user.click(screen.getByRole('button', { name: 'Record my decision' }));
    expect(screen.getByText('Give your reason.')).toBeVisible();
    expect(fetchMock.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    await user.type(screen.getByLabelText('Your reason'), 'Proved.');
    await user.click(screen.getByRole('button', { name: 'Record my decision' }));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/releases/rel-2026-11/decision');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      decision: 'release',
      reason: 'Proved.',
      packHash: pack.hash,
    });
    expect(await screen.findByText(/Release, by Ana Lima on 2026-11-24/)).toBeVisible();
    expect(screen.getByText(/Recorded on every slice of the release, on this pack/)).toBeVisible();
    expect(screen.getByText(/It releases nothing/)).toBeVisible();
  });

  it('a decision made on an older pack says so; someone who is no owner is told why they cannot decide', async () => {
    const stale = {
      ...pack,
      canDecide: false,
      whyNot:
        'Only a release owner records the decision: the addresses in release.owners in the config file.',
      decisions: [
        {
          ...made,
          decision: 'release' as const,
          reason: 'Go.',
          by: 'Ben Okoro',
          email: 'ben@example.test',
          at: '2026-11-25T10:00:00.000Z',
          packHash: pack.hash,
          tickets: pack.tickets,
          current: false,
          samePack: true,
          slices: 2,
          of: 3,
        },
        {
          ...made,
          decision: 'do-not-release' as const,
          reason: 'A defect.',
          by: 'Ana Lima',
          email: 'ana@example.test',
          at: '2026-11-24T10:00:00.000Z',
          packHash: 'cd'.repeat(32),
          tickets: ['CLAIM-1'],
          current: false,
          samePack: false,
          slices: 3,
          of: 3,
        },
      ],
    };
    answering(() => jsonResponse(200, stale));
    show();
    // Two owners who decided differently are both shown, newest first; neither is called current.
    const lines = within(await screen.findByRole('list', { name: 'Decisions recorded' })).getAllByRole(
      'listitem',
    );
    expect(lines[0]).toHaveTextContent(/Release, by Ben Okoro on 2026-11-25/);
    expect(lines[0]).toHaveTextContent(/Recorded on 2 of 3 slices/);
    expect(lines[1]).toHaveTextContent(/Do not release, by Ana Lima on 2026-11-24/);
    expect(lines[1]).toHaveTextContent(/made on an older pack/);
    expect(screen.getByText(/No decision covers the release as it is now/)).toBeVisible();
    expect(screen.getByText(/Only a release owner records the decision/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record my decision' })).toBeNull();
  });

  it('a decision the same owner has since replaced is still shown, as made, and says it was replaced', async () => {
    const one = {
      ...made,
      by: 'Ana Lima',
      email: 'ana@example.test',
      packHash: pack.hash,
      tickets: pack.tickets,
      samePack: true,
      slices: 3,
      of: 3,
    };
    answering(() =>
      jsonResponse(200, {
        ...pack,
        decisions: [
          {
            ...one,
            decision: 'do-not-release' as const,
            reason: 'A defect came in.',
            at: '2026-11-25T10:00:00.000Z',
            current: true,
          },
          {
            ...one,
            decision: 'release' as const,
            reason: 'Proved.',
            at: '2026-11-24T10:00:00.000Z',
            current: false,
            replaced: true as const,
          },
        ],
      }),
    );
    show();
    const lines = within(await screen.findByRole('list', { name: 'Decisions recorded' })).getAllByRole(
      'listitem',
    );
    expect(lines.map((line) => line.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Do not release, by Ana Lima on 2026-11-25. A defect came in. Recorded on every slice of the release, on this pack.',
      'Replaced by a later decision of Ana Lima. Release, by Ana Lima on 2026-11-24. Proved. Recorded on all 3 slices, on this pack.',
    ]);
  });

  it('shows the notice an answer carries when a gate-log line could not be written', async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === '/api/releases') return jsonResponse(200, versions);
      if (init?.method !== 'POST') return jsonResponse(200, pack);
      return new Response(JSON.stringify(pack), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-rangefinder-notice': encodeURIComponent(
            'Recorded; its gate-log line could not be written: the tracker took too long.',
          ),
        },
      });
    });
    show();
    await user.click(await screen.findByRole('radio', { name: 'Release' }));
    await user.type(screen.getByLabelText('Your reason'), 'Go.');
    await user.click(screen.getByRole('button', { name: 'Record my decision' }));
    expect(
      await screen.findByText('Recorded; its gate-log line could not be written: the tracker took too long.'),
    ).toBeVisible();
  });

  it('says which tickets a decision is not written on, and why, beside the decision', async () => {
    answering(() =>
      jsonResponse(200, {
        ...pack,
        leftOut: [{ key: 'CLAIM-40', why: 'It is not among the stories that are read.' }],
      }),
    );
    show();
    const left = await screen.findByRole('list', { name: 'Not written on' });
    expect(
      within(left)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual(['CLAIM-40: It is not among the stories that are read.']);
    expect(
      screen.getByText(
        /A decision is written on every slice of the release that can hold one\. It is not written on:/,
      ),
    ).toBeVisible();
  });

  it('when the pack changed under the person, the refusal says to read it again', async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url) === '/api/releases') return jsonResponse(200, versions);
      return init?.method === 'POST' ? jsonResponse(409, { error: 'pack_changed' }) : jsonResponse(200, pack);
    });
    show();
    await user.click(await screen.findByLabelText('Release'));
    await user.type(screen.getByLabelText('Your reason'), 'Go.');
    await user.click(screen.getByRole('button', { name: 'Record my decision' }));
    expect(await screen.findByText(/The release has changed since you opened it/)).toBeVisible();
  });

  it('a release that is not there says so', async () => {
    answering(() => jsonResponse(404, { error: 'release_not_found' }));
    show('/releases/nope');
    expect(await screen.findByText(/That release was not found/)).toBeVisible();
    vi.restoreAllMocks();
  });
});

describe("the tester's two questions on a release's page", () => {
  it('are shown beside each slice as answered, read in one request apart from the pack', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) => {
      if (String(url).startsWith('/api/proof/tester?keys=')) {
        return jsonResponse(200, {
          slices: [
            {
              key: 'CLAIM-1',
              tester: {
                automatedBuild: {
                  answer: 'yes',
                  line: 'In the pipeline.',
                  by: 'Ana Lima',
                  at: '2026-11-27T09:00:00.000Z',
                },
                leftByHand: null,
              },
            },
          ],
        });
      }
      return jsonResponse(200, pack);
    });
    show();
    expect(await screen.findByText('Tests part of the automated build: yes. In the pipeline.')).toBeVisible();
    expect(screen.getByText('Anything left to test by hand: not said.')).toBeVisible();
    const asked = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.startsWith('/api/proof/tester'));
    expect(asked).toHaveLength(1);
    expect(decodeURIComponent(asked[0] ?? '')).toContain('CLAIM-1');
  });

  it('are left out, and the page is as it was, when they cannot be read', async () => {
    answering(() => jsonResponse(200, pack));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' })).toBeVisible();
    expect(screen.queryByText(/Tests part of the automated build/)).toBeNull();
  });
});

describe("what a slice is expected to show, on a release's page", () => {
  it('is shown beside each slice with its review date, read in one request apart from the pack', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) => {
      if (String(url).startsWith('/api/learn?keys=')) {
        return jsonResponse(200, {
          slices: [
            {
              key: 'CLAIM-1',
              expectation: {
                lines: [{ expect: 'More claims are sent with a photo.', number: '30% of claims' }],
                reviewOn: '2026-12-10',
                by: 'Ana Lima',
                at: '2026-11-27T09:00:00.000Z',
                review: { state: 'to-come', days: 12 },
              },
            },
          ],
        });
      }
      return jsonResponse(200, pack);
    });
    show();
    expect(
      await screen.findByText(
        'Expected: More claims are sent with a photo. Number: 30% of claims. Review on 2026-12-10, in 12 days.',
      ),
    ).toBeVisible();
    const asked = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/learn?'));
    expect(asked).toHaveLength(1);
  });

  it('says so of a slice with none, and says nothing at all when it cannot be read', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      String(url).startsWith('/api/learn?keys=')
        ? jsonResponse(200, { slices: [{ key: 'CLAIM-1', expectation: null }] })
        : jsonResponse(200, pack),
    );
    const first = show();
    expect(await screen.findByText('Expected: nothing is written down.')).toBeVisible();
    first.unmount();
    answering(() => jsonResponse(200, pack));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' })).toBeVisible();
    expect(screen.queryByText(/^Expected:/)).toBeNull();
  });
});

describe("health signals on a release's page", () => {
  const SPECIFY = { ...on, specify: true };
  const signals = {
    slices: [{ key: 'CLAIM-1', state: 'none', count: 0 }],
    notLookedAt: 0,
  };

  it('each slice says whether it has health signals, read in one request apart from the pack, and only where Specify is on', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      String(url) === '/api/releases/rel-2026-11/health-signals'
        ? jsonResponse(200, signals)
        : jsonResponse(200, pack),
    );
    show(undefined, SPECIFY);
    expect(
      await screen.findByText(
        'Health signals: none written. Nobody has said what healthy looks like once this is released.',
      ),
    ).toBeVisible();
    const asked = fetchMock.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u === '/api/releases/rel-2026-11/health-signals');
    expect(asked).toHaveLength(1);
    cleanup();
    fetchMock.mockClear();
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Release 2026.11' })).toBeVisible();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('health-signals'))).toBe(false);
    expect(screen.queryByText(/Health signals:/)).toBeNull();
  });

  it.each([
    [{ state: 'written', count: 2 }, 'Health signals: 2 written.'],
    [{ state: 'written', count: 1 }, 'Health signals: 1 written.'],
    [
      { state: 'not-known', count: 0 },
      'Health signals: not known. The specification on this slice could not be read.',
    ],
    [{ state: 'not-asked', count: 0, kind: 'spike' }, 'Health signals: not asked of a spike.'],
    [{ state: 'not-asked', count: 0, kind: 'enabling' }, 'Health signals: not asked of enabling work.'],
  ])('says %j as "%s"', async (said, words) => {
    answering(() => jsonResponse(200, pack));
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      String(url) === '/api/releases/rel-2026-11/health-signals'
        ? jsonResponse(200, { slices: [{ key: 'CLAIM-1', ...said }], notLookedAt: 0 })
        : jsonResponse(200, pack),
    );
    show(undefined, SPECIFY);
    expect(await screen.findByText(words)).toBeVisible();
  });

  it('says how many slices were not looked at, when the release has more than are read in full', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      String(url) === '/api/releases/rel-2026-11/health-signals'
        ? jsonResponse(200, { ...signals, notLookedAt: 5 })
        : jsonResponse(200, pack),
    );
    show(undefined, SPECIFY);
    expect(
      await screen.findByText(
        'Health signals were not looked at for 5 slices of this release: only the slices read in full are. Nothing is known of theirs.',
      ),
    ).toBeVisible();
  });

  it('a decision held by the gate shows why and asks for a comment; with it the decision is sent again, answering the gate', async () => {
    const user = userEvent.setup();
    const gate = {
      id: 'health-signals-before-release',
      name: 'Released without health signals',
      reason: '1 of the 3 slices of this release has no health signal written: QUOTE-4.',
    };
    const fetchMock = mockFetch();
    const posts: unknown[] = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        return body.comment
          ? jsonResponse(200, pack)
          : jsonResponse(409, { error: 'comment_needed', gates: [gate] });
      }
      return String(url) === '/api/releases/rel-2026-11/health-signals'
        ? jsonResponse(200, signals)
        : jsonResponse(200, { ...pack, canDecide: true, whyNot: null });
    });
    show(undefined, SPECIFY);
    await user.click(await screen.findByRole('radio', { name: 'Release' }));
    await user.type(screen.getByLabelText('Your reason'), 'Proved.');
    await user.click(screen.getByRole('button', { name: 'Record my decision' }));
    const asked = await screen.findByRole('group', { name: 'A comment is needed to go on' });
    expect(asked).toHaveTextContent('Released without health signals');
    expect(asked).toHaveTextContent(
      '1 of the 3 slices of this release has no health signal written: QUOTE-4.',
    );
    expect(asked).toHaveTextContent('Nothing was recorded. With your comment the decision is recorded.');
    // The page says where the comment is kept: whole, with the decision, and shown on this page.
    expect(asked).toHaveTextContent(
      'Your comment is kept whole in a note of its own beside the decision, on each slice of the release, and shown here with the decision. The gate log of each slice it is about points to it.',
    );
    // A comment nobody can see is not sent.
    await user.click(screen.getByRole('button', { name: 'Record my decision with this comment' }));
    expect(posts).toHaveLength(1);
    expect(screen.getByText('Say why, in a few words.')).toBeVisible();
    await user.type(screen.getByLabelText('Your comment'), 'They come on Monday.');
    await user.click(screen.getByRole('button', { name: 'Record my decision with this comment' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({
      decision: 'release',
      reason: 'Proved.',
      packHash: pack.hash,
      comment: 'They come on Monday.',
      gates: ['health-signals-before-release'],
    });
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'A comment is needed to go on' })).toBeNull(),
    );
  });
});

describe('the gate comment of a decision', () => {
  it('is shown whole with the decision it was given with, saying which gate and which slices', async () => {
    const LONG = `${'Signals come with the next slice. '.repeat(25)}END`;
    const decided = {
      release: '2026.11',
      versionId: 'rel-2026-11',
      decision: 'release',
      reason: 'Proved.',
      by: 'Ana Lima',
      email: 'ana@example.test',
      at: '2026-11-24T09:00:00.000Z',
      packHash: pack.hash,
      tickets: pack.tickets,
      gateComment: { comment: LONG, gates: ['health-signals-before-release'], slices: ['QUOTE-4'] },
      current: true,
      samePack: true,
      slices: 3,
      of: 3,
    };
    answering(() => jsonResponse(200, { ...pack, decisions: [decided] }));
    show();
    const line = within(await screen.findByRole('list', { name: 'Decisions recorded' })).getByRole(
      'listitem',
    );
    expect(line).toHaveTextContent(`Gate comment (health-signals-before-release; about QUOTE-4): ${LONG}`);
  });
});
