import { afterEach, expect, test, vi } from 'vitest';
import { runInTenant, tenantConsole, tenantLine, tenantLogger } from './tenant-scope.js';

afterEach(() => vi.restoreAllMocks());

test('the default tenant has its lines exactly as they were', () => {
  expect(tenantLine('Something happened.')).toBe('Something happened.');
  const lines: string[] = [];
  tenantLogger('default', (line) => void lines.push(line))('Something happened.');
  expect(lines).toEqual(['Something happened.']);
});

test('another tenant has its id in front, taken from the running scope or given', () => {
  expect(runInTenant('acme', () => tenantLine('Something happened.'))).toBe(
    '[tenant acme] Something happened.',
  );
  expect(tenantLine('Something happened.', 'globex')).toBe('[tenant globex] Something happened.');
  const lines: string[] = [];
  tenantLogger('acme', (line) => void lines.push(line))('One.');
  expect(lines).toEqual(['[tenant acme] One.']);
});

test('the console says whose line it is, and an error stays an object', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const failure = new Error('boom');
  tenantConsole.error('plain');
  tenantConsole.error(failure);
  runInTenant('acme', () => {
    tenantConsole.error('text', 1);
    tenantConsole.error(failure);
    tenantConsole.warn('careful');
  });
  expect(error.mock.calls).toEqual([
    ['plain'],
    [failure],
    ['[tenant acme] text', 1],
    ['[tenant acme]', failure],
  ]);
  expect(warn.mock.calls).toEqual([['[tenant acme] careful']]);
});

test("a line carrying a new line cannot pass for another tenant's line", () => {
  // Text from a tenant's own tracker or provider must not be able to start a line of its own that
  // reads as another tenant's (log forging). The default tenant's lines stay exactly as they were.
  const forged = 'It broke.\n[tenant globex] Scheduled board summary sent.\r\u2028x';
  const made = tenantLine(forged, 'acme');
  expect(made).not.toMatch(/[\r\n\u2028\u2029]/);
  expect(made.startsWith('[tenant acme] It broke.')).toBe(true);
  expect(tenantLine('a\nb')).toBe('a\nb');
});
