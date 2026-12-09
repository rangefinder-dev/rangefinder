import { brief } from '@rangefinder-dev/core';
import type { CommitComparison } from '@rangefinder-dev/ports';
import type { MergeAnswer } from './merge-conditions.js';

/**
 * Two habits the book asks of the work, read from the commits of a pull request where the code
 * host gives them: the test comes before the code (test-first), and a tidy-up is in a commit of
 * its own, apart from the change it was made beside. All the read gives is the commits' titles,
 * so that is all this goes by: a title that says "test" or "refactor" is taken at its word, and
 * nothing is guessed from a title that says neither. Where the commits cannot be read, both are
 * "not known". It points things out and blocks nothing.
 */

export type CommitPracticeId = 'test-first' | 'tidy-apart';

export interface CommitPractice {
  id: CommitPracticeId;
  label: string;
  answer: MergeAnswer;
  evidence: string;
}

const LABELS: Record<CommitPracticeId, string> = {
  'test-first': 'The tests were written before the code',
  'tidy-apart': 'Tidy-ups are in commits of their own',
};

const MERGE = /^merge\b/i;
const TEST =
  /^(?:tests?|specs?)(?:\([^)]{0,40}\))?\s*[:!-]|^(?:add|adds|added|write|wrote|failing|red)\b.{0,40}\btests?\b|^tests?\b/i;
const TIDY =
  /^(?:refactor|tidy|cleanup|clean[ -]up|rename|reformat|format|style|chore\((?:tidy|cleanup)\))(?:\([^)]{0,40}\))?\s*[:!-]?(?:\s|$)/i;

const quoted = (title: string): string => `“${brief(title, 100)}”`;

/** What the commit titles say of the two habits. `comparison` is null where they could not be read. */
export function commitPractice(comparison: CommitComparison | null | undefined): CommitPractice[] {
  const make = (id: CommitPracticeId, answer: MergeAnswer, evidence: string): CommitPractice => ({
    id,
    label: LABELS[id],
    answer,
    evidence,
  });
  if (comparison === null || comparison === undefined) {
    const why =
      'The commits of this pull request could not be read from the code host, so this is not known.';
    return [make('test-first', 'not known', why), make('tidy-apart', 'not known', why)];
  }
  const titles = comparison.commits.map((c) => c.title).filter((title) => !MERGE.test(title.trim()));
  const read = `Read from the commit titles only, ${
    comparison.truncated
      ? `and only the first ${comparison.commits.length} of ${comparison.total} commits`
      : `${comparison.commits.length} ${comparison.commits.length === 1 ? 'commit' : 'commits'}`
  }.`;
  if (titles.length === 0) {
    const why = `No commit was read to go by. ${read}`;
    return [make('test-first', 'not known', why), make('tidy-apart', 'not known', why)];
  }
  const firstTest = titles.findIndex((title) => TEST.test(title.trim()));
  const firstCode = titles.findIndex((title) => !TEST.test(title.trim()) && !TIDY.test(title.trim()));
  const tidy = titles.find((title) => TIDY.test(title.trim()));
  let testFirst: CommitPractice;
  if (firstTest === -1) {
    testFirst = make(
      'test-first',
      'not known',
      `No commit is titled as a test, but a test may be in a commit with another title. ${read}`,
    );
  } else if (firstCode === -1 || firstTest < firstCode) {
    testFirst = make(
      'test-first',
      'yes',
      `${quoted(titles[firstTest] ?? '')} comes before the first commit of code. ${read}`,
    );
  } else {
    testFirst = make(
      'test-first',
      'no',
      `The first commit titled as a test, ${quoted(titles[firstTest] ?? '')}, comes after the first commit of code, ${quoted(titles[firstCode] ?? '')}. ${read}`,
    );
  }
  const tidyApart =
    tidy === undefined
      ? make(
          'tidy-apart',
          'not known',
          `No commit is titled as a tidy-up, but one may be inside a commit with another title. ${read}`,
        )
      : make('tidy-apart', 'yes', `${quoted(tidy)} is a commit of its own. ${read}`);
  return [testFirst, tidyApart];
}
