import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardPage } from './BoardPage';
import { forgetEverything } from './cache';
import { jsonResponse, mockFetch } from './test/fixtures';
import { upstream } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

const FORM = 'Feature, slice N: outcome';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  forgetEverything();
});

describe('the name form on the upstream board', () => {
  const board = () => {
    const base = upstream();
    return {
      ...base,
      cards: base.cards.map((card) =>
        ['QUOTE-2', 'CLAIM-5'].includes(card.key) ? { ...card, nameOff: true as const } : card,
      ),
      names: {
        form: FORM,
        count: 2,
        slices: [
          { key: 'QUOTE-2', title: 'Pay monthly' },
          { key: 'CLAIM-5', title: 'Save a claim for later' },
        ],
        more: 0,
      },
    };
  };
  const start = async (body: unknown) => {
    mockFetch(jsonResponse(200, body));
    render(
      <MemoryRouter>
        <UpstreamPage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
  };

  it('says how many slices are not named in the form in one line, with a filter beside it, and puts no line on any card', async () => {
    await start(board());
    expect(screen.getByText(`2 slices are not named in the form "${FORM}".`)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Show only these' })).not.toBeChecked();
    expect(screen.queryAllByText(/not named/)).toHaveLength(1);
  });

  it('the filter shows only those slices, says how many are showing, and is not remembered as a setting of the board', async () => {
    await start(board());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show only these' }));
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toContain('/slices/QUOTE-2');
    expect(links).toContain('/slices/CLAIM-5');
    expect(links).not.toContain('/slices/CLAIM-1');
    expect(document.querySelector('.board-shown')).toHaveTextContent(/^Showing 2 of \d+ slices$/);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show only these' }));
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toContain('/slices/CLAIM-1');
  });

  it('with every slice named in the form the board says nothing of names', async () => {
    await start(upstream());
    expect(screen.queryByText(/not named in the form/)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Show only these' })).not.toBeInTheDocument();
  });
});

describe('the name form in the walk of the board', () => {
  const walk = {
    summary: {
      asOf: '2026-11-23T00:00:00.000Z',
      countBy: 'task',
      staleAfterDays: 3,
      columns: [{ stage: 'ready', count: 2, limit: 6, state: 'under' }],
      stuck: [],
      nearlyDone: [],
      startNothingNew: false,
      startNothingNewReasons: [],
      headline: 'Nothing to report.',
    },
    problems: [],
  };

  it('has a part naming the first slices and counting the rest, and says it advises', async () => {
    mockFetch(
      jsonResponse(200, {
        ...walk,
        names: {
          form: FORM,
          count: 12,
          slices: [
            { key: 'QUOTE-2', title: 'Pay monthly' },
            { key: 'CLAIM-5', title: 'Save a claim for later' },
          ],
          more: 10,
        },
      }),
    );
    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>,
    );
    const heading = await screen.findByRole('heading', { name: 'Not named in the form' });
    const part = heading.closest('section') as HTMLElement;
    expect(within(part).getByText(`12 slices are not named in the form "${FORM}".`)).toBeVisible();
    expect(within(part).getByRole('link', { name: 'QUOTE-2' })).toHaveAttribute('href', '/slices/QUOTE-2');
    expect(within(part).getByText(/Save a claim for later/)).toBeVisible();
    expect(within(part).getByText(/and 10 more/)).toBeVisible();
    expect(
      within(part).getByText(/This advises: nothing is renamed, blocked or moved by it\./),
    ).toBeVisible();
  });

  it('says by default that slices are named by number, under a heading that says so, and what the book asks for instead', async () => {
    mockFetch(
      jsonResponse(200, {
        ...walk,
        names: {
          form: 'a name for what the user can do',
          by: 'number',
          count: 2,
          slices: [
            { key: 'QUOTE-2', title: 'Quote, slice 2: pay monthly' },
            { key: 'CLAIM-5', title: 'Claims, slice 5: save a claim' },
          ],
          more: 0,
        },
      }),
    );
    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>,
    );
    const heading = await screen.findByRole('heading', { name: 'Named by number' });
    const part = heading.closest('section') as HTMLElement;
    expect(
      within(part).getByText(
        '2 slices are may be named by number. The book names a slice for what the user can do, such as "Claim for one item".',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Not named in the form' })).not.toBeInTheDocument();
  });

  it('is not there when every slice is named in the form', async () => {
    mockFetch(jsonResponse(200, walk));
    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>,
    );
    await screen.findByText('Nothing to report.');
    expect(screen.queryByRole('heading', { name: 'Not named in the form' })).not.toBeInTheDocument();
  });
});
