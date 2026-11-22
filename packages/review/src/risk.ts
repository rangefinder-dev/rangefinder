/**
 * How much a finding matters if the change merges as it is and the finding is true. Ported from the
 * severity scale of code-review-lens (references/findings.md); its "struct" is called "design" here.
 *
 * - high: merging causes a failure in normal use.
 * - medium: a failure is possible, or would go unseen.
 * - low: nothing fails today, and a named gap makes a later change or a diagnosis harder.
 * - nit: affects reading only.
 * - design: a design candidate from the architecture lens. Not a level on the scale; ranks with low.
 */
export const RISKS = ['high', 'medium', 'low', 'design', 'nit'] as const;
export type Risk = (typeof RISKS)[number];

/** Higher is more severe. The original's SEVERITY_RANK (packages/core/ci.js). */
export const RISK_RANK: Record<Risk, number> = { high: 4, medium: 3, low: 2, design: 2, nit: 1 };
