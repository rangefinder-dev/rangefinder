import { MOVE_PHRASES } from '@rangefinder-dev/core/model';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { boardColumns, boardTask } from './test/board-fixtures';
import { jsonResponse } from './test/fixtures';
import { chooseMove, connected, moveButton, renderWithMoves, routedFetch } from './test/moves-fixtures';

/*
 * A slice shown from several stories: the page shows what the server says will change, ticket
 * by ticket, and sends back exactly the keys and the plan it was shown. Which tickets those are
 * is only ever the server's answer.
 */

const VIEW_KEY = 'rangefinder.board-view';
const MOVE = '/api/issues/QUOTE-2/move';
const STORIES = ['QUOTE-2', 'QUOTE-21', 'QUOTE-22'];
const PLAN = 'a'.repeat(64);

const member = (key: string, platform: string, over: Record<string, unknown> = {}) => ({
  key,
  platform,
  title: `[${platform}] Buy monthly`,
  status: 'Ready for Dev',
  from: 'ready',
  to: 'in-review',
  outcome: 'will_move',
  reason: null,
  said: null,
  url: `https://tracker.example/browse/${key}`,
  choices: [],
  labels: null,
  ...over,
});
const three = (over: Record<string, unknown>[] = []) => [
  member('QUOTE-2', 'ios', over[0]),
  member('QUOTE-21', 'android', over[1]),
  member('QUOTE-22', 'web', over[2]),
];
const refused = (status: number, error: keyof typeof MOVE_PHRASES, more: Record<string, unknown> = {}) =>
  jsonResponse(status, { error, message: MOVE_PHRASES[error], url: null, choices: [], cause: null, ...more });
const toConfirm = (members = three(), plan = PLAN) => refused(409, 'confirm_group', { members, plan });
const done = (members: unknown[]) =>
  jsonResponse(200, {
    now: { key: 'QUOTE-2', stage: 'in-review', status: null, priority: null, rank: null },
    written: 'QUOTE-2, QUOTE-21 and QUOTE-22 were moved.',
    members,
  });

/** The sample board with QUOTE-2 shown from three stories, each a task of it that is not moved on its own. */
function grouped(over: Record<string, unknown> = {}) {
  const body = boardColumns();
  const why = 'This story is one of the stories shown together as its slice: move the slice.';
  return {
    ...body,
    ...over,
    cards: body.cards.map((held) =>
      held.key === 'QUOTE-2'
        ? {
            ...held,
            stories: STORIES,
            tasks: [
              boardTask('QUOTE-2', 'ready', { movable: false, movableWhy: why }),
              boardTask('QUOTE-21', 'ready', { movable: false, movableWhy: why }),
              boardTask('QUOTE-22', 'in-build', { movable: false, movableWhy: why }),
              boardTask('QUOTE-23', 'ready'),
            ],
          }
        : held,
    ),
  };
}

async function board(body = grouped(), view: Record<string, unknown> = { cards: 'slices' }) {
  localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  const routes = routedFetch({ '/api/board/columns': () => body, '/api/connection': connected() });
  renderWithMoves(<ColumnBoardPage />);
  await screen.findByRole('heading', { level: 2, name: 'In build' });
  return routes;
}
const boardReads = (routes: { asked: string[] }) =>
  routes.asked.filter((path) => path === '/api/board/columns').length;
