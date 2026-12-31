import { expect, test } from 'vitest';
import { formatLogLine, logFormatOf } from './log-format.js';

const at = () => new Date('2026-12-31T10:40:00.123Z');

test('the format is plain unless text or json is asked for', () => {
  expect(logFormatOf({})).toBe('plain');
  expect(logFormatOf({ RANGEFINDER_LOG_FORMAT: 'nonsense' })).toBe('plain');
  expect(logFormatOf({ RANGEFINDER_LOG_FORMAT: ' TEXT ' })).toBe('text');
  expect(logFormatOf({ RANGEFINDER_LOG_FORMAT: 'json' })).toBe('json');
});

test('plain is the line as it was, text puts the time and level first, json is one object', () => {
  expect(formatLogLine('error', 'A line.', { format: 'plain', now: at })).toBe('A line.');
  expect(formatLogLine('warn', 'A line.', { format: 'text', now: at })).toBe(
    '2026-12-31T10:40:00.123Z WARN A line.',
  );
  expect(JSON.parse(formatLogLine('error', 'A line.', { format: 'json', now: at, tenant: 'acme' }))).toEqual({
    time: '2026-12-31T10:40:00.123Z',
    level: 'error',
    tenant: 'acme',
    message: 'A line.',
  });
  expect(JSON.parse(formatLogLine('info', 'A line.', { format: 'json', now: at })).tenant).toBeUndefined();
});
