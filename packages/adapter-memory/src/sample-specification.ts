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
 * question, and the line that puts automatic approval out of scope, with a why on that line
 * and on the first example and none on the second. Invented, like the rest of the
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
      why: 'Approving without a person needs the claims history, and nobody has agreed how far back it goes.',
    },
    // Some lines say why and some do not: the first example does, the second is left without.
    {
      type: 'set-why',
      on: 'example',
      id: `${slice.key}-E1`,
      why: 'A claim nobody can find again is a complaint to the regulator, and each one costs a week.',
    },
    // What healthy looks like once it is released, and where somebody would look: one with a
    // link and somebody to tell, one with a name only.
    {
      type: 'add-health-signal',
      healthy: 'Fewer than 1 in 100 submitted claims fail to reach the claims team queue',
      where: 'https://dashboards.example.com/claims/intake',
      tell: 'The claims on-call engineer',
    },
    {
      type: 'add-health-signal',
      healthy: 'A claim shows in the queue within a minute of being sent',
      where: 'The claims intake dashboard, "time to queue"',
      tell: '',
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