const confirmList = () => screen.findByRole('group', { name: /^Moving QUOTE-2 to In review changes/ });

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the confirm step', () => {
  it('lists every ticket and how it changes, with its title and status, and moves nothing until it is confirmed', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      toConfirm(
        three([
          { labels: { add: ['rf-review'], remove: ['rf-build'] } },
          {},
          { from: 'in-review', status: 'Code Review', outcome: 'already' },
        ]),
      ),
      done(three().map((m) => ({ ...m, outcome: 'moved' }))),
    );
    await chooseMove('QUOTE-2', 'In review');
    // Asked with nothing but the stage: the server says which tickets there are.
    expect(routes.sent).toEqual([
      { method: 'POST', path: MOVE, body: { toStage: 'in-review' }, contentType: 'application/json' },
    ]);
    const list = await confirmList();
    expect(list).toHaveAccessibleName('Moving QUOTE-2 to In review changes 2 tickets in Jira');
    const lines = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(lines).toEqual([
      'QUOTE-2 (ios) [ios] Buy monthly: Ready (Ready for Dev in Jira) to In review; adds label rf-review, removes label rf-build',
      'QUOTE-21 (android) [android] Buy monthly: Ready (Ready for Dev in Jira) to In review',
      'QUOTE-22 (web) [web] Buy monthly: already in In review (Code Review in Jira): left as it is',
    ]);
    // Each ticket can be opened in the tracker from the list.
    expect(within(list).getByRole('link', { name: /QUOTE-21 in the tracker/ })).toHaveAttribute(
      'href',
      'https://tracker.example/browse/QUOTE-21',
    );
    // The keyboard is on Cancel, never on the button that makes the move: a key still held
    // down from choosing the column cannot confirm it.
    const go = within(list).getByRole('button', { name: 'Move 2 tickets' });
    expect(within(list).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(boardReads(routes)).toBe(1);
    await userEvent.click(go);
    // Exactly the keys it was shown, and what stood for that list: nothing of the page's own.
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      confirmMembers: STORIES,
      confirmPlan: PLAN,
    });
    await waitFor(() => expect(boardReads(routes)).toBe(2));
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: /^Moving QUOTE-2/ })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says in words which tickets are left as they are, which are passed over, and which go backwards', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      toConfirm([
        member('QUOTE-2', 'ios', { from: 'in-testing', status: 'In QA' }),
        member('QUOTE-21', 'android', { from: 'ready', status: 'Ready for Dev', outcome: 'left' }),
        member('QUOTE-22', 'web', { from: 'released', status: 'Released', outcome: 'skipped' }),
      ]),
    );
    await chooseMove('QUOTE-2', 'In review');
    const list = await screen.findByRole('group', {
      name: 'Moving QUOTE-2 to In review changes 1 ticket in Jira',
    });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'QUOTE-2 (ios) [ios] Buy monthly: In testing (In QA in Jira) back to In review: a move backwards',
      'QUOTE-21 (android) [android] Buy monthly: already in Ready (Ready for Dev in Jira): left as it is',
      'QUOTE-22 (web) [web] Buy monthly: Released (Released in Jira): not moved from this board',
    ]);
    expect(within(list).getByRole('button', { name: 'Move 1 ticket' })).toBeVisible();
  });

  it('a title is shown as the text it is, whatever is in it', async () => {
    const routes = await board();
    routes.on('POST', MOVE, toConfirm(three([{ title: '<img src=x onerror=alert(1)> **bold**' }])));
    await chooseMove('QUOTE-2', 'In review');
    const list = await confirmList();
    expect(within(list).getByText(/<img src=x onerror=alert\(1\)> \*\*bold\*\*/)).toBeVisible();
    expect(list.querySelector('img')).toBeNull();
  });

  it('Escape puts it away, and a key held down never confirms it', async () => {
    const routes = await board();
    routes.on('POST', MOVE, toConfirm(), toConfirm(), done([]));
    await chooseMove('QUOTE-2', 'In review');
    const list = await confirmList();
    const go = within(list).getByRole('button', { name: 'Move 3 tickets' });
    // A key that is still down when the list appears repeats: what it presses is not a decision.
    fireEvent.keyDown(go, { key: 'Enter', repeat: true });
    fireEvent.click(go);
    fireEvent.keyDown(go, { key: ' ', repeat: true });
    fireEvent.click(go);
    expect(routes.sent).toHaveLength(1);
    expect(screen.getByRole('group', { name: /^Moving QUOTE-2/ })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: /^Moving QUOTE-2/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
    // Asked again, and the key let go: a press of its own does confirm.
    await chooseMove('QUOTE-2', 'In review');
    const again = within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' });
    fireEvent.keyDown(again, { key: 'Enter', repeat: true });
    fireEvent.keyUp(again, { key: 'Enter' });
    fireEvent.click(again);
    expect(routes.sent).toHaveLength(3);
  });

  it('can be put away with nothing more sent', async () => {
    const routes = await board();
    routes.on('POST', MOVE, toConfirm());
    await chooseMove('QUOTE-2', 'In review');
    const list = await confirmList();
    await userEvent.click(within(list).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: /^Moving QUOTE-2/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });

  it('when the tickets changed since it was shown, the new list is shown and said to be new', async () => {
    const routes = await board();
    const four = [...three(), member('QUOTE-24', 'ios')];
    routes.on('POST', MOVE, toConfirm(), toConfirm(four, 'b'.repeat(64)), done([]));
    await chooseMove('QUOTE-2', 'In review');
    await userEvent.click(within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' }));
    const again = await screen.findByRole('group', {
      name: 'Moving QUOTE-2 to In review changes 4 tickets in Jira',
    });
    expect(within(again).getByText(/no longer what you were shown/)).toBeVisible();
    expect(within(again).getAllByRole('listitem')).toHaveLength(4);
    await userEvent.click(within(again).getByRole('button', { name: 'Move 4 tickets' }));
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      confirmMembers: [...STORIES, 'QUOTE-24'],
      confirmPlan: 'b'.repeat(64),
    });
  });

  it('a list the page cannot read is never confirmed', async () => {
    const routes = await board();
    routes.on('POST', MOVE, refused(409, 'confirm_group', { members: three(), plan: null }));
    await chooseMove('QUOTE-2', 'In review');
    expect(await screen.findByRole('alert')).toHaveTextContent(MOVE_PHRASES.confirm_group);
    expect(screen.queryByRole('button', { name: /^Move \d+ tickets?$/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
  });
});

describe('several ways to make the move', () => {
  const start = [
    { id: '11', name: 'Start', toStatus: 'In Dev' },
    { id: '12', name: 'Start pairing', toStatus: 'Pairing' },
  ];
  const other = [
    { id: '31', name: 'Begin', toStatus: 'In Dev' },
    { id: '32', name: 'Begin again', toStatus: 'In Dev' },
  ];
  const needs = (choices: unknown[]) => ({ outcome: 'refused', reason: 'choose_transition', choices });

  it('is asked once for the tickets that share the same ways, not once per ticket', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      refused(409, 'choose_transition', { members: three([needs(start), needs(start), needs(other)]) }),
      refused(409, 'choose_transition', { members: three([{}, {}, needs(other)]) }),
      toConfirm(),
    );
    await chooseMove('QUOTE-2', 'In review');
    const first = await screen.findByRole('group', {
      name: 'Jira offers more than one way to move QUOTE-2 and QUOTE-21 to In review',
    });
    // The keyboard is on Cancel: no way is chosen by a key that was already down.
    expect(within(first).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    const held = within(first).getByRole('button', { name: 'Start (to In Dev)' });
    fireEvent.keyDown(held, { key: 'Enter', repeat: true });
    fireEvent.click(held);
    expect(routes.sent).toHaveLength(1);
    fireEvent.keyUp(held, { key: 'Enter' });
    await userEvent.click(within(first).getByRole('button', { name: 'Start pairing (to Pairing)' }));
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      transitions: { 'QUOTE-2': '12', 'QUOTE-21': '12' },
    });
    const second = await screen.findByRole('group', {
      name: 'Jira offers more than one way to move QUOTE-22 to In review',
    });
    await userEvent.click(within(second).getByRole('button', { name: 'Begin (to In Dev)' }));
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      transitions: { 'QUOTE-2': '12', 'QUOTE-21': '12', 'QUOTE-22': '31' },
    });
    // Only then the list to confirm, and the choices go with the confirmation.
    await userEvent.click(within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' }));
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      transitions: { 'QUOTE-2': '12', 'QUOTE-21': '12', 'QUOTE-22': '31' },
      confirmMembers: STORIES,
      confirmPlan: PLAN,
    });
  });
});

