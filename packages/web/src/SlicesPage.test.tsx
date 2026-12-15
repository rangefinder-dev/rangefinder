import type { SliceSummary } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { SlicesPage } from './SlicesPage';
import { jsonResponse, mockFetch, sliceSummary } from './test/fixtures';

function renderPage() {
  return render(
    <MemoryRouter>
      <SlicesPage />
    </MemoryRouter>,
  );
}

const VIEW_KEY = 'rangefinder.slices-view';
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const photo = { key: 'CLAIM-100', title: 'Claims by photo', url: null };
const quotes = { key: 'CLAIM-20', title: 'Quotes', url: null };

function slice(
  key: string,
  stage: SliceSummary['stage'],
  feature: SliceSummary['feature'],
  updatedAt: string | null,
  title = `Slice ${key}`,
): SliceSummary {
  return { ...sliceSummary, key, title, stage, feature, featureKey: feature?.key ?? null, updatedAt };
}

/** Two stale slices (CLAIM-2 and CLAIM-10); one old but in build; one fresh; one with no feature and no known update. */
const several = (): SliceSummary[] => [
  slice('CLAIM-1', 'in-build', photo, LONG_AGO, 'Photo of one receipt'),
  slice('CLAIM-2', 'backlog', photo, LONG_AGO, 'Photo of many receipts'),
  slice('CLAIM-3', 'planning', quotes, new Date().toISOString(), 'A quote by email'),
  slice('CLAIM-4', 'backlog', null, null, 'Tidy the forms'),
  slice('CLAIM-10', 'planning', photo, LONG_AGO, 'Photo from the gallery'),
];

async function renderSeveral() {
  mockFetch(jsonResponse(200, { slices: several(), problems: [] }));
  const view = renderPage();
  await screen.findByRole('link', { name: 'CLAIM-1' });
  return view;
}

const group = (summary: string): HTMLElement => {
  const details = screen.getByText(summary).closest('details');
  if (!details) throw new Error(`no group called ${summary}`);
  return details;
};
const keysIn = (element: HTMLElement): string[] =>
  within(element)
    .getAllByRole('link')
    .map((link) => link.textContent ?? '');
const summaries = (): string[] =>
  [...document.querySelectorAll('details > summary')].map((s) => s.textContent ?? '');
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');

describe('SlicesPage: grouping', () => {
  beforeEach(() => localStorage.clear());

  it('groups by feature unless told otherwise: features in key order, "No feature" last, each with its count', async () => {
    await renderSeveral();

    expect(screen.getByLabelText('Group by')).toHaveValue('feature');
    expect(summaries()).toEqual([
      'Quotes (CLAIM-20) · 1 slice',
      'Claims by photo (CLAIM-100) · 3 slices',
      'No feature · 1 slice',
    ]);
    // Inside a group: by stage, then by key.
    expect(keysIn(group('Claims by photo (CLAIM-100) · 3 slices'))).toEqual([
      'CLAIM-2',
      'CLAIM-10',
      'CLAIM-1',
    ]);
    // The feature is the group's name, so its column is not repeated in every row.
    const table = within(group('Quotes (CLAIM-20) · 1 slice'));
    expect(table.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Slice',
      'Title',
      'Stage',
      'Progress',
    ]);
    expect(table.getByRole('region', { name: 'Slices: Quotes (CLAIM-20)' })).toHaveAttribute('tabindex', '0');
  });

  it('names a feature that could not be read by its key alone', async () => {
    mockFetch(
      jsonResponse(200, {
        slices: [{ ...slice('CLAIM-1', 'planning', null, null), featureKey: 'CLAIM-77' }],
        problems: [],
      }),
    );
    renderPage();
    expect(await screen.findByText('CLAIM-77 · 1 slice')).toBeVisible();
  });

  it('groups by stage in the order of the workflow, leaving empty stages out and dropping the stage column', async () => {
    await renderSeveral();
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'Stage');

    expect(summaries()).toEqual(['Backlog · 2 slices', 'Planning · 2 slices', 'In build · 1 slice']);
    expect(keysIn(group('Planning · 2 slices'))).toEqual(['CLAIM-3', 'CLAIM-10']);
    const headers = within(group('Planning · 2 slices')).getAllByRole('columnheader');
    expect(headers.map((h) => h.textContent)).toEqual(['Slice', 'Title', 'Feature', 'Progress']);
  });

  it('shows one table with every column, and no sections, when not grouped', async () => {
    await renderSeveral();
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'None');

    expect(summaries()).toEqual([]);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Slice',
      'Title',
      'Feature',
      'Stage',
      'Progress',
    ]);
    expect(keysIn(screen.getByRole('region', { name: 'Slices' }))).toEqual([
      'CLAIM-1',
      'CLAIM-2',
      'CLAIM-3',
      'CLAIM-4',
      'CLAIM-10',
    ]);
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
  });

  it('collapses and expands a group from its summary', async () => {
    await renderSeveral();
    const quotesGroup = group('Quotes (CLAIM-20) · 1 slice');
    expect(quotesGroup).toHaveAttribute('open');
    expect(screen.getByRole('link', { name: 'CLAIM-3' })).toBeVisible();

    await userEvent.click(screen.getByText('Quotes (CLAIM-20) · 1 slice'));
    expect(quotesGroup).not.toHaveAttribute('open');
    expect(screen.getByRole('link', { name: 'CLAIM-3', hidden: true })).not.toBeVisible();
    expect(group('No feature · 1 slice')).toHaveAttribute('open');

    await userEvent.click(screen.getByText('Quotes (CLAIM-20) · 1 slice'));
    expect(quotesGroup).toHaveAttribute('open');
    expect(stored().collapsed).toEqual([]);
  });

  it('collapses and expands every group at once', async () => {
    await renderSeveral();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(document.querySelectorAll('details[open]')).toHaveLength(0);
    expect(document.querySelectorAll('details')).toHaveLength(3);

    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(document.querySelectorAll('details[open]')).toHaveLength(3);
  });
});

