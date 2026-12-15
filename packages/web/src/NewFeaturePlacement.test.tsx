import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthoringContext } from './authoring';
import { SlicesPage } from './SlicesPage';
import { jsonResponse, mockFetch } from './test/fixtures';
import { upstream } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

afterEach(cleanup);

describe('where New feature is', () => {
  it.each([
    ['Upstream', <UpstreamPage key="u" />, upstream()],
    ['the Slices list', <SlicesPage key="s" />, { slices: [], problems: [] }],
  ])('on %s when authoring is on, and not when it is off', async (_name, page, body) => {
    for (const on of [true, false]) {
      mockFetch(jsonResponse(200, body));
      render(
        <MemoryRouter>
          <AuthoringContext.Provider value={on}>{page}</AuthoringContext.Provider>
        </MemoryRouter>,
      );
      await screen.findByRole('heading', { level: 1 });
      const found = screen.queryByRole('button', { name: 'New feature' });
      if (on) expect(found).toBeVisible();
      else expect(found).not.toBeInTheDocument();
      cleanup();
    }
  });
});
