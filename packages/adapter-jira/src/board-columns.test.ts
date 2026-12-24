import { expect, test } from 'vitest';
import { readBoardColumns } from './board-columns.js';
import type { JiraNames } from './names.js';

const names: JiraNames = {
  statuses: new Map([
    ['1', 'To Do'],
    ['2', 'In Progress'],
    ['3', 'In Review'],
    ['4', 'Code Review'],
    ['5', 'Done'],
  ]),
  categories: new Map(),
  types: new Map(),
  priorities: new Map(),
};
const map = {
  'to do': 'ready',
  'In Progress': 'in-build',
  'In Review': 'in-review',
  'Code Review': 'in-review',
};

test('each column gets its maximum, its status names and the one stage they all come to', () => {
  const body = {
    columnConfig: {
      columns: [
        { name: 'Backlog', statuses: [{ id: '1' }] },
        { name: 'Doing', max: 4, statuses: [{ id: '2' }] },
        { name: 'Review', max: 3, statuses: [{ id: '3' }, { id: '4' }] },
        { name: 'Mixed', max: 2, statuses: [{ id: '2' }, { id: '3' }] },
        { name: 'Finished', max: 0, statuses: [{ id: '5' }, { id: '999' }] },
        { name: '', max: 1 },
      ],
    },
  };
  expect(readBoardColumns(body, names, map).columns).toEqual([
    { name: 'Backlog', max: null, statuses: ['To Do'], stage: 'ready' },
    { name: 'Doing', max: 4, statuses: ['In Progress'], stage: 'in-build' },
    { name: 'Review', max: 3, statuses: ['In Review', 'Code Review'], stage: 'in-review' },
    { name: 'Mixed', max: 2, statuses: ['In Progress', 'In Review'], stage: null },
    { name: 'Finished', max: null, statuses: ['Done'], stage: null },
  ]);
});

test('a reply of another shape gives no columns', () => {
  expect(readBoardColumns(null, names, map).columns).toEqual([]);
  expect(readBoardColumns({ columnConfig: { columns: 'x' } }, names, map).columns).toEqual([]);
});
