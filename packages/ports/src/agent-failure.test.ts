import { expect, test } from 'vitest';
import { AgentFailure, agentFailureOf, shownLine, withoutValues } from './agent-failure.js';
import { PortUnavailableError } from './errors.js';

test('an agent failure is an Error with a code a program can read', () => {
  const failure = new AgentFailure('http_401', 'the model API answered 401', {
    kind: 'authentication_error',
  });
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toBe('the model API answered 401');
  expect(failure.code).toBe('http_401');
  expect(failure.kind).toBe('authentication_error');
  expect(failure.said).toBeUndefined();
});

test('the failure is read from an outage, and from nothing else', () => {
  const failure = new AgentFailure('timeout', 'the agent timed out');
  expect(agentFailureOf(new PortUnavailableError('agent', failure))).toBe(failure);
  expect(agentFailureOf(new PortUnavailableError('agent', new Error('words')))).toBeNull();
  expect(agentFailureOf(new PortUnavailableError('tracker', failure))).toBeNull();
  expect(agentFailureOf(failure)).toBeNull();
  expect(agentFailureOf(undefined)).toBeNull();
});

test('text from outside is shown as one line with nothing that could redraw or reorder it', () => {
  expect(shownLine('one\ntwo\t three\u001b[31m\u0007')).toBe('one two three [31m');
  // Right-to-left override, line and paragraph separators, zero-width and other format characters.
  expect(shownLine('a‮b c d​e﻿f⁦g')).toBe('a b c d e f g');
  expect(shownLine('  \u0085 x \u009b  ')).toBe('x');
});

test('named values are taken out whole, longest first, and short ones are left alone', () => {
  expect(withoutValues('key=abcdefgh-long and abcdefgh', ['abcdefgh', 'abcdefgh-long'])).toBe(
    'key=[removed] and [removed]',
  );
  expect(withoutValues('a short one stays', ['short', undefined, ''])).toBe('a short one stays');
  expect(withoutValues('a short one goes', ['short'], 4)).toBe('a [removed] one goes');
});
