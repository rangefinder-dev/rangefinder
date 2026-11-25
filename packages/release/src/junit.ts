/**
 * Reads a JUnit XML report: which tests ran and how each ended. The file comes from a build, and a
 * build runs whatever a pull request holds, so the file is read as hostile.
 *
 * - No document type is accepted, so no entity can be defined: none is expanded, and nothing
 *   outside the file is ever looked up. The five entities XML itself has, and numbered
 *   characters, are read; any other `&name;` stays the text it is.
 * - Size, depth and the number of test cases are bounded, and so is every name.
 * - Only names and outcomes are kept. No message, output or property is read.
 *
 * It is not a general XML parser and does not try to be: what is not plainly a JUnit report is
 * refused with a short reason that quotes none of the file.
 */

export const MAX_JUNIT_BYTES = 20_000_000;
export const MAX_JUNIT_CASES = 50_000;
export const MAX_JUNIT_DEPTH = 32;
export const MAX_JUNIT_NAME = 500;
const MAX_ATTRIBUTES = 64;

export interface JUnitCase {
  /** The names of the suites it is in, outermost first, then its class name. One plain line. */
  suite: string;
  /** One plain line, cut. Untrusted text all the same. */
  name: string;
  status: 'passed' | 'failed' | 'not-run';
}

export interface JUnitReport {
  cases: JUnitCase[];
}

/** Why a file was not read. The message is fixed words: it holds nothing from the file. */
export class JUnitError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'JUnitError';
  }
}

/** The encodings read, by the names a declaration may give them. */
const ENCODINGS: Record<string, string> = {
  'utf-8': 'utf-8',
  utf8: 'utf-8',
  'us-ascii': 'utf-8',
  ascii: 'utf-8',
  'iso-8859-1': 'windows-1252',
  latin1: 'windows-1252',
  'windows-1252': 'windows-1252',
};

function decode(bytes: Uint8Array): string {
  let label = 'utf-8';
  let from = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) from = 3;
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    label = 'utf-16le';
    from = 2;
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    label = 'utf-16be';
    from = 2;
  } else {
    // The declaration, when there is one, is in the first few bytes and is plain ASCII.
    const head = Buffer.from(bytes.subarray(0, 200)).toString('latin1');
    const declared = /^<\?xml[^>]{0,150}?encoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(head)?.[1];
    if (declared !== undefined) {
      const known = ENCODINGS[declared.toLowerCase()];
      if (known === undefined) throw new JUnitError('is in an encoding that is not read here');
      label = known;
    }
  }
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes.subarray(from));
  } catch {
    throw new JUnitError('is not in the encoding it says it is');
  }
}

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** The five entities of XML and numbered characters. Anything else is left exactly as written. */
function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (whole, body: string) => {
    if (!body.startsWith('#')) return NAMED[body] ?? whole;
    const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : whole;
  });
}

/** One bounded line of plain text: no control characters, line ends or invisible formatting. */
function plain(text: string): string {
  const line = decodeEntities(text.slice(0, MAX_JUNIT_NAME * 8))
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Cut between characters, never through one made of two halves.
  return Array.from(line)
    .slice(0, MAX_JUNIT_NAME)
    .join('')
    .slice(0, MAX_JUNIT_NAME)
    .replace(/[\uD800-\uDBFF]$/, '');
}

interface Open {
  tag: string;
  /** A suite's name, for the path of the cases inside it. */
  suite: string;
}

const NOT_WELL_FORMED = 'is not well-formed XML';
const isSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r';

