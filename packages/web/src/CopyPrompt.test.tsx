import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CopyPrompt } from './CopyPrompt';
import { mockFetch } from './test/fixtures';

afterEach(() => vi.unstubAllGlobals());

describe('"Copy a prompt for this"', () => {
  it('copies the text when its button is pressed and says so; nothing is asked of the server, and no model is called', async () => {
    const fetchMock = mockFetch();
    const copied: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } });
    render(<CopyPrompt what="removing the flag" text={'Line one.\nLine two.'} />);
    expect(copied).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Copy a prompt for this: removing the flag' }));
    expect(copied).toEqual(['Line one.\nLine two.']);
    expect(
      await screen.findByText('Copied. Paste it into your own agent, and change it to fit.'),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    // The words say what it is: text to copy, for the person's own agent.
    expect(
      screen.getByText(
        'A prompt to copy into your own agent. Rangefinder calls no model for this, and whoever uses what comes back answers for it.',
      ),
    ).toBeVisible();
  });

  it('where it cannot be copied, the text is shown to select by hand', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async () => {
          throw new Error('no');
        },
      },
    });
    render(<CopyPrompt what="a decision record draft" text="The prompt." />);
    await userEvent.click(screen.getByRole('button', { name: /Copy a prompt for this/ }));
    expect(
      await screen.findByText('It could not be copied: select the text below and copy it by hand.'),
    ).toBeVisible();
    expect(screen.getByLabelText('The prompt for a decision record draft')).toHaveValue('The prompt.');
  });
});
