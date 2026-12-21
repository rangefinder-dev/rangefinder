import { describe, expect, it } from 'vitest';
import { type LocalMove, withLocalMoves } from './local-moves';

const card = (key: string, stage: string, rank: string | null) => ({ key, stage, rank }) as never;
const board = {
  cards: [
    card('A', 'committed', '1'),
    card('B', 'committed', '2'),
    card('C', 'committed', '3'),
    card('D', 'sliced', '9'),
  ],
};
const draw = (asked: Record<string, LocalMove>) =>
  withLocalMoves(board, new Map(Object.entries(asked))).cards as unknown as Array<{
    key: string;
    stage: string;
    rank: string;
  }>;
const order = (cards: Array<{ key: string; stage: string; rank: string }>, stage: string) =>
  cards
    .filter((one) => one.stage === stage)
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .map((one) => one.key);

describe('a move drawn before the server has answered', () => {
  it('changes nothing when nothing is asked', () => {
    expect(withLocalMoves(board, new Map())).toBe(board);
  });
  it('puts a card in the column it was asked to go to', () => {
    expect(draw({ D: { stage: 'committed' as never } }).find((one) => one.key === 'D')?.stage).toBe(
      'committed',
    );
  });
  it('puts a card just before or after the one it was set by', () => {
    expect(order(draw({ C: { rank: { before: 'A' } } }), 'committed')).toEqual(['C', 'A', 'B']);
    expect(order(draw({ A: { rank: { after: 'B' } } }), 'committed')).toEqual(['B', 'A', 'C']);
  });
});
