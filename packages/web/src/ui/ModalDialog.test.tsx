import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModalDialog } from './ModalDialog';

afterEach(cleanup);

function Harness({ busy = false, onClosed = () => {} }: { busy?: boolean; onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open it
      </button>
      <a href="/elsewhere">Elsewhere</a>
      {open && (
        <ModalDialog
          title="Sure?"
          describedBy="why"
          busy={busy}
          onClose={() => {
            onClosed();
            setOpen(false);
          }}
        >
          <p id="why">This cannot be undone.</p>
          <input aria-label="Name" />
          <button type="button">Yes</button>
          <button type="button">No</button>
        </ModalDialog>
      )}
    </>
  );
}

describe('ModalDialog', () => {
  it('is a labelled, described modal dialog and takes focus to its first field', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open it' }));
    const dialog = screen.getByRole('dialog', { name: 'Sure?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('This cannot be undone.');
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('keeps Tab and Shift+Tab inside, round and round', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open it' }));
    const name = screen.getByLabelText('Name');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Yes' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'No' })).toHaveFocus();
    await userEvent.tab();
    expect(name).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'No' })).toHaveFocus();
  });

  it('makes the rest of the page inert while open and gives it back after', async () => {
    const { container } = render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(container).toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('hidden');
    await userEvent.keyboard('{Escape}');
    expect(container).not.toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on Escape and puts focus back on the button that opened it', async () => {
    const closed = vi.fn();
    render(<Harness onClosed={closed} />);
    const opener = screen.getByRole('button', { name: 'Open it' });
    await userEvent.click(opener);
    await userEvent.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('closes on a press outside it, but not on a press inside', async () => {
    const closed = vi.fn();
    render(<Harness onClosed={closed} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open it' }));
    await userEvent.click(screen.getByRole('dialog'));
    await userEvent.click(screen.getByText('This cannot be undone.'));
    expect(closed).not.toHaveBeenCalled();
    const backdrop = screen.getByRole('dialog').parentElement;
    if (!backdrop) throw new Error('no backdrop');
    await userEvent.click(backdrop);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('does not close while an act is under way', async () => {
    const closed = vi.fn();
    render(<Harness busy onClosed={closed} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open it' }));
    await userEvent.keyboard('{Escape}');
    const backdrop = screen.getByRole('dialog').parentElement;
    if (backdrop) await userEvent.click(backdrop);
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('with nothing to focus, focuses the dialog itself and keeps Tab there', async () => {
    render(
      <ModalDialog title="Only words" onClose={() => {}}>
        <p>Nothing to press.</p>
      </ModalDialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Only words' });
    expect(dialog).toHaveFocus();
    await userEvent.tab();
    expect(dialog).toHaveFocus();
  });
});
