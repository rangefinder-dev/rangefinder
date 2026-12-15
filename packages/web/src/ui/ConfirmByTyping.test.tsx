import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmByTyping } from './ConfirmByTyping';

afterEach(cleanup);

describe('ConfirmByTyping', () => {
  it('keeps the button disabled until the typed text equals what is expected exactly', () => {
    const onConfirm = vi.fn();
    render(<ConfirmByTyping expected="CLAIM-7" action="Delete slice" onConfirm={onConfirm} />);
    const button = screen.getByRole('button', { name: 'Delete slice' });
    const input = screen.getByLabelText(/type CLAIM-7/i);
    expect(button).toBeDisabled();
    for (const wrong of ['claim-7', 'CLAIM-', ' CLAIM-7', 'CLAIM-7 ', 'CLAIM-77']) {
      fireEvent.change(input, { target: { value: wrong } });
      expect(button).toBeDisabled();
    }
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'CLAIM-7' } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('stays disabled while told to, even when the text matches', () => {
    render(<ConfirmByTyping expected="A-1" action="Delete" onConfirm={() => {}} disabled />);
    fireEvent.change(screen.getByLabelText(/type A-1/i), { target: { value: 'A-1' } });
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});