describe('SlicesPage: hiding stale slices', () => {
  beforeEach(() => localStorage.clear());

  it('hides nothing until asked', async () => {
    await renderSeveral();
    expect(screen.getByLabelText('Hide stale')).not.toBeChecked();
    expect(screen.getByLabelText('not updated in this many days')).toHaveValue(30);
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.queryByText(/stale slices? hidden/)).not.toBeInTheDocument();
  });

  it('hides backlog and ready slices not updated for 30 days, says how many, and can show them again', async () => {
    await renderSeveral();
    await userEvent.click(screen.getByLabelText('Hide stale'));

    // Old but in build stays; so does the one whose update time is unknown, and the fresh one.
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['CLAIM-3', 'CLAIM-1', 'CLAIM-4']);
    expect(screen.getByText('2 stale slices hidden')).toBeVisible();
    expect(screen.getByText('Claims by photo (CLAIM-100) · 1 slice')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Show them' }));
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getByLabelText('Hide stale')).not.toBeChecked();
    expect(screen.queryByText(/stale slices? hidden/)).not.toBeInTheDocument();
  });

  it('counts in days: a slice updated ten days ago is stale at 7 days and not at 30', async () => {
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    mockFetch(
      jsonResponse(200, {
        slices: [
          slice('CLAIM-1', 'planning', photo, tenDaysAgo),
          slice('CLAIM-2', 'in-build', photo, tenDaysAgo),
        ],
        problems: [],
      }),
    );
    renderPage();
    await screen.findByRole('link', { name: 'CLAIM-1' });
    await userEvent.click(screen.getByLabelText('Hide stale'));
    expect(screen.getAllByRole('link')).toHaveLength(2);

    const days = screen.getByLabelText('not updated in this many days');
    await userEvent.clear(days);
    // Nothing usable is typed yet, so the last good number still applies.
    expect(screen.getAllByRole('link')).toHaveLength(2);
    await userEvent.type(days, '7');
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['CLAIM-2']);
    expect(screen.getByText('1 stale slice hidden')).toBeVisible();

    // Out of range is not taken up; leaving the field puts the number in use back.
    await userEvent.clear(days);
    await userEvent.type(days, '0');
    expect(screen.getByText('1 stale slice hidden')).toBeVisible();
    await userEvent.tab();
    expect(days).toHaveValue(7);
    expect(stored().staleDays).toBe(7);
  });

  it('says "No slices match", with a way back, when the filters leave nothing', async () => {
    mockFetch(jsonResponse(200, { slices: [slice('CLAIM-2', 'backlog', photo, LONG_AGO)], problems: [] }));
    renderPage();
    await screen.findByRole('link', { name: 'CLAIM-2' });
    await userEvent.click(screen.getByLabelText('Hide stale'));

    expect(screen.getByText('No slices match')).toBeVisible();
    expect(screen.queryByText('No slices in flight')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('link', { name: 'CLAIM-2' })).toBeVisible();
    expect(screen.getByLabelText('Hide stale')).not.toBeChecked();
  });
});

