import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { type DataColumn, DataTable } from './DataTable';
import { FormField } from './FormField';
import { Menu } from './Menu';
import { PageHeader } from './PageHeader';
import { Panel } from './Panel';

afterEach(cleanup);

describe('the shared pieces', () => {
  it('PageHeader has the page heading and its actions', () => {
    render(<PageHeader title="Team board" actions={<button type="button">Refresh</button>} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeVisible();
  });

  it('Panel is a named region when it has a title', () => {
    render(
      <Panel title="Details">
        <p>inside</p>
      </Panel>,
    );
    expect(within(screen.getByRole('region', { name: 'Details' })).getByText('inside')).toBeVisible();
  });

  it('FormField names its control and says an error in words', () => {
    render(
      <FormField label="Title" error="A title is needed.">
        <input />
      </FormField>,
    );
    expect(screen.getByLabelText('Title')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('A title is needed.');
  });

  it('DataTable is a real table with a caption, headers and rows, and says when it is empty', () => {
    type Row = { key: string; n: number };
    const columns: DataColumn<Row>[] = [
      { key: 'key', header: 'Key', render: (row) => row.key },
      { key: 'n', header: 'Count', render: (row) => String(row.n) },
    ];
    const { rerender } = render(
      <DataTable
        caption="Slices"
        columns={columns}
        rows={[
          { key: 'A-1', n: 1 },
          { key: 'A-2', n: 2 },
        ]}
        rowKey={(row) => row.key}
      />,
    );
    const table = screen.getByRole('table', { name: 'Slices' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Key', 'Count']);
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    rerender(
      <DataTable caption="Slices" columns={columns} rows={[]} rowKey={(row) => row.key} empty="None" />,
    );
    expect(screen.getByText('None')).toBeVisible();
  });
});

describe('Menu', () => {
  it('opens on its button, and closes on Escape and on a click elsewhere', async () => {
    render(
      <div>
        <Menu label="View">
          <label>
            <input type="checkbox" /> Show a thing
          </label>
        </Menu>
        <button type="button">elsewhere</button>
      </div>,
    );
    const button = screen.getByRole('button', { name: 'View' });
    const panel = screen.getByRole('checkbox', { name: 'Show a thing' }).closest('.menu-panel');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveClass('menu-closed');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveClass('menu-closed');
    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});
