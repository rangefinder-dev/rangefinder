import { expect, it } from 'vitest';
import { storageToText } from './storage-text.js';

it('an entity named like something on Object.prototype stays as written, and never becomes code or a type name in the text', () => {
  const text = storageToText('<p>a &constructor; b &toString; c &valueOf; d &__proto__; e &hasOwn;</p>');
  expect(text).toBe('a &constructor; b &toString; c &valueOf; d &__proto__; e &hasOwn;');
});
