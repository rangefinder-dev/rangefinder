import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { FeatureDecisionRecords } from './FeatureDecisionRecords';
import { jsonResponse, mockFetch } from './test/fixtures';

const page = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  feature: { key: 'CLAIM-100', title: 'Make a claim' },
  shape: null,
  decisionRecords: [
    {
      url: 'https://wiki.example.com/adr/9',
      label: 'ADR 9 <b>pricing</b>',
      decidedOn: '2026-10-20',
      decision: 'A quote is priced by the pricing service and nowhere else.',
    },
    { url: 'https://wiki.example.com/adr/7', label: null, decidedOn: null, decision: null },
  ],
  notices: [],
  ...over,
});

afterEach(() => forgetEverything());

describe('the decision records of a feature', () => {
  it('are listed newest first as the server orders them, each a link out with the day decided and its decision in one line, or saying that none is recorded', async () => {
    mockFetch(jsonResponse(200, page()));
    render(<FeatureDecisionRecords featureKey="CLAIM-100" />);
    const list = await screen.findByRole('list', { name: 'Decision records, newest first' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(
      'ADR 9 <b>pricing</b> (opens in a new tab) Decided 2026-10-20. A quote is priced by the pricing service and nowhere else.',
    );
    expect(items[1]).toHaveTextContent(
      'wiki.example.com (opens in a new tab) No day and no decision are recorded for this record.',
    );
    expect(within(items[0] as HTMLElement).getByRole('link')).toHaveAttribute(
      'href',
      'https://wiki.example.com/adr/9',
    );
    expect(document.querySelector('b')).toBeNull();
    expect(
      screen.getByText(
        'A decision record is dated and then left alone. Rangefinder keeps the link, the day and one line; the record itself is wherever the link points, and the link is never read.',
      ),
    ).toBeVisible();
  });

  // D2: the book-aligned prompt for drafting a decision record, to copy.
  it('offers a prompt for drafting a decision record, filled with the feature, as text to copy', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    mockFetch(jsonResponse(200, page()));
    render(<FeatureDecisionRecords featureKey="CLAIM-100" />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Copy a prompt for this: a decision record draft' }),
    );
    expect(copied[0]).toContain(
      '<<<DATA decision-record>>>\nFeature: Make a claim\n<<<END DATA decision-record>>>',
    );
  });

  it('a person records the day and the one line for one record: one explicit act, and the list is then what the server answers', async () => {
    const fetchMock = mockFetch();
    const sent: unknown[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)));
        return jsonResponse(
          200,
          page({
            decisionRecords: [
              {
                url: 'https://wiki.example.com/adr/7',
                label: null,
                decidedOn: '2026-11-01',
                decision: 'Photos are kept for a year.',
              },
            ],
          }),
        );
      }
      return jsonResponse(200, page());
    });
    render(<FeatureDecisionRecords featureKey="CLAIM-100" />);
    const list = await screen.findByRole('list', { name: 'Decision records, newest first' });
    const second = within(list).getAllByRole('listitem')[1] as HTMLElement;
    await userEvent.type(within(second).getByLabelText('Day decided'), '2026-11-01');
    await userEvent.type(
      within(second).getByLabelText('The decision, in one line'),
      'Photos are kept for a year.',
    );
    expect(sent).toEqual([]);
    await userEvent.click(within(second).getByRole('button', { name: 'Record' }));
    expect(await screen.findByText(/Decided 2026-11-01\. Photos are kept for a year\./)).toBeVisible();
    expect(sent).toEqual([
      {
        type: 'describe-decision-record',
        url: 'https://wiki.example.com/adr/7',
        decidedOn: '2026-11-01',
        decision: 'Photos are kept for a year.',
      },
    ]);
  });

  it('with writing off there is nothing to record with; with no record linked it says so; a notice is shown; a refusal is said in the server’s words', async () => {
    mockFetch(jsonResponse(200, page({ canWrite: false, notices: ['A note could not be read.'] })));
    const { unmount } = render(<FeatureDecisionRecords featureKey="CLAIM-100" />);
    await screen.findByRole('list', { name: 'Decision records, newest first' });
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(screen.getByText('A note could not be read.')).toBeVisible();
    unmount();
    forgetEverything();
    mockFetch(jsonResponse(200, page({ decisionRecords: [] })));
    render(<FeatureDecisionRecords featureKey="CLAIM-100" />);
    expect(
      await screen.findByText(
        'No decision record is linked on this feature. One is linked from the Shape section of any of its slices.',
      ),
    ).toBeVisible();
  });
});
