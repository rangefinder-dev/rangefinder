import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { api } from './api';
import { forgetAfterWrite } from './cache';
import { useLoad } from './load';
import { boardColumns } from './test/board-fixtures';
import { jsonResponse } from './test/fixtures';

/** Answers every request by its address, and counts how often each is asked. */
function server(routes: Record<string, () => unknown>) {
  const asked: string[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    asked.push(path);
    const route = routes[path];
    return route ? jsonResponse(200, route()) : jsonResponse(404, { error: 'not_found' });
  });
  globalThis.fetch = fetchMock;
  return { asked, times: (path: string) => asked.filter((p) => p === path).length };
}

function Columns() {
  const load = useCallback(() => api.getBoardColumns(''), []);
  const { state, retry } = useLoad(load);
  return (
    <div>
      {state.status === 'loading' && <p>Loading</p>}
      {state.status === 'failed' && <p>Failed</p>}
      {state.status === 'loaded' && <p>{state.data.cards.length} cards</p>}
      <button type="button" onClick={retry}>
        Again
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.useRealTimers();
});

describe('what was loaded is kept while moving around', () => {
  it('asks once, and shows a second visit at once with no loading state', async () => {
    const { times } = server({ '/api/board/columns': () => boardColumns() });
    const first = render(<Columns />);
    await screen.findByText(/cards$/);
    first.unmount();
    render(<Columns />);
    // Straight away: there is no frame in which it says Loading.
    expect(screen.getByText(/cards$/)).toBeVisible();
    expect(screen.queryByText('Loading')).not.toBeInTheDocument();
    expect(times('/api/board/columns')).toBe(1);
  });

  it('asks once when two parts of a page want the same thing at the same time', async () => {
    const { times } = server({ '/api/board/columns': () => boardColumns() });
    render(
      <>
        <Columns />
        <Columns />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText(/cards$/)).toHaveLength(2));
    expect(times('/api/board/columns')).toBe(1);
  });

  it('asks again when a person presses a retry', async () => {
    const { times } = server({ '/api/board/columns': () => boardColumns() });
    render(<Columns />);
    await screen.findByText(/cards$/);
    await userEvent.click(screen.getByRole('button', { name: 'Again' }));
    await waitFor(() => expect(times('/api/board/columns')).toBe(2));
  });

  it('does not keep a failure', async () => {
    let fail = true;
    const { times } = server({
      '/api/board/columns': () => {
        if (fail) throw new Error('down');
        return boardColumns();
      },
    });
    const first = render(<Columns />);
    await screen.findByText('Failed');
    first.unmount();
    fail = false;
    render(<Columns />);
    await screen.findByText(/cards$/);
    expect(times('/api/board/columns')).toBe(2);
  });

  it('asks again once what it holds is five minutes old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-23T06:00:00Z'));
    const { times } = server({ '/api/board/columns': () => boardColumns() });
    const first = render(<Columns />);
    await screen.findByText(/cards$/);
    first.unmount();
    vi.setSystemTime(new Date('2026-11-23T06:05:01Z'));
    render(<Columns />);
    await waitFor(() => expect(times('/api/board/columns')).toBe(2));
  });

  it('forgets everything after something is written, so nothing stale is shown', async () => {
    const { times } = server({ '/api/board/columns': () => boardColumns() });
    const first = render(<Columns />);
    await screen.findByText(/cards$/);
    first.unmount();
    act(() => forgetAfterWrite());
    render(<Columns />);
    await waitFor(() => expect(times('/api/board/columns')).toBe(2));
  });
});

describe('the Refresh button in the header', () => {
  const me = () => ({
    user: { id: 'u1', name: 'Demo User', email: 'demo@example.com' },
    modules: { plan: false, review: false, boardSummary: true },
  });
  const routes = () => ({
    '/api/me': me,
    '/api/teams': () => ({ teams: [] }),
    '/api/board/columns': () => boardColumns(),
    '/api/slices': () => ({ slices: [], problems: [] }),
  });
  const renderApp = (at: string) =>
    render(
      <MemoryRouter initialEntries={[at]}>
        <App />
      </MemoryRouter>,
    );

  it('moving to another page and back asks for nothing again', async () => {
    const { times } = server(routes());
    renderApp('/board');
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    await userEvent.click(screen.getByRole('link', { name: 'Slices' }));
    await screen.findByRole('heading', { level: 1, name: 'Slices in flight' });
    await userEvent.click(screen.getByRole('link', { name: 'Team board' }));
    expect(screen.getByRole('heading', { level: 2, name: 'In build' })).toBeVisible();
    expect(times('/api/board/columns')).toBe(1);
    expect(times('/api/slices')).toBe(1);
  });

  it('says when what is shown was loaded, and loads it again when pressed, keeping the page in view', async () => {
    const { times } = server(routes());
    renderApp('/board');
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(screen.getByText(/^As of \d{1,2}[:.]\d{2}/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    // The board stays where it is while the new answer is on its way.
    expect(screen.getByRole('heading', { level: 2, name: 'In build' })).toBeVisible();
    await waitFor(() => expect(times('/api/board/columns')).toBe(2));
    expect(screen.getByRole('heading', { level: 2, name: 'In build' })).toBeVisible();
  });
});