describe('SlicesPage: the text filter', () => {
  beforeEach(() => localStorage.clear());

  it('matches the key, the title or the feature title, whatever the letter case', async () => {
    await renderSeveral();
    const filter = screen.getByLabelText('Filter');

    await userEvent.type(filter, 'GALLERY');
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['CLAIM-10']);

    await userEvent.clear(filter);
    await userEvent.type(filter, 'quotes');
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['CLAIM-3']);

    await userEvent.clear(filter);
    await userEvent.type(filter, 'claim-1');
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual(['CLAIM-10', 'CLAIM-1']);

    await userEvent.clear(filter);
    await userEvent.type(filter, 'no such thing');
    expect(screen.getByText('No slices match')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(filter).toHaveValue('');
    expect(screen.getAllByRole('link')).toHaveLength(5);
  });

  it('counts as hidden only the stale slices the filter would have shown', async () => {
    await renderSeveral();
    await userEvent.click(screen.getByLabelText('Hide stale'));
    await userEvent.type(screen.getByLabelText('Filter'), 'gallery');
    expect(screen.getByText('1 stale slice hidden')).toBeVisible();
    expect(screen.getByText('No slices match')).toBeVisible();
  });

  it('shows what is typed as text, never as markup', async () => {
    await renderSeveral();
    await userEvent.type(screen.getByLabelText('Filter'), '<img src=x>');
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('SlicesPage: what the browser remembers', () => {
  beforeEach(() => localStorage.clear());

  it('remembers the grouping, the filters and which groups are collapsed across a remount', async () => {
    const first = await renderSeveral();
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'Stage');
    await userEvent.click(screen.getByLabelText('Hide stale'));
    await userEvent.type(screen.getByLabelText('Filter'), 'photo');
    await userEvent.click(screen.getByText('In build · 1 slice'));
    first.unmount();

    expect(stored()).toEqual({
      groupBy: 'stage',
      hideStale: true,
      staleDays: 30,
      filter: 'photo',
      collapsed: ['stage:in-build'],
    });

    await renderSeveral().catch(() => undefined);
    expect(screen.getByLabelText('Group by')).toHaveValue('stage');
    expect(screen.getByLabelText('Hide stale')).toBeChecked();
    expect(screen.getByLabelText('Filter')).toHaveValue('photo');
    expect(group('In build · 1 slice')).not.toHaveAttribute('open');
    expect(screen.getByText('2 stale slices hidden')).toBeVisible();
  });

  it('keeps what is collapsed under one grouping apart from the other', async () => {
    await renderSeveral();
    await userEvent.click(screen.getByText('No feature · 1 slice'));
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'Stage');
    expect(document.querySelectorAll('details:not([open])')).toHaveLength(0);
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'Feature');
    expect(group('No feature · 1 slice')).not.toHaveAttribute('open');
  });

  it.each([
    ['not JSON', '{nope'],
    ['not an object', '"feature"'],
    ['null', 'null'],
    ['an array', '[1,2]'],
    [
      'every setting wrong',
      JSON.stringify({ groupBy: 'colour', hideStale: 'yes', staleDays: 9999, filter: 7, collapsed: 'all' }),
    ],
    [
      'a filter far too long',
      JSON.stringify({ filter: 'x'.repeat(5000), collapsed: Array.from({ length: 5000 }, () => 'x') }),
    ],
  ])('falls back to the defaults when what was stored is %s', async (_what, value) => {
    localStorage.setItem(VIEW_KEY, value);
    await renderSeveral();
    expect(screen.getByLabelText('Group by')).toHaveValue('feature');
    expect(screen.getByLabelText('Hide stale')).not.toBeChecked();
    expect(screen.getByLabelText('not updated in this many days')).toHaveValue(30);
    expect(screen.getByLabelText('Filter')).toHaveValue('');
    expect(document.querySelectorAll('details[open]')).toHaveLength(3);
  });

  it('keeps the settings that are good when one is bad', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ groupBy: 'stage', staleDays: 0, hideStale: true }));
    await renderSeveral();
    expect(screen.getByLabelText('Group by')).toHaveValue('stage');
    expect(screen.getByLabelText('Hide stale')).toBeChecked();
    expect(screen.getByLabelText('not updated in this many days')).toHaveValue(30);
  });

  it('works for the visit when the browser will not store anything', async () => {
    const original = Storage.prototype.setItem;
    const originalGet = Storage.prototype.getItem;
    Storage.prototype.setItem = () => {
      throw new Error('denied');
    };
    Storage.prototype.getItem = () => {
      throw new Error('denied');
    };
    try {
      await renderSeveral();
      await userEvent.selectOptions(screen.getByLabelText('Group by'), 'None');
      expect(screen.getAllByRole('table')).toHaveLength(1);
    } finally {
      Storage.prototype.setItem = original;
      Storage.prototype.getItem = originalGet;
    }
  });
});

