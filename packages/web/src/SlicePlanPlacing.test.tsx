import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SlicePlan } from './SlicePlan';
import { jsonResponse, mockFetch } from './test/fixtures';

/*
 * Approving the plan of a slice shown from several stories: the page says where each task will be
 * created before anything is, and the person picks a story for each task that has none, or leaves it.
 */

const HASH = 'b'.repeat(64);
const task = (id: string, title: string, repo: string) => ({
  id,
  title,
  repo,
  changes: 'Listens for the change.',
  examples: ['CLAIM-30-E1'],
  mergesDark: true,
  touches: ['ui'],
});
const plan = {
  version: 1,
  sliceKey: 'CLAIM-30',
  approach: 'One subscription on each platform.',
  examples: [{ id: 'CLAIM-30-E1', hash: 'abcdefabcdef' }],
  tasks: [
    task('T1', 'Subscribe on iOS', 'insurer/ios-app'),
    task('T2', 'Subscribe on Android', 'insurer/android-app'),
    task('T3', 'Publish status changes', 'insurer/claims-service'),
  ],
  interfaces: [],
  reuses: [],
  introduces: [],
  flag: { name: 'claims.live-status', description: 'Hides live status' },
  openQuestions: [],
};
const placement = {
  stories: [
    { key: 'CLAIM-30', platform: 'ios' },
    { key: 'CLAIM-31', platform: 'android' },
    { key: 'CLAIM-32', platform: 'web' },
  ],
  tasks: [
    { ref: 'T1', under: 'CLAIM-30', platform: 'ios', why: null },
    { ref: 'T2', under: 'CLAIM-31', platform: 'android', why: null },
    { ref: 'T3', under: null, platform: null, why: 'no platform has the repo insurer/claims-service' },
  ],
};
const stored = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  plan: {
    plan,
    hash: HASH,
    on: 'CLAIM-30',
    submittedBy: 'Demo User',
    findings: [],
    routes: [],
    approval: null,
    placement,
    ...over,
  },
});
const approved = {
  ...stored({ approval: { hash: HASH, by: 'Demo User', current: true }, placement: undefined }),
};

function start(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <ModulesContext.Provider value={{ plan: true, review: false, boardSummary: false }}>
      <SlicePlan sliceKey="CLAIM-30" />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts };
}
const respond = (_url: string, init?: RequestInit) =>
  init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, stored());

it('says where each task will be created, and which have no story and why, before anything is sent', async () => {
  const { posts } = start(respond);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  const list = screen.getByRole('list', { name: 'Where each task will be created' });
  const items = within(list).getAllByRole('listitem');
  expect(items[0]).toHaveTextContent('T1 Subscribe on iOS: under CLAIM-30 (ios)');
  expect(items[1]).toHaveTextContent('T2 Subscribe on Android: under CLAIM-31 (android)');
  expect(items[2]).toHaveTextContent(
    'T3 Publish status changes: not placed, because no platform has the repo insurer/claims-service.',
  );
  // The choice for the unplaced task starts at leaving it: nothing is created by default.
  expect(screen.getByRole('combobox', { name: 'Where to create T3' })).toHaveValue('');
  expect(within(list).getAllByRole('combobox')).toHaveLength(1);
  expect(screen.getByText(/A task with no story is created only if you pick a story for it/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Yes, approve and create 2 tasks' })).toBeVisible();
  expect(posts()).toEqual([]);
});

it('confirming once sends what was shown: each placed task with its story, and the unplaced one left', async () => {
  const { posts } = start(respond);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 2 tasks' }));
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(posts()).toEqual([
    {
      url: '/api/slices/CLAIM-30/plan/approve',
      body: { hash: HASH, story: 'CLAIM-30', placing: { T1: 'CLAIM-30', T2: 'CLAIM-31', T3: null } },
    },
  ]);
});

it('a story picked by hand for an unplaced task is sent for that task, and the button counts it', async () => {
  const { posts } = start(respond);
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  const choice = screen.getByRole('combobox', { name: 'Where to create T3' });
  expect(
    within(choice)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Leave it uncreated',
    'Under CLAIM-30 (ios)',
    'Under CLAIM-31 (android)',
    'Under CLAIM-32 (web)',
  ]);
  await userEvent.selectOptions(choice, 'CLAIM-32');
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 3 tasks' }));
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(posts()[0]?.body.placing).toEqual({ T1: 'CLAIM-30', T2: 'CLAIM-31', T3: 'CLAIM-32' });
});

it('with no task placed the plan can still be approved, and the button says no task is created', async () => {
  const none = stored({
    placement: {
      ...placement,
      tasks: placement.tasks.map((one) => ({ ...one, under: null, platform: null, why: 'it has no story' })),
    },
  });
  const { posts } = start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, none),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create no task' }));
  expect(posts()[0]?.body.placing).toEqual({ T1: null, T2: null, T3: null });
});

