import { expect, test } from 'vitest';
import { classifyDiff } from './classify.js';
import { parseDiff } from './diff.js';
import { buildDisprovePrompt } from './disprove.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import { buildReviewPrompt } from './prompt.js';
import { selectLenses } from './select.js';

/**
 * The checker's stance, pinned on the prompt text: it starts fresh, it is not given the builder's
 * explanation at all (the book's prompt for reviewing a change withholds it), and it is asked to prove the
 * work wrong.
 */
const MARKER = 'a'.repeat(24);
const pullRequest = { title: 'AUTHOR-TITLE: safe refactor', body: 'AUTHOR-BODY: no behaviour changes.' };
function prompt(): string {
  const classification = classifyDiff(parseDiff(GIT_DIFF).files, pullRequest);
  return buildReviewPrompt({
    classification,
    lenses: selectLenses({ classification, pullRequest, guidanceCount: 0, hasSlice: false, hasPlan: false }),
    marker: MARKER,
  });
}

test('the finding pass is told it starts fresh and did not build the change', () => {
  expect(prompt()).toContain(
    'You did not build this change. You start fresh: you have not seen how it was built, the conversation that produced it, or the reasoning behind it.',
  );
});

test('the finding pass is asked to prove the work wrong', () => {
  const text = prompt();
  expect(text).toContain('Your job is to prove the work wrong.');
  expect(text).toContain(
    'Do not look for reasons the change is fine: look for the input, the sequence or the caller that makes it fail.',
  );
});

test("the author's explanation is withheld: nothing the author wrote, or that rules made from it, is given", () => {
  const author = {
    title: 'AUTHOR-TITLE: safe refactor',
    body: [
      'AUTHOR-BODY: no behaviour changes.',
      '## Out of scope',
      '- src/claims/submit.ts',
      '## Acceptance',
      '- Given AUTHOR-GIVEN When AUTHOR-WHEN Then AUTHOR-THEN',
    ].join('\n'),
  };
  const classification = classifyDiff(parseDiff(GIT_DIFF).files, author);
  // The rules did read the description: that is what makes this a test of the prompt, not of the input.
  expect(classification.attentionSignals.specAlignment.outOfScope.length).toBeGreaterThan(0);
  const text = buildReviewPrompt({
    classification,
    lenses: selectLenses({
      classification,
      pullRequest: author,
      guidanceCount: 0,
      hasSlice: false,
      hasPlan: false,
    }),
    marker: MARKER,
  });
  // Nowhere, fenced or not.
  expect(text).not.toContain('AUTHOR-');
  expect(text).not.toContain('What the author says');
  expect(text).not.toContain('claims of whoever built');
  for (const derived of [
    'stealthChanges',
    'specAlignment',
    'humanFocusPrompts',
    'negativeSpace',
    'PR description',
  ]) {
    expect(text).not.toContain(derived);
  }
  // The diff's own signals are still there.
  expect(text).toContain('attentionSignals: {"removedGuards"');
  // The model is told, in the book's words, that it does not have the explanation.
  expect(text).toContain(
    "You have not been given the author's explanation of the change, and you should not ask for it.",
  );
});

test('commit messages are not given to either pass', () => {
  // ReviewPromptInput has no field for them; this pins that the prompt names none.
  expect(prompt()).not.toMatch(/commit message/i);
});

test('the disproving pass has the same stance, and is given nothing the author says', () => {
  const file = parseDiff(GIT_DIFF).files[0];
  if (!file) throw new Error('fixture');
  const text = buildDisprovePrompt({
    finding: {
      id: 'H1',
      risk: 'high',
      layer: 2,
      lens: 'correctness',
      file: file.path,
      lines: { start: 4, end: 4 },
      title: 't',
      body: 'b',
      action: '',
    },
    file,
    marker: MARKER,
  });
  expect(text).toContain('You start fresh');
  expect(text).toContain('you did not build the change');
  expect(text).toContain('Your job is to prove the finding wrong.');
  expect(text).toContain('The finding is a claim to test, not a fact.');
});
