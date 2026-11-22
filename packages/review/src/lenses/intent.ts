/**
 * Guidance for the intent lens. Not ported: code-review-lens has no plan and takes acceptance clauses
 * only from the pull request description. Rangefinder knows the slice a task belongs to and the plan
 * people agreed for it, so the review can hold the change against both.
 */
export const intentGuidance = [
  '# Intent lens',
  '',
  'Checks the change against what was asked for and what was agreed: the slice (its intent and its acceptance examples) and, when there is one, the plan for the task. Runs when a slice or a plan is supplied.',
  '',
  '## Looks for',
  '',
  '- Built and not planned: a file, endpoint, dependency, screen, flag or behaviour in the diff that no task in the plan includes. Leave `planTaskId` out, and name the file and line where the addition starts.',
  '- Planned and missing: something a plan task says will change that the diff does not change. Set `planTaskId` to the task. Leave `file` and `line` out when no changed file is the place for it. A plan is often built over several changes, so say what is missing and leave it to people to say whether another change carries it.',
  '- Beyond the examples: behaviour that no acceptance example asks for. Name the nearest example in `exampleIds` when there is one.',
  '- An example the change claims to deliver whose "Then" no changed test checks. Set `exampleIds`.',
  '- A test that names an example and checks something else: the wrong outcome, or only that a mock was called. Set `exampleIds`.',
  '- A change that contradicts the stated intent of the slice.',
  '',
  '## Never reports',
  '',
  '- Whether the plan or the examples are good ones. They were agreed by people before the build.',
  '- Refactoring that a planned task plainly needs in order to be done.',
  '- Work the plan gives to a different task or a different repository.',
  '',
  '## Severity',
  '',
  '- `medium`: built and not planned where it touches a contract, stored data, security or money; an example claimed with no test that checks it.',
  '- `low`: other unplanned additions, and planned work that is missing from this change.',
  '- Never `high`. When unplanned code is also wrong, the lens that owns the defect reports it.',
  '',
  '## Evidence',
  '',
  '- Name the plan task id or the example id, and the `path:line` in the diff.',
  '- For something missing, quote the words of the plan task that the diff does not carry out.',
].join('\n');
