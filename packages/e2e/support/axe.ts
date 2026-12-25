import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * Accessibility checks with axe, against WCAG 2.0 and 2.1 level A and AA rules. A violation is
 * fixed, or listed by the spec that finds it with its reason: nothing is skipped silently.
 *
 * An allowed violation names the rule, the part of the page it is allowed on and why. Anything
 * else the rule finds still fails the test.
 */
export interface Allowed {
  rule: string;
  on: string;
  reason: string;
}

export async function axeViolations(page: Page, allowed: readonly Allowed[], within?: string) {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  if (within) builder = builder.include(within);
  const { violations: found } = await builder.analyze();
  return found
    .map((violation) => ({
      ...violation,
      nodes: violation.nodes.filter(
        (node) =>
          !allowed.some(
            (one) =>
              one.rule === violation.id && node.target.every((selector) => String(selector).includes(one.on)),
          ),
      ),
    }))
    .filter((violation) => violation.nodes.length > 0);
}

export const summarise = (found: Awaited<ReturnType<typeof axeViolations>>) =>
  found.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes
        .map((n) => n.target.join(' '))
        .slice(0, 3)
        .join(' | ')}`,
  );
