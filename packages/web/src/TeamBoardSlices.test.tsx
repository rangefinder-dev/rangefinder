import { describe, expect, it } from 'vitest';
import { reviewUse } from './TeamBoardSlices';

describe('the review limit, said on the team board', () => {
  it('says nothing at or under the limit, or when it is off, or when the board does not say', () => {
    expect(reviewUse({})).toBeNull();
    expect(reviewUse({ reviewLimit: { limit: null, waiting: 9 } })).toBeNull();
    expect(reviewUse({ reviewLimit: { limit: 3, waiting: 3 } })).toBeNull();
  });

  it('says, as advice, when more changes wait than the limit, by change and never by person', () => {
    const said = reviewUse({ reviewLimit: { limit: 3, waiting: 4 } });
    expect(said).toMatch(/^4 changes waiting for review, more than the review limit of 3\./);
    expect(said).toMatch(/This advises; nothing is stopped\.$/);
  });
});
