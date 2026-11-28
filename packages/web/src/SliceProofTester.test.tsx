import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ReleaseTesterLines, TesterQuestions } from './SliceProofTester';
import { jsonResponse, mockFetch } from './test/fixtures';

const NOT_SAID = { automatedBuild: null, leftByHand: null };
const answered = {
  automatedBuild: {
    answer: 'yes' as const,
    line: 'In the pipeline on every push.',
    by: 'Ana Lima',
    at: '2026-11-27T09:00:00.000Z',
  },
  leftByHand: null,
};

describe("the tester's two questions in the Proof section", () => {
  it('asks both, and says "not said" until somebody answers', () => {
    render(
      <TesterQuestions sliceKey="CLAIM-1" tester={NOT_SAID} canWrite={false} onDone={() => undefined} />,
    );
    const build = screen.getByRole('group', { name: 'Are the tests part of the automated build?' });
    const hand = screen.getByRole('group', { name: 'Is anything left to test by hand?' });
    expect(within(build).getByText('Not said.')).toBeVisible();
    expect(within(hand).getByText('Not said.')).toBeVisible();
    // Nothing can be recorded with writing off.
    expect(screen.queryByRole('button', { name: 'Record this answer' })).toBeNull();
    expect(
      screen.getByText(/They advise whoever decides on a release\. Nothing is held back by them\./),
    ).toBeVisible();
  });

  it('shows an answer with its line, who gave it and the day', () => {
    render(
      <TesterQuestions sliceKey="CLAIM-1" tester={answered} canWrite={false} onDone={() => undefined} />,
    );
    const build = screen.getByRole('group', { name: 'Are the tests part of the automated build?' });
    expect(within(build).getByText(/Yes: In the pipeline on every push\./)).toBeVisible();
    expect(within(build).getByText(/Ana Lima, 2026-11-27/)).toBeVisible();
  });

  it("records one answer at a time as the person's own act, and hands back what the server then says", async () => {
    const fetchMock = mockFetch();
    const next = {
      tester: {
        ...answered,
        leftByHand: { answer: 'no', line: 'Nothing.', by: 'Ana Lima', at: '2026-11-28T09:00:00.000Z' },
      },
    };
    fetchMock.mockImplementation(async () => jsonResponse(200, next));
    const onDone = vi.fn();
    render(<TesterQuestions sliceKey="CLAIM-1" tester={answered} canWrite onDone={onDone} />);
    const hand = screen.getByRole('group', { name: 'Is anything left to test by hand?' });
    await userEvent.click(within(hand).getByRole('radio', { name: 'No' }));
    await userEvent.type(within(hand).getByRole('textbox', { name: 'In a line' }), 'Nothing.');
    await userEvent.click(within(hand).getByRole('button', { name: 'Record this answer' }));
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/api/slices/CLAIM-1/proof/tester');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      question: 'left-by-hand',
      answer: 'no',
      line: 'Nothing.',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('says a refusal in its own words', async () => {
    mockFetch().mockImplementation(async () => jsonResponse(409, { error: 'writes_off' }));
    render(<TesterQuestions sliceKey="CLAIM-1" tester={NOT_SAID} canWrite onDone={() => undefined} />);
    const build = screen.getByRole('group', { name: 'Are the tests part of the automated build?' });
    await userEvent.click(within(build).getByRole('radio', { name: 'Yes' }));
    await userEvent.click(within(build).getByRole('button', { name: 'Record this answer' }));
    expect(await screen.findByRole('alert')).toBeVisible();
  });
});

describe("the tester's two questions beside a slice on a release's page", () => {
  it('says each as answered, or not said', () => {
    render(<ReleaseTesterLines tester={answered} />);
    expect(
      screen.getByText('Tests part of the automated build: yes. In the pipeline on every push.'),
    ).toBeVisible();
    expect(screen.getByText('Anything left to test by hand: not said.')).toBeVisible();
  });
});
