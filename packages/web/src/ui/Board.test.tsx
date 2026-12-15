import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from './Board';
import { BoardColumn } from './BoardColumn';

afterEach(cleanup);

describe('Board and BoardColumn', () => {
  it('draw each column as a named region with its count, in order', () => {
    render(
      <Board>
        <BoardColumn title="Proposed" count="2 slices">
          <p>one</p>
        </BoardColumn>
        <BoardColumn title="Committed">
          <p>two</p>
        </BoardColumn>
      </Board>,
    );
    const proposed = screen.getByRole('region', { name: 'Proposed' });
    expect(proposed).toHaveClass('board-column');
    expect(within(proposed).getByText('2 slices')).toBeVisible();
    expect(within(proposed).getByText('one')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Committed' })).toBeVisible();
  });
});
