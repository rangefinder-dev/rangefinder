import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { CapitalisationSection } from './ReportingCapitalisation';
import { jsonResponse, mockFetch } from './test/fixtures';

const data = (over: Record<string, unknown> = {}) => ({
  team: null,
  generatedAt: '2026-11-16T09:00:00.000Z',
  missing: [],
  capitalisation: {
    from: '2026-11-02',
    to: '2026-11-16',
    totalDays: 20,
    kinds: [{ kind: 'slice', items: 2, days: 18, share: 90 }],
    features: [
      { featureKey: 'A', items: 1, days: 4, share: 20 },
      { featureKey: null, items: 1, days: 14, share: 70 },
    ],
    featuresMore: 0,
    items: [{ key: 'A-1', kind: 'slice', featureKey: 'A', days: 4, share: 20 }],
    itemsMore: 3,
    notes: ['Defects are not split by type.'],
    advice: ['It does not say what may be capitalised.'],
    ...over,
  },
});
const show = (status: number, body: unknown) => {
  mockFetch().mockImplementation(async () => jsonResponse(status, body));
  render(
    <MemoryRouter>
      <CapitalisationSection />
    </MemoryRouter>,
  );
};

describe('where the days in progress went', () => {
  it('shows kind, feature and slice with shares, the advice, and downloads', async () => {
    show(200, data());
    expect(await screen.findByRole('heading', { name: 'Where the days in progress went' })).toBeVisible();
    const slices = screen.getByLabelText('Days in progress by slice');
    expect(within(slices).getByRole('row', { name: /A-1 slice A 4 20%/ })).toBeVisible();
    expect(screen.getByText('no feature known')).toBeVisible();
    expect(screen.getByText(/And 3 more, each with fewer days/)).toBeVisible();
    expect(screen.getByText(/does not say what may be capitalised/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download the days in progress as text' })).toBeVisible();
    expect(screen.getByText('Defects are not split by type.')).toBeVisible();
  });

  it('says n/a and not nought when nothing was in progress', async () => {
    show(
      200,
      data({
        totalDays: null,
        kinds: [],
        features: [],
        items: [],
        itemsMore: 0,
        notes: ['n/a: nothing was in progress in this window, so there is nothing to share out.'],
      }),
    );
    expect(await screen.findByText(/^n\/a: nothing was in progress/)).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows nothing on a server that has no such report', async () => {
    show(404, { error: 'not_found' });
    await screen.findByText(/Reading where the days went|./).catch(() => undefined);
    expect(screen.queryByRole('heading', { name: 'Where the days in progress went' })).toBeNull();
  });
});
