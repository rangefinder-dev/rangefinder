import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ExploratoryTime } from './SliceProofExploratory';
import { jsonResponse, mockFetch } from './test/fixtures';

const record = {
  minutes: 90,
  line: 'The late claim, on a phone.',
  by: 'Ana Lima',
  at: '2026-11-27T09:00:00.000Z',
};
const show = (over: Partial<Parameters<typeof ExploratoryTime>[0]> = {}) => {
  const onDone = vi.fn();
  render(
    <ExploratoryTime sliceKey="CLAIM-1" exploratory={undefined} canWrite={false} onDone={onDone} {...over} />,
  );
  return onDone;
};

describe('exploratory time in the Proof section', () => {
  it('says "not said" until somebody records it, that it advises, and offers nothing with writing off', () => {
    show();
    expect(screen.getByText('Exploratory time: not said.')).toBeVisible();
    expect(
      screen.getByText(/It advises whoever decides on a release\. Nothing is held back by it\./),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record exploratory time' })).toBeNull();
  });

  it('shows the time with its line, who recorded it and the day', () => {
    show({ exploratory: record });
    expect(
      screen.getByText(/Exploratory time: 1 hour 30 minutes\. The late claim, on a phone\./),
    ).toBeVisible();
    expect(screen.getByText(/Ana Lima, 2026-11-27/)).toBeVisible();
  });

  it('records the minutes and the line as the person’s own act, only when the button is pressed, and hands back what the server then says', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async () => jsonResponse(200, { exploratory: record }));
    const onDone = show({ canWrite: true });
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Minutes spent exploring' }), '90');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'What was looked at, in a line' }),
      'The late claim, on a phone.',
    );
    // Nothing is sent until the button is pressed.
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Record exploratory time' }));
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/api/slices/CLAIM-1/proof/exploratory');
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      minutes: 90,
      line: 'The late claim, on a phone.',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]).toMatchObject({ exploratory: record });
  });

  it('will not send minutes that are not a whole number of minutes from nought up', async () => {
    mockFetch();
    show({ canWrite: true });
    const minutes = screen.getByRole('spinbutton', { name: 'Minutes spent exploring' });
    const button = screen.getByRole('button', { name: 'Record exploratory time' });
    expect(button).toBeDisabled();
    await userEvent.type(minutes, '-5');
    expect(button).toBeDisabled();
    await userEvent.clear(minutes);
    await userEvent.type(minutes, '2.5');
    expect(button).toBeDisabled();
    await userEvent.clear(minutes);
    await userEvent.type(minutes, '7000');
    expect(button).toBeDisabled();
    await userEvent.clear(minutes);
    await userEvent.type(minutes, '0');
    expect(button).toBeEnabled();
  });

  it('says a refusal in its own words, and keeps what was typed', async () => {
    mockFetch().mockImplementation(async () => jsonResponse(409, { error: 'writes_off' }));
    show({ canWrite: true });
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Minutes spent exploring' }), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Record exploratory time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Writing to the tracker is switched off for this deployment, so nothing was recorded.',
    );
    expect(screen.getByRole('spinbutton', { name: 'Minutes spent exploring' })).toHaveValue(5);
  });
});