it.each([
  [
    'placement_changed',
    409,
    'Where the tasks of this plan would go is not what this approval says. Nothing was created.',
  ],
  [
    'tasks_not_all_created',
    502,
    'Created: CLAIM-73 (T1) under CLAIM-30. Not created, because the tracker failed part of the way: T2. The approval was not recorded. Approve again: a task already created is never created twice.',
  ],
])('a refusal of %s is shown in the server’s own words', async (error, status, reason) => {
  start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(status, { error, reason }) : jsonResponse(200, stored()),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 2 tasks' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(reason);
});

const withT1 = (already: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  stored({
    placement: {
      ...placement,
      tasks: placement.tasks.map((one) => (one.ref === 'T1' ? { ...one, ...already } : one)),
      ...over,
    },
  });

it('a task already created under a story that has left is said so, is not created again by default, and a second copy is asked for by name', async () => {
  const gone = withT1({
    under: null,
    platform: null,
    why: 'this slice has no ios story for the repo insurer/ios-app',
    already: { key: 'CLAIM-73', under: 'CLAIM-29', gone: true },
  });
  const { posts } = start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, gone),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  const [first] = within(screen.getByRole('list', { name: 'Where each task will be created' })).getAllByRole(
    'listitem',
  );
  expect(first).toHaveTextContent(
    'T1 Subscribe on iOS: already created as CLAIM-73 under CLAIM-29, which is no longer part of this slice. It is not created again.',
  );
  const copy = screen.getByRole('checkbox', { name: 'Create a second copy of T1' });
  expect(copy).not.toBeChecked();
  // Until a second copy is asked for there is nowhere to pick for it.
  expect(screen.queryByRole('combobox', { name: 'Where to create T1' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Yes, approve and create 1 task' })).toBeVisible();
  await userEvent.click(copy);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Where to create T1' }), 'CLAIM-32');
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 2 tasks' }));
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(posts()[0]?.body).toEqual({
    hash: HASH,
    story: 'CLAIM-30',
    placing: { T1: 'CLAIM-32', T2: 'CLAIM-31', T3: null },
    byHand: ['T1'],
    again: ['T1'],
  });
});

it('left alone, a task already created elsewhere is sent as not to be created', async () => {
  const gone = withT1({ already: { key: 'CLAIM-73', under: 'CLAIM-29', gone: true } });
  const { posts } = start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, gone),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 1 task' }));
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(posts()[0]?.body).toEqual({
    hash: HASH,
    story: 'CLAIM-30',
    placing: { T1: null, T2: 'CLAIM-31', T3: null },
  });
});

it('when earlier tasks could not be checked, it says so and each task is created only when ticked', async () => {
  const unchecked = withT1({}, { unchecked: true });
  const { posts } = start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, unchecked),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
  expect(screen.getByText(/Earlier tasks could not be checked/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Yes, approve and create no task' })).toBeVisible();
  await userEvent.click(
    screen.getByRole('checkbox', { name: 'Create T2 although earlier tasks could not be checked' }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create 1 task' }));
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(posts()[0]?.body).toEqual({
    hash: HASH,
    story: 'CLAIM-30',
    placing: { T1: null, T2: 'CLAIM-31', T3: null },
    again: ['T2'],
  });
});

it('an approved plan whose tasks were not all created offers to create them, with the same confirmation and without approving again', async () => {
  const pending = stored({
    approval: { hash: HASH, by: 'Demo User', current: true },
    placement: {
      ...placement,
      approved: true,
      tasks: placement.tasks.map((one) =>
        one.ref === 'T1' ? { ...one, already: { key: 'CLAIM-73', under: 'CLAIM-30', gone: false } } : one,
      ),
    },
  });
  const { posts } = start((_url, init) =>
    init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, pending),
  );
  expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Approve this plan' })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Create tasks' }));
  const items = within(screen.getByRole('list', { name: 'Where each task will be created' })).getAllByRole(
    'listitem',
  );
  expect(items[0]).toHaveTextContent(
    'T1 Subscribe on iOS: already created as CLAIM-73 under CLAIM-30. It is left as it is.',
  );
  expect(screen.getByText(/This plan is already approved: nothing is approved again/)).toBeVisible();
  expect(posts()).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Yes, create 1 task' }));
  expect(posts()).toEqual([
    {
      url: '/api/slices/CLAIM-30/plan/tasks',
      body: { hash: HASH, story: 'CLAIM-30', placing: { T1: 'CLAIM-30', T2: 'CLAIM-31', T3: null } },
    },
  ]);
});
