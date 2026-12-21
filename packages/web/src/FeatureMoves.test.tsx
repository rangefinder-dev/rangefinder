import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from './test/fixtures';
import { chooseMove, connected, moveTargetsOf, renderWithMoves, routedFetch } from './test/moves-fixtures';
import { card, featureCard, wholeBoard } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

const now = (key: string, stage: string) =>
  jsonResponse(200, { now: { key, stage, status: 'x', priority: null, rank: null } });

/** The board of the whole upstream flow, with Proposed and Selected shown, and moves on. */
async function board(over: Partial<ReturnType<typeof wholeBoard>> = {}) {
  localStorage.setItem('rangefinder.upstream-view', JSON.stringify({ showProposed: true }));
  const routes = routedFetch({
    '/api/upstream': () => ({ ...wholeBoard(), ...over }),
    '/api/connection': connected(),
  });
  renderWithMoves(<UpstreamPage />);
  await screen.findByRole('heading', { level: 2, name: 'Delivery' });
  return routes;
}

const cellOf = (listName: string) =>
  screen.getByRole('list', { name: listName }).closest('.upstream-cell') as HTMLElement;
const featureItem = (name: string) => screen.getByRole('listitem', { name: `Feature: ${name}` });

describe('moving a feature on the Upstream board', () => {
  it('a feature in Proposed can go to Selected and nowhere else, from its Move button', async () => {
    const routes = await board();
    expect(await moveTargetsOf('RENEW')).toEqual(['Selected']);
    routes.on('POST', '/api/issues/RENEW/move', now('RENEW', 'being-sliced'));
    await chooseMove('RENEW', 'Selected');
    expect(routes.sent[0]).toMatchObject({
      path: '/api/issues/RENEW/move',
      body: { toStage: 'being-sliced' },
    });
  });

  it('a feature in Selected can go back to Proposed', async () => {
    await board();
    expect(await moveTargetsOf('MONTHLY')).toEqual(['Proposed']);
  });

  it('a feature dropped anywhere on a column, not on a card of it, is moved there', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/MONTHLY/move', now('MONTHLY', 'proposed'));
    fireEvent.dragStart(featureItem('Pay monthly'));
    // The cell itself: the heading of it, the space beside its cards, not another feature.
    const cell = cellOf('Proposed: features');
    fireEvent.dragOver(cell);
    fireEvent.drop(cell);
    await waitFor(() =>
      expect(routes.sent[0]).toMatchObject({
        path: '/api/issues/MONTHLY/move',
        body: { toStage: 'proposed' },
      }),
    );
  });

  it('a feature can be dropped on an empty column', async () => {
    // Nothing in Proposed at all: no feature, no slice.
    const routes = await board({
      features: [featureCard('MONTHLY', 'Pay monthly', 'being-sliced')],
      cards: wholeBoard().cards.filter((one) => one.stage !== 'proposed' && one.stage !== 'backlog'),
    });
    routes.on('POST', '/api/issues/MONTHLY/move', now('MONTHLY', 'proposed'));
    fireEvent.dragStart(featureItem('Pay monthly'));
    const empty = document.querySelectorAll('.upstream-cell-empty')[0] as HTMLElement;
    expect(empty).toBeTruthy();
    fireEvent.dragOver(empty);
    fireEvent.drop(empty);
    await waitFor(() =>
      expect(routes.sent[0]).toMatchObject({
        path: '/api/issues/MONTHLY/move',
        body: { toStage: 'proposed' },
      }),
    );
  });

  it('a feature is not dropped on Sliced or on Committed', async () => {
    const routes = await board();
    fireEvent.dragStart(featureItem('Pay monthly'));
    const committed = screen
      .getByRole('list', { name: 'Committed' })
      .closest('.upstream-cell') as HTMLElement;
    fireEvent.dragOver(committed);
    fireEvent.drop(committed);
    expect(routes.sent).toEqual([]);
  });

  it('the slice listed on a feature card is moved on its own, and the feature stays', async () => {
    const slice = card('RENEW-1', 'proposed', { title: 'Renew by phone', rank: '0|z:' });
    const routes = await board({
      features: [
        featureCard('RENEW', 'Renew a policy', 'proposed', [slice]),
        featureCard('MONTHLY', 'Pay monthly', 'being-sliced'),
      ],
    });
    routes.on('POST', '/api/issues/RENEW-1/move', now('RENEW-1', 'being-sliced'));
    const item = screen.getByRole('link', { name: /^RENEW-1 / }).closest('li') as HTMLElement;
    // The drag begins on the slice and rises through the feature's card: only the slice is carried.
    fireEvent.dragStart(item);
    const cell = cellOf('Selected: features');
    fireEvent.dragOver(cell);
    fireEvent.drop(cell);
    await waitFor(() => expect(routes.sent[0]).toMatchObject({ path: '/api/issues/RENEW-1/move' }));
    expect(routes.sent.some((one) => one.path === '/api/issues/RENEW/move')).toBe(false);
  });

  it('past the limit on Selected it says so first, and moves only when asked to go ahead', async () => {
    const routes = await board({ selected: { count: 2, limit: 2, suggested: false, state: 'at' } });
    routes.on('POST', '/api/issues/RENEW/move', now('RENEW', 'being-sliced'));
    await chooseMove('RENEW', 'Selected');
    expect(await screen.findByText(/This takes Selected to 3 of 2 features/)).toBeInTheDocument();
    expect(routes.sent).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }));
    await waitFor(() =>
      expect(routes.sent[0]).toMatchObject({
        path: '/api/issues/RENEW/move',
        body: { toStage: 'being-sliced' },
      }),
    );
  });

  it('a feature the server would not move has no Move button and is not dragged', async () => {
    await board({
      features: [
        featureCard('RENEW', 'Renew a policy', 'proposed', [], {
          movable: false,
          movableWhy: 'The tracker does not say where this feature stands.',
        }),
      ],
    });
    expect(screen.queryByRole('button', { name: 'Move RENEW' })).not.toBeInTheDocument();
    expect(featureItem('Renew a policy')).not.toHaveAttribute('draggable');
  });
});

describe('a move is drawn at once', () => {
  const inSelected = () =>
    screen
      .queryByRole('list', { name: 'Selected: features' })
      ?.querySelector('[aria-label="Feature: Renew a policy"]') ?? null;

  it('a feature is in its new column while the request is still on its way, and back if it is refused', async () => {
    const routes = await board();
    let answer: (response: Response) => void = () => {};
    routes.on(
      'POST',
      '/api/issues/RENEW/move',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    expect(inSelected()).toBeNull();
    await chooseMove('RENEW', 'Selected');
    await waitFor(() => expect(inSelected()).not.toBeNull());
    answer(jsonResponse(409, { error: 'refused', code: 'not_movable', message: 'No.' }));
    await waitFor(() => expect(inSelected()).toBeNull());
  });
});
