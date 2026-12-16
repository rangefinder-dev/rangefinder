import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

afterEach(() => {
  (globalThis as { keepGroupsFolded?: boolean }).keepGroupsFolded = false;
});

describe('the slice page, grouped by the work', () => {
  it('opens the group where the work is, folds the rest, and says what to do next', async () => {
    (globalThis as { keepGroupsFolded?: boolean }).keepGroupsFolded = true;
    mockFetch().mockImplementation(async () => jsonResponse(200, sliceDetail));
    render(
      <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
        <Routes>
          <Route path="/slices/:key" element={<SlicePage />} />
        </Routes>
      </MemoryRouter>,
    );
    const next = await screen.findByRole('complementary', { name: 'What to do next' });
    expect(next).toBeVisible();
    const groups = [...document.querySelectorAll('details.slice-group')];
    expect(groups.length).toBeGreaterThan(3);
    const open = groups.filter((group) => group.hasAttribute('open'));
    expect(open).toHaveLength(1);
    expect(groups.find((group) => group.id === 'group-history')?.hasAttribute('open')).toBe(false);
  });
});
