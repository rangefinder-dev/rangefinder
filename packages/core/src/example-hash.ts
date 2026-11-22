import { createHash } from 'node:crypto';
import type { Example } from './example.js';

const SEPARATOR = '\u0001';

/**
 * Identifies the wording of an acceptance example. Anything recorded against an example
 * (a plan, evidence, a review) is keyed by this, so it lapses when the wording changes.
 */
export function exampleHash(given: string, when: string, then: string): string {
  return createHash('sha256').update([given, when, then].join(SEPARATOR)).digest('hex').slice(0, 12);
}

export function makeExample(id: string, given: string, when: string, then: string): Example {
  return { id, given, when, then, hash: exampleHash(given, when, then) };
}