describe('several ways to make the move, put away', () => {
  it('Escape cancels the question, and nothing more is sent', async () => {
    const routes = await board();
    const ways = [
      { id: '11', name: 'Start', toStatus: 'In Dev' },
      { id: '12', name: 'Start pairing', toStatus: 'Pairing' },
    ];
    routes.on(
      'POST',
      MOVE,
      refused(409, 'choose_transition', {
        members: three([{ outcome: 'refused', reason: 'choose_transition', choices: ways }]),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    await screen.findByRole('group', { name: /more than one way to move QUOTE-2 to In review/ });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: /more than one way/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });
});

describe('what became of it', () => {
  it('none moved: every ticket with its reason, and the board is not read again', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      refused(409, 'group_refused', {
        changed: false,
        members: three([
          {},
          { outcome: 'refused', reason: 'no_such_move', said: MOVE_PHRASES.no_such_move },
          { outcome: 'already', from: 'in-review' },
        ]),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MOVE_PHRASES.group_refused);
    const failed = alert.closest('.move-failed') as HTMLElement;
    expect(
      within(failed)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      `QUOTE-21 (android): ${MOVE_PHRASES.no_such_move}`,
      'QUOTE-2 (ios): could make the move',
      'QUOTE-22 (web): already in In review',
    ]);
    expect(within(failed).getByText('Cannot make the move')).toBeVisible();
    expect(boardReads(routes)).toBe(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });

  it('partly moved: which were moved, which was not and why, and which were not attempted; the board is read again', async () => {
    const routes = await board();
    const message =
      'Only part of the move was made. 1 ticket was moved, 1 was not, and 1 was not attempted: each is listed. Nothing was put back, so what moved stays moved. Make the move again to move the rest, or finish it in Jira.';
    routes.on(
      'POST',
      MOVE,
      toConfirm(),
      refused(502, 'move_partial', {
        changed: true,
        message,
        members: three([
          { outcome: 'moved', said: 'The status was changed to "Code Review".' },
          {
            outcome: 'failed',
            reason: 'not_allowed_by_jira',
            said: `${MOVE_PHRASES.not_allowed_by_jira} (Jira answered 403)`,
          },
          { outcome: 'not_attempted' },
        ]),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    await userEvent.click(within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    const failed = alert.closest('.move-failed') as HTMLElement;
    const section = (name: string) =>
      within(within(failed).getByRole('list', { name }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    expect(section('Moved')).toEqual(['QUOTE-2 (ios): The status was changed to "Code Review".']);
    expect(section('Not moved')).toEqual([
      `QUOTE-21 (android): ${MOVE_PHRASES.not_allowed_by_jira} (Jira answered 403)`,
    ]);
    expect(section('Not attempted')).toEqual(['QUOTE-22 (web)']);
    await waitFor(() => expect(boardReads(routes)).toBe(2));
  });

  it('all moved, but not all read back: said as made, never as refused', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      toConfirm(),
      jsonResponse(200, {
        now: null,
        written: 'QUOTE-2, QUOTE-21 and QUOTE-22 were moved.',
        members: three().map((m) => ({ ...m, outcome: 'moved' })),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    await userEvent.click(within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' }));
    expect(await screen.findByText(/The move was made, but Rangefinder could not read/)).toHaveTextContent(
      'QUOTE-2, QUOTE-21 and QUOTE-22 were moved.',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(boardReads(routes)).toBe(2));
  });
});

describe('a ticket Jira did not answer for', () => {
  it('is under a heading of its own: it may or may not have been moved, and is never listed as not moved', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      toConfirm(),
      refused(502, 'move_partial', {
        changed: true,
        members: three([
          { outcome: 'moved', said: 'The status was changed to "Code Review".' },
          {
            outcome: 'unknown',
            reason: 'jira_unavailable',
            said: 'It may or may not have been moved: Jira did not answer.',
          },
          { outcome: 'not_attempted' },
        ]),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    await userEvent.click(within(await confirmList()).getByRole('button', { name: 'Move 3 tickets' }));
    const failed = (await screen.findByRole('alert')).closest('.move-failed') as HTMLElement;
    const unknown = within(failed).getByRole('list', { name: 'May or may not have been moved' });
    expect(
      within(unknown)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['QUOTE-21 (android): It may or may not have been moved: Jira did not answer.']);
    expect(within(failed).queryByRole('list', { name: 'Not moved' })).not.toBeInTheDocument();
    await waitFor(() => expect(boardReads(routes)).toBe(2));
  });
});

describe('nothing to move', () => {
  it('says every ticket is already there or left as it is, lists each, and reads nothing again', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      refused(409, 'nothing_to_move', {
        changed: false,
        members: three([
          { from: 'in-review', outcome: 'already' },
          { from: 'in-testing', outcome: 'left' },
          { from: 'released', outcome: 'skipped' },
        ]),
      }),
    );
    await chooseMove('QUOTE-2', 'In review');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MOVE_PHRASES.nothing_to_move);
    const failed = alert.closest('.move-failed') as HTMLElement;
    expect(
      within(within(failed).getByRole('list', { name: 'Not changed' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'QUOTE-2 (ios): already in In review',
      'QUOTE-21 (android): already in In testing: left as it is',
      'QUOTE-22 (web): Released: not moved from this board',
    ]);
    expect(boardReads(routes)).toBe(1);
  });
});

describe('dragging the card of a slice shown from several stories', () => {
  it('a drop on another column asks as the control does, and the list is then confirmed', async () => {
    const routes = await board();
    routes.on('POST', MOVE, toConfirm());
    await moveButton('QUOTE-2');
    const item = screen.getByRole('link', { name: 'QUOTE-2' }).closest('li') as HTMLElement;
    expect(item).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(item);
    const target = screen
      .getByRole('region', { name: 'In review' })
      .querySelector('.board-column-body') as HTMLElement;
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    await waitFor(() => expect(routes.sent.map((sent) => sent.body)).toEqual([{ toStage: 'in-review' }]));
    // Nothing moves on the drop: the list is shown, as for the control.
    expect(await confirmList()).toBeVisible();
  });

  it('its stories, shown as task cards, cannot be picked up', async () => {
    await board(grouped(), { cards: 'tasks' });
    await moveButton('QUOTE-23');
    for (const key of ['QUOTE-21', 'QUOTE-22']) {
      const cards = screen.getAllByText(key).map((found) => found.closest('li') as HTMLElement);
      expect(cards.length).toBeGreaterThan(0);
      for (const item of cards) expect(item).not.toHaveAttribute('draggable');
    }
  });
});

describe('what the cards offer', () => {
  it('the slice has the Move control and can be dragged; its stories, shown as tasks, have neither', async () => {
    await board(grouped(), { cards: 'tasks' });
    expect(await moveButton('QUOTE-23')).toBeVisible();
    // One control for QUOTE-2: the slice's, not its story's card of the same key.
    expect(screen.getAllByRole('button', { name: 'Move QUOTE-2' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Move QUOTE-21' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move QUOTE-22' })).not.toBeInTheDocument();
  });

  it('with the list to confirm open, it is shown once, by the slice', async () => {
    const routes = await board(grouped(), { cards: 'tasks' });
    routes.on('POST', MOVE, toConfirm());
    await chooseMove('QUOTE-2', 'In review');
    await confirmList();
    expect(screen.getAllByRole('group', { name: /^Moving QUOTE-2/ })).toHaveLength(1);
  });
});

describe('a column limit', () => {
  it('counted by slices, the slice is one more, however many stories it is', async () => {
    const routes = await board(grouped({ countBy: 'slice' }));
    await chooseMove('QUOTE-2', 'In build');
    expect(await screen.findByText('This takes In build to 6 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
  });

  it('counted by tasks, it is its stories that are not there yet: they are the tasks that move', async () => {
    // In build holds five of four by tasks. Two of the three stories are not in it yet.
    const routes = await board(grouped());
    await chooseMove('QUOTE-2', 'In build');
    expect(await screen.findByText('This takes In build to 7 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }));
    expect(routes.sent.at(-1)?.body).toEqual({ toStage: 'in-build' });
  });

  it('counted by tasks with not every story among the tasks listed, it says "at least"', async () => {
    const body = grouped();
    // The card lists only some of its tasks: one of the three stories is among those left out.
    const routes = await board({
      ...body,
      cards: body.cards.map((held) =>
        held.key === 'QUOTE-2'
          ? { ...held, tasks: held.tasks.filter((task) => task.key !== 'QUOTE-21'), tasksMore: 1 }
          : held,
      ),
    } as ReturnType<typeof grouped>);
    await chooseMove('QUOTE-2', 'In build');
    expect(await screen.findByText('This takes In build to at least 6 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
  });

  it('a slice of one story, counted by tasks, is still not counted: it is no task', async () => {
    const body = grouped();
    const routes = await board({
      ...body,
      cards: body.cards.map(({ stories: _stories, ...held }: Record<string, unknown>) => held),
    } as ReturnType<typeof grouped>);
    routes.on('POST', MOVE, toConfirm());
    await chooseMove('QUOTE-2', 'In build');
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
  });
});

describe('a slice of several tickets whose move breaks a gate', () => {
  const LIMIT = { id: 'column-limit', name: 'Column limit', reason: 'In review already holds 3 of 3 tasks.' };

  it('is confirmed once: the list and the comment together, in one request', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      refused(409, 'confirm_group', { members: three(), plan: PLAN, gates: [LIMIT] }),
      done(three().map((m) => ({ ...m, outcome: 'moved' }))),
    );
    await chooseMove('QUOTE-2', 'In review');
    const list = await confirmList();
    // The tickets and the gate in the one list to confirm.
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThanOrEqual(3);
    expect(within(list).getByText(/In review already holds 3 of 3 tasks\./)).toBeVisible();
    const go = within(list).getByRole('button', { name: 'Move 3 tickets' });
    expect(go).toBeDisabled();
    expect(within(list).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.type(
      within(list).getByRole('textbox', { name: 'Why this move is made all the same' }),
      'Agreed.',
    );
    await userEvent.click(go);
    expect(routes.sent).toHaveLength(2);
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-review',
      confirmMembers: STORIES,
      confirmPlan: PLAN,
      comment: 'Agreed.',
      gates: ['column-limit'],
    });
  });

  it('with no gate broken the list is as it was: no comment box, and the button is ready', async () => {
    const routes = await board();
    routes.on('POST', MOVE, toConfirm());
    await chooseMove('QUOTE-2', 'In review');
    const list = await confirmList();
    expect(within(list).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Move 3 tickets' })).toBeEnabled();
  });
});
