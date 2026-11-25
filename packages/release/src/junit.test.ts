import { expect, test } from 'vitest';
import { JUnitError, MAX_JUNIT_BYTES, MAX_JUNIT_CASES, parseJUnit } from './junit.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const reasonOf = (input: Uint8Array | string): string => {
  try {
    parseJUnit(typeof input === 'string' ? bytes(input) : input);
  } catch (error) {
    if (error instanceof JUnitError) return error.message;
    throw error;
  }
  return 'parsed';
};

test('reads test cases with their suites, and whether each passed, failed or was not run', () => {
  const report = parseJUnit(
    bytes(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="vitest tests" tests="4">
  <!-- a comment <testcase name="not one"/> -->
  <testsuite name="claims &gt; submit">
    <testcase classname="src/claim.test.ts" name="[CLAIM-1-E1] records the claim" time="0.01"/>
    <testcase classname="src/claim.test.ts" name="[CLAIM-1-E2] asks again"><failure message="x">boom <![CDATA[ <testcase name="fake"/> ]]></failure></testcase>
    <testsuite name="inner"><testcase name="errors"><error/></testcase></testsuite>
    <testcase name="later"><skipped/></testcase>
  </testsuite>
</testsuites>`),
  );
  expect(report.cases).toEqual([
    {
      suite: 'vitest tests claims > submit src/claim.test.ts',
      name: '[CLAIM-1-E1] records the claim',
      status: 'passed',
    },
    {
      suite: 'vitest tests claims > submit src/claim.test.ts',
      name: '[CLAIM-1-E2] asks again',
      status: 'failed',
    },
    { suite: 'vitest tests claims > submit inner', name: 'errors', status: 'failed' },
    { suite: 'vitest tests claims > submit', name: 'later', status: 'not-run' },
  ]);
});

test('a single testsuite at the root is read too', () => {
  expect(parseJUnit(bytes('<testsuite name="s"><testcase name="a"/></testsuite>')).cases).toHaveLength(1);
});

test('a document type is refused outright: no entity is ever defined, expanded or fetched', () => {
  const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><testsuite><testcase name="&lol2;"/></testsuite>`;
  expect(reasonOf(bomb)).toMatch(/document type/);
  const external = `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&xxe;"/></testsuite>`;
  expect(reasonOf(external)).toMatch(/document type/);
  expect(reasonOf('<!doctype html><testsuite/>')).toMatch(/document type/);
});

test('an entity nobody defined stays the text it was, and the five of XML are read', () => {
  const report = parseJUnit(
    bytes(
      '<testsuite><testcase name="&xxe; &lt;b&gt; &amp; &quot;q&quot; &#65;&#x42; &#0; &#xD800; &#99999999;"/></testsuite>',
    ),
  );
  expect(report.cases[0]?.name).toBe('&xxe; <b> & "q" AB &#0; &#xD800; &#99999999;');
});

test('a file too large, too deep or with too many cases is refused, and none of it is kept', () => {
  expect(reasonOf(new Uint8Array(MAX_JUNIT_BYTES + 1))).toMatch(/too large/);
  expect(reasonOf(`${'<testsuite>'.repeat(200)}${'</testsuite>'.repeat(200)}`)).toMatch(/nested/);
  const many = `<testsuite>${'<testcase name="a"/>'.repeat(MAX_JUNIT_CASES + 1)}</testsuite>`;
  expect(reasonOf(many)).toMatch(/more than/);
});

test('what is not well-formed is refused with a short reason that quotes none of it', () => {
  for (const bad of [
    '',
    'not xml at all',
    '<testsuite><testcase name="a"></testsuite>',
    '<testsuite><testcase name="a"',
    '<testsuite><testcase name="a/></testsuite>',
    '</testsuite>',
    '<testsuite></testsuite><testsuite></testsuite>',
    '<testsuite><!-- never closed',
    '<testsuite><![CDATA[ never closed',
    '<html><body/></html>',
  ]) {
    const reason = reasonOf(bad);
    expect(reason).not.toBe('parsed');
    expect(reason.length).toBeLessThan(200);
    expect(reason).not.toContain('name="a"');
  }
});

test('odd encodings: a byte order mark and UTF-16 are read; an encoding it does not know is refused', () => {
  const xml = '<testsuite><testcase name="café [CLAIM-1-E1]"/></testsuite>';
  expect(parseJUnit(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(xml)])).cases[0]?.name).toBe(
    'café [CLAIM-1-E1]',
  );
  const utf16 = new Uint8Array(2 + xml.length * 2);
  utf16.set([0xff, 0xfe]);
  for (let i = 0; i < xml.length; i += 1) {
    utf16[2 + i * 2] = xml.charCodeAt(i) & 0xff;
    utf16[3 + i * 2] = xml.charCodeAt(i) >> 8;
  }
  expect(parseJUnit(utf16).cases[0]?.name).toBe('café [CLAIM-1-E1]');
  const latin = new Uint8Array([
    ...bytes('<?xml version="1.0" encoding="ISO-8859-1"?><testsuite><testcase name="caf'),
    0xe9,
    ...bytes('"/></testsuite>'),
  ]);
  expect(parseJUnit(latin).cases[0]?.name).toBe('café');
  expect(reasonOf('<?xml version="1.0" encoding="UTF-7"?><testsuite/>')).toMatch(/encoding/);
  // Bytes that are not the encoding they claim to be are refused, not guessed at.
  expect(
    reasonOf(
      new Uint8Array([...bytes('<testsuite><testcase name="'), 0xff, 0xfe, ...bytes('"/></testsuite>')]),
    ),
  ).toMatch(/encoding/);
});

test('a test name is made one bounded line of plain text: no control or invisible characters', () => {
  const report = parseJUnit(
    bytes(
      `<testsuite name="s\u202eevil"><testcase name="a&#10;b\u0007c\u200b &lt;script&gt;alert(1)&lt;/script&gt; ${'x'.repeat(5000)}"/></testsuite>`,
    ),
  );
  const one = report.cases[0];
  expect(one?.name.startsWith('a b c <script>alert(1)</script>')).toBe(true);
  expect(one?.name.length).toBeLessThanOrEqual(500);
  expect(one?.suite).toBe('s evil');
});