describe('SlicesPage', () => {
  beforeEach(() => localStorage.clear());

  it('lists slices with stage label and progress', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { slices: [sliceSummary], problems: [] }));
    renderPage();

    expect(screen.getByText('Loading slices')).toBeVisible();
    expect(await screen.findByText('Claim for one item with a photo of the receipt')).toBeVisible();
    expect(screen.getByText('In build')).toBeVisible();
    expect(screen.getByText('1 of 4 tasks done')).toBeVisible();
    expect(screen.getByText('Make a claim (CLAIM) · 1 slice')).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByRole('heading', { name: 'Slices in flight' })).toBeVisible();
    for (const name of ['Slice', 'Title', 'Stage', 'Progress']) {
      expect(screen.getByRole('columnheader', { name })).toBeVisible();
    }
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices');
  });

  it('shows "No slices in flight" and no table when the list is empty', async () => {
    mockFetch(jsonResponse(200, { slices: [], problems: [] }));
    renderPage();

    expect(await screen.findByText('No slices in flight')).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    // With nothing to list there is nothing to group or filter.
    expect(screen.queryByLabelText('Group by')).not.toBeInTheDocument();
  });

  it('offers a retry when the tracker is unavailable, then shows the row', async () => {
    const fetchMock = mockFetch(
      jsonResponse(502, { error: 'tracker_unavailable' }),
      jsonResponse(200, { slices: [sliceSummary], problems: [] }),
    );
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('The tracker could not be reached');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('link', { name: 'CLAIM-1' })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows "Something went wrong" on a 500', async () => {
    mockFetch(jsonResponse(500, { error: 'internal' }));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  it('shows placeholders for a slice with no feature and no tasks', async () => {
    mockFetch(
      jsonResponse(200, {
        slices: [{ ...sliceSummary, featureKey: null, feature: null, progress: { total: 0, teamDone: 0 } }],
        problems: [],
      }),
    );
    renderPage();

    expect(await screen.findByText('No feature · 1 slice')).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Group by'), 'None');
    expect(within(screen.getByRole('table')).getByText('None')).toBeVisible();
    expect(screen.getByText('No tasks yet')).toBeVisible();
  });
});

describe('slices with no owning team', () => {
  it('are shown in a marked group, not hidden or mixed in', async () => {
    const owned = { ...slice('CLAIM-1', 'in-build', photo, null, 'Owned one'), owningTeam: 'claims' };
    const orphan = { ...slice('CLAIM-9', 'backlog', null, null, 'Nobody has this'), owningTeam: null };
    mockFetch(jsonResponse(200, { slices: [owned, orphan], problems: [] }));
    renderPage();
    const marked = await screen.findByRole('region', { name: 'Slices with no owning team' });
    expect(within(marked).getByText(/No owning team: set Owning team in Jira/)).toBeTruthy();
    expect(within(marked).getByRole('link', { name: 'CLAIM-9' })).toBeTruthy();
    expect(within(marked).queryByRole('link', { name: 'CLAIM-1' })).toBeNull();
  });
});
