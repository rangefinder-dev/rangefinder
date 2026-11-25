import {
  applySpecOperation,
  type Slice,
  type Specification,
  type SpecOperation,
  startSpecification,
} from '@rangefinder-dev/core';

/** The slice of the sample data that carries a specification. */
export const SAMPLE_SPECIFIED_SLICE = 'CLAIM-1';

/**
 * The book's insurer example as a specification: claims slice 1 with its examples, one open
 * question, and the line that puts automatic approval out of scope. Invented, like the rest of the
 * sample data. Not ready to build: no session has been held and a question is open, so a demo
 * shows the ready conditions saying so.
 */
export function sampleSpecification(slice: Pick<Slice, 'key' | 'examples'>, today: Date): Specification {
  // Written two days before whatever "today" is, so a demo reads the same on any date.
  const now = new Date(today.getTime() - 2 * 24 * 60 * 60 * 1000);
  const operations: SpecOperation[] = [
    {
      type: 'add-out-of-scope',
      text: 'Automatic approval of small claims. In this slice every claim is assessed by a person.',
      laterSlice: 'CLAIM-2',
    },
    {
      type: 'add-question',
      question: 'What is the largest amount that can be claimed for one item during the pilot?',
      whoKnows: 'Head of claims',
      changesBuild: true,
    },
  ];
  const started = startSpecification(slice);
  // The sample slice's examples are short plain lines: they always carry over.
  if (!started.ok) throw new Error(started.reason);
  let spec = started.spec;
  for (const operation of operations) {
    const done = applySpecOperation(spec, operation, { actor: 'Priya Nair', now });
    // The operations above are fixed and always fit; one that did not would be left out.
    if (done.ok) spec = done.spec;
  }
  return spec;
}
