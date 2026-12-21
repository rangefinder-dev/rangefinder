import type { Stage } from '@rangefinder-dev/core/model';
import { useSyncExternalStore } from 'react';

/**
 * What the person has just asked for and the server has not yet answered: the card is drawn there
 * at once, so a move does not look like nothing happened. It lasts only while the request is on
 * its way or the board is being read again; a refusal or a question puts the card back.
 */
export interface LocalMove {
  stage?: Stage;
  rank?: { before: string } | { after: string };
}

let moves: ReadonlyMap<string, LocalMove> = new Map();
const listeners = new Set<() => void>();

function publish(next: Map<string, LocalMove>): void {
  moves = next;
  for (const listener of listeners) listener();
}

/** Draw the card as asked, until the move is answered. */
export function setLocalMove(key: string, move: LocalMove): void {
  publish(new Map(moves).set(key, move));
}

/** Draw the card as the board says again. */
export function clearLocalMove(key: string): void {
  if (!moves.has(key)) return;
  const next = new Map(moves);
  next.delete(key);
  publish(next);
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const current = (): ReadonlyMap<string, LocalMove> => moves;

interface Placed {
  key: string;
  stage: Stage;
  rank?: string | null;
}

const LISTS = ['cards', 'slices', 'tasks', 'defects', 'features'] as const;

/**
 * The board with each card that is on its way drawn where it was asked to go: in the new column,
 * or, for a reorder, just before or after the card it was put by. Nothing else about it changes.
 */
export function withLocalMoves<T extends object>(board: T, asked: ReadonlyMap<string, LocalMove>): T {
  if (asked.size === 0) return board;
  const out: Record<string, unknown> = { ...(board as Record<string, unknown>) };
  const record = board as unknown as Record<string, unknown>;
  for (const name of LISTS) {
    const list = record[name];
    if (!Array.isArray(list) || !list.some((item) => asked.has((item as Placed).key))) continue;
    let items = list as Placed[];
    items = items.map((item) => {
      const stage = asked.get(item.key)?.stage;
      return stage === undefined || stage === item.stage ? item : { ...item, stage };
    });
    // A reorder: every ranked card of that column is numbered in the order the person asked for.
    for (const [key, move] of asked) {
      if (!move.rank) continue;
      const moved = items.find((item) => item.key === key);
      if (!moved || moved.rank === undefined || moved.rank === null) continue;
      const target = 'before' in move.rank ? move.rank.before : move.rank.after;
      const beside = items.find((item) => item.key === target);
      if (!beside || beside.stage !== moved.stage) continue;
      const column = items
        .filter((item) => item.stage === moved.stage && item.rank !== undefined && item.rank !== null)
        .sort((a, b) => ((a.rank ?? '') < (b.rank ?? '') ? -1 : (a.rank ?? '') > (b.rank ?? '') ? 1 : 0))
        .filter((item) => item.key !== key);
      const at = column.findIndex((item) => item.key === target);
      column.splice('before' in move.rank ? at : at + 1, 0, moved);
      const numbered = new Map(column.map((item, index) => [item.key, String(index).padStart(8, '0')]));
      items = items.map((item) => {
        const rank = numbered.get(item.key);
        return rank === undefined ? item : { ...item, rank };
      });
    }
    out[name] = items;
  }
  return out as T;
}

/** The board as the person has asked for it to be, until the server has answered. */
export function useLocalMoves<T extends object>(board: T): T {
  return withLocalMoves(board, useSyncExternalStore(subscribe, current, current));
}
