import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { FeatureBoardPage } from './FeatureBoardPage';
import { boardColumns, card } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const renderPage = () =>
  render(
    <MemoryRouter>
      <FeatureBoardPage />
    </MemoryRouter>,
  );
async function renderFeatures(body = boardColumns()) {
  const fetchMock = mockFetch(jsonResponse(200, body));
  const view = renderPage();
  await screen.findByRole('heading', { level: 2, name: /Make a claim/ });
  return { ...view, fetchMock };
}
const row = (name: RegExp | string) => {
  const item = screen.getByRole('heading', { level: 2, name }).closest('li');
  if (!item) throw new Error(`no row ${name}`);
  return item;
};

describe('the feature board', () => {
  it('has one row per feature in key order, "No feature" last, from the one board request', async () => {
    const { fetchMock } = await renderFeatures();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/board/columns');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Make a claim',
      'Get a quote and buy',
      'No feature',
    ]);
    await waitFor(() => expect(document.title).toBe('Features - Rangefinder'));
  });

  it('links a feature out to the tracker when it has an address, and not otherwise', async () => {
    await renderFeatures();
    expect(
      screen.getByRole('link', { name: 'Make a claim in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM');
    expect(within(row('Get a quote and buy')).queryByRole('link', { name: /in the tracker/ })).toBeNull();
  });

  it('falls back to the key for a feature that could not be read', async () => {
    await renderFeatures({
      ...boardColumns(),
      cards: [...boardColumns().cards, card('RENEW-1', 'ready', { featureKey: 'RENEW', feature: null })],
    });
    expect(screen.getByRole('heading', { level: 2, name: 'RENEW' })).toBeVisible();
  });

  it('sums each feature up in words, nearest to done first', async () => {
    await renderFeatures();
    expect(
      within(row(/^Make a claim/)).getByText('4 slices: 1 ready for release, 1 in testing, 2 in build'),
    ).toBeVisible();
    expect(within(row('Get a quote and buy')).getByText('2 slices: 1 in build, 1 ready')).toBeVisible();
    expect(within(row('No feature')).getByText('1 slice: 1 in backlog')).toBeVisible();
  });

  it("lays a feature's slices out by stage, as chips linking to the slice", async () => {
    await renderFeatures();
    const claims = row(/^Make a claim/);
    const build = within(claims).getByRole('list', { name: 'In build' });
    expect(
      within(build)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/slices/CLAIM-1', '/slices/CLAIM-5']);
    expect(within(build).getByRole('link', { name: /CLAIM-1 Claim with a photo/ })).toBeVisible();
    expect(within(claims).getByRole('list', { name: 'Ready for release' })).toBeVisible();
    // A stage the feature has nothing in has no list to read through.
    expect(within(claims).queryByRole('list', { name: 'Handover' })).not.toBeInTheDocument();
  });

  it('heads the stage columns once, for every row, in workflow order', async () => {
    const { container } = await renderFeatures();
    const heads = [...container.querySelectorAll('.feature-stages > *')].map((el) => el.textContent);
    expect(heads).toEqual([
      'Feature',
      'Backlog',
      'Ready',
      'In build',
      'In review',
      'Handover',
      'In testing',
      'Ready for release',
      'In release testing',
    ]);
  });

  it('tells the grid how many stage columns there are, so a new stage never wraps under the name', async () => {
    const { container } = await renderFeatures();
    const stages = container.querySelectorAll('.feature-stages > *').length - 1;
    expect(stages).toBeGreaterThan(0);
    const board = container.querySelector<HTMLElement>('.feature-board');
    expect(board?.style.getPropertyValue('--feature-stages')).toBe(String(stages));
    // The stylesheet takes the count from there, for the columns and for the width they need.
    const boardsCss = readFileSync(join(import.meta.dirname, 'boards.css'), 'utf8');
    const rules = boardsCss.slice(
      boardsCss.indexOf('.feature-board {'),
      boardsCss.indexOf('.feature-rows {'),
    );
    expect(rules).toContain('repeat(var(--feature-stages');
    expect(rules).toMatch(/min-width: calc\([^;]*var\(--feature-stages/);
    expect(rules).not.toMatch(/repeat\(\d/);
  });

  it('says a blocked slice is blocked, in words', async () => {
    await renderFeatures();
    expect(screen.getByRole('link', { name: /CLAIM-1 Claim with a photo.*blocked/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /CLAIM-5/ })).not.toHaveTextContent(/blocked/);
  });

  it('says released slices are not shown, instead of implying nothing was released', async () => {
    await renderFeatures();
    expect(screen.getByText(/released slices are not shown/i)).toBeVisible();
  });

  it('reaches every chip from the keyboard', async () => {
    await renderFeatures();
    const wanted = screen.getByRole('link', { name: /QUOTE-4/ });
    for (let i = 0; i < 40 && document.activeElement !== wanted; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(wanted);
  });

  it('carries no pass or fail colouring', async () => {
    const { container } = await renderFeatures();
    const classes = [...container.querySelectorAll('[class]')].map((el) => el.getAttribute('class'));
    expect(classes.join(' ')).not.toMatch(/pass|fail|success|danger|error|green|red\b|good|bad/);
  });

  it('says so when no slice is in flight, and shows what the tracker hid', async () => {
    mockFetch(
      jsonResponse(200, {
        ...boardColumns(),
        cards: [],
        problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
      }),
    );
    renderPage();
    expect(await screen.findByText('No slices in flight')).toBeVisible();
    expect(screen.getByText('2 slices are hidden.')).toBeVisible();
  });

  it('fails on its own, with a Retry that asks again', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }), jsonResponse(200, boardColumns()));
    renderPage();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 2, name: /^Make a claim/ })).toBeVisible();
  });

  it('says the module is switched off, with no retry', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderPage();
    expect(await screen.findByText('The boards are not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});