/** The cases of one report. Throws JUnitError, with a short reason, for anything it will not read. */
export function parseJUnit(bytes: Uint8Array): JUnitReport {
  if (bytes.byteLength > MAX_JUNIT_BYTES) throw new JUnitError('is too large to read');
  const text = decode(bytes);
  const cases: JUnitCase[] = [];
  const stack: Open[] = [];
  let rootSeen = false;
  /** The case being read, and how deep in the stack it sits. */
  let current: { at: number; value: JUnitCase } | null = null;
  let i = 0;
  const n = text.length;

  const close = (tag: string): void => {
    const open = stack.pop();
    if (open === undefined || open.tag !== tag) throw new JUnitError(NOT_WELL_FORMED);
    if (current !== null && stack.length === current.at) {
      if (cases.length >= MAX_JUNIT_CASES) {
        throw new JUnitError(`holds more than ${MAX_JUNIT_CASES.toLocaleString('en')} test cases`);
      }
      cases.push(current.value);
      current = null;
    }
  };

  while (i < n) {
    const lt = text.indexOf('<', i);
    const between = text.slice(i, lt === -1 ? n : lt);
    // Text is only ever inside an element. Outside the root there may be white space and nothing else.
    if (stack.length === 0 && between.trim() !== '') throw new JUnitError(NOT_WELL_FORMED);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) throw new JUnitError(NOT_WELL_FORMED);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1 || stack.length === 0) throw new JUnitError(NOT_WELL_FORMED);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) throw new JUnitError(NOT_WELL_FORMED);
      i = end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      // A document type is where entities are defined and where a parser is told to fetch things.
      throw new JUnitError(
        /^<!doctype/i.test(text.slice(lt, lt + 9))
          ? 'has a document type, which is never read'
          : NOT_WELL_FORMED,
      );
    }
    if (text.startsWith('</', lt)) {
      const gt = text.indexOf('>', lt + 2);
      if (gt === -1) throw new JUnitError(NOT_WELL_FORMED);
      close(text.slice(lt + 2, gt).trim());
      i = gt + 1;
      continue;
    }

    // A start tag: its name, then its attributes, of which only two are ever kept.
    let at = lt + 1;
    while (at < n && !isSpace(text[at]) && text[at] !== '>' && text[at] !== '/') at += 1;
    const tag = text.slice(lt + 1, at);
    if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,60}$/.test(tag)) throw new JUnitError(NOT_WELL_FORMED);
    let name = '';
    let classname = '';
    let selfClosing = false;
    for (let count = 0; ; count += 1) {
      while (isSpace(text[at])) at += 1;
      if (at >= n) throw new JUnitError(NOT_WELL_FORMED);
      if (text[at] === '>') {
        at += 1;
        break;
      }
      if (text[at] === '/') {
        if (text[at + 1] !== '>') throw new JUnitError(NOT_WELL_FORMED);
        selfClosing = true;
        at += 2;
        break;
      }
      if (count >= MAX_ATTRIBUTES) throw new JUnitError(NOT_WELL_FORMED);
      const start = at;
      while (at < n && text[at] !== '=' && !isSpace(text[at]) && text[at] !== '>' && text[at] !== '/')
        at += 1;
      const attribute = text.slice(start, at);
      while (isSpace(text[at])) at += 1;
      if (text[at] !== '=') throw new JUnitError(NOT_WELL_FORMED);
      at += 1;
      while (isSpace(text[at])) at += 1;
      const quote = text[at];
      if (quote !== '"' && quote !== "'") throw new JUnitError(NOT_WELL_FORMED);
      const end = text.indexOf(quote, at + 1);
      if (end === -1) throw new JUnitError(NOT_WELL_FORMED);
      if (attribute === 'name') name = plain(text.slice(at + 1, end));
      else if (attribute === 'classname') classname = plain(text.slice(at + 1, end));
      at = end + 1;
    }
    i = at;

    if (stack.length === 0) {
      if (rootSeen) throw new JUnitError(NOT_WELL_FORMED);
      if (tag !== 'testsuites' && tag !== 'testsuite') throw new JUnitError('is not a JUnit report');
      rootSeen = true;
    }
    if (stack.length >= MAX_JUNIT_DEPTH) throw new JUnitError('is nested too deeply to be a JUnit report');

    if (current !== null) {
      // Inside a test case only how it ended is read, from the elements directly under it.
      if (stack.length === current.at + 1) {
        if (tag === 'failure' || tag === 'error') current.value.status = 'failed';
        else if (tag === 'skipped' && current.value.status === 'passed') current.value.status = 'not-run';
      }
    } else if (tag === 'testcase') {
      const suite = [...stack.map((open) => open.suite), classname].filter((part) => part !== '').join(' ');
      current = {
        at: stack.length,
        value: { suite: suite.slice(0, MAX_JUNIT_NAME * 2), name, status: 'passed' },
      };
    }
    stack.push({ tag, suite: tag === 'testsuite' || tag === 'testsuites' ? name : '' });
    if (selfClosing) close(tag);
  }
  if (stack.length > 0) throw new JUnitError(NOT_WELL_FORMED);
  if (!rootSeen) throw new JUnitError('holds no test suite');
  return { cases };
}
