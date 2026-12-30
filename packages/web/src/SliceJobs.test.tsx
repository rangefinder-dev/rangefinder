import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { JobsPage } from './JobsPage';
import { SliceJobs } from './SliceJobs';
import { jsonResponse, mockFetch } from './test/fixtures';

const job = (over: Record<string, unknown> = {}) => ({
  id: 'j1',
  kind: 'plan-model-pass',
  subject: 'CLAIM-1',
  state: 'queued',
  requestedBy: 'Ana Lima',
  createdAt: '2026-06-01T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  cancelRequested: false,
  reason: null,
  hasResult: false,
  ...over,
});
const list = (jobs: unknown[], over: Record<string, unknown> = {}) => ({
  available: true,
  leftToday: 5,
  jobs,
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, hasPlan = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(<SliceJobs sliceKey="CLAIM-1" hasPlan={hasPlan} planHash="h" />);
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts };
}

describe('runs in the background on a slice', () => {
  it('starts the model pass from the page and lists it', async () => {
    let jobs: unknown[] = [];
    const { posts } = start((_url, init) => {
      if (init?.method === 'POST') {
        jobs = [job()];
        return jsonResponse(202, job());
      }
      return jsonResponse(200, list(jobs));
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Run the model pass' }));
    expect(await screen.findByText(/Waiting to start/)).toBeTruthy();
    expect(posts()).toEqual([{ url: '/api/jobs', body: { kind: 'plan-model-pass', slice: 'CLAIM-1' } }]);
    expect(screen.getByText(/You may start 5 more runs today/)).toBeTruthy();
  });

  it('offers a draft to see later, and no model pass where there is no plan', async () => {
    const { posts } = start(() => jsonResponse(200, list([])), false);
    expect(screen.queryByRole('button', { name: 'Run the model pass' })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Start a draft and see it later' }));
    expect(posts()[0]?.body).toEqual({ kind: 'plan-draft', slice: 'CLAIM-1' });
  });

  it('says why a run cannot start, in the words the server gave', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(409, { error: 'job_limit', reason: 'You have started as many as you may today.' })
        : jsonResponse(200, list([])),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Run the model pass' }));
    expect((await screen.findByRole('alert')).textContent).toBe('You have started as many as you may today.');
  });

  it('cancels a run that is waiting', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, job({ state: 'cancelled' }))
        : jsonResponse(200, list([job()])),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(posts()[0]).toEqual({ url: '/api/jobs/j1/cancel', body: {} });
  });

  it('shows what a finished model pass found, marked as the model, as advice', async () => {
    start((url) =>
      url === '/api/jobs/j1'
        ? jsonResponse(200, {
            ...job({ state: 'done', hasResult: true }),
            result: {
              kind: 'plan-model-pass',
              planHash: 'h',
              rulesFound: 0,
              findings: [{ code: 'not_simplest', message: 'A simpler way exists.', taskId: 'T1' }],
              notices: [],
            },
          })
        : jsonResponse(200, list([job({ state: 'done', hasResult: true })])),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Show what it found' }));
    expect(await screen.findByText(/\[model\] not_simplest \(T1\)/)).toBeTruthy();
    expect(screen.getByText(/It changes nothing/)).toBeTruthy();
  });

  it('shows a finished draft in a read-only box and does not put it in the plan', async () => {
    start((url) =>
      url === '/api/jobs/j1'
        ? jsonResponse(200, {
            ...job({ kind: 'plan-draft', state: 'done', hasResult: true }),
            result: {
              kind: 'plan-draft',
              plan: '# The plan',
              draftedBy: 'an agent',
              repos: [],
              tookMs: 5,
              notices: [],
            },
          })
        : jsonResponse(200, list([job({ kind: 'plan-draft', state: 'done', hasResult: true })])),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Show what it found' }));
    const box = (await screen.findByLabelText('The draft')) as HTMLTextAreaElement;
    expect(box.readOnly).toBe(true);
    expect(box.value).toBe('# The plan');
    expect(screen.getByText(/It was not put there for you/)).toBeTruthy();
  });

  it('shows a failed run with its reason, and says when there is no store', async () => {
    start(() => jsonResponse(200, list([job({ state: 'failed', reason: 'It took too long.' })])));
    expect(await screen.findByText('It took too long.')).toBeTruthy();
    expect(screen.getByText(/Failed/)).toBeTruthy();
  });

  it('says plainly where there is no store', async () => {
    start(() => jsonResponse(200, list([], { available: false })));
    expect(await screen.findByText(/need a store/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run the model pass' })).toBeNull();
  });
});

describe('the jobs page', () => {
  it('lists every job, starts a document check, and cancels', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (_input, init) =>
      init?.method === 'POST'
        ? jsonResponse(202, job({ kind: 'document-check', subject: 'Upload design' }))
        : jsonResponse(
            200,
            list([job({ state: 'running' }), job({ id: 'j2', requestedBy: null, state: 'done' })]),
          ),
    );
    render(
      <MemoryRouter>
        <JobsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Started by the schedule/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Check a document now/), 'Upload design');
    await userEvent.click(screen.getByRole('button', { name: 'Check document' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (c) =>
            (c[1] as RequestInit | undefined)?.method === 'POST' &&
            String((c[1] as RequestInit).body) === '{"kind":"document-check","document":"Upload design"}',
        ),
      ).toBe(true),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]) === '/api/jobs/j1/cancel')).toBe(true),
    );
  });
});

describe('a draft solution design', () => {
  it('starts from the page, and its result is shown as text with what the model was given', async () => {
    let jobs: unknown[] = [];
    const finished = job({ kind: 'solution-design-draft', state: 'done', hasResult: true });
    const { posts } = start((url, init) => {
      if (init?.method === 'POST') {
        jobs = [finished];
        return jsonResponse(202, job({ kind: 'solution-design-draft' }));
      }
      if (url === '/api/jobs/j1') {
        return jsonResponse(200, {
          ...finished,
          result: {
            kind: 'solution-design-draft',
            design: '# Design <b>not markup</b>',
            basis: ['No code and no other document was read.'],
            notices: [],
          },
        });
      }
      return jsonResponse(200, list(jobs));
    }, false);
    await userEvent.click(await screen.findByRole('button', { name: 'Draft a solution design' }));
    expect(posts()).toEqual([
      { url: '/api/jobs', body: { kind: 'solution-design-draft', slice: 'CLAIM-1' } },
    ]);
    await userEvent.click(await screen.findByRole('button', { name: 'Show what it found' }));
    const box = (await screen.findByLabelText('The draft design')) as HTMLTextAreaElement;
    expect(box.value).toBe('# Design <b>not markup</b>');
    expect(box.readOnly).toBe(true);
    expect(screen.getByText(/was not put on the\s+ticket or in any document/)).toBeTruthy();
    expect(screen.getByText('No code and no other document was read.')).toBeTruthy();
  });
});
