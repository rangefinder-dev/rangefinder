/**
 * Reads a unified git diff into files, hunks and numbered lines.
 *
 * A diff is untrusted: it is written by whoever opened the pull request. So the parser has a limit on
 * everything it keeps, never throws, and reports when it had to stop early instead of hiding it.
 *
 * Ported from parseUnifiedDiff in code-review-lens (packages/core/diff-classifier.js). Changes from it:
 * - parsing and classification are separate steps (see classify.ts);
 * - hunk line counts are honoured, so a removed line that starts with "-- " is not taken for a file header;
 * - renames, deletions, binary files, quoted paths, CRLF and "\ No newline at end of file" are recognised;
 * - text with no diff in it yields no files (the original made a file out of the first line);
 * - the "# crv-file-stats" line, written only by the original's own GitHub fallback, is not read.
 */

/** Characters of diff text that are read. Anything after is ignored and the result is marked truncated. */
export const MAX_DIFF_CHARS = 4_000_000;
export const MAX_DIFF_FILES = 2_000;
export const MAX_HUNKS_PER_FILE = 2_000;
/** Numbered lines kept across the whole diff. Further lines are counted but not kept. */
export const MAX_DIFF_LINES = 200_000;
/** Characters kept of one line. Bounds every pattern later run over a line. */
export const MAX_LINE_CHARS = 2_000;
export const MAX_PATH_CHARS = 1_024;
/** Blank lines looked past when deciding whether a blank line inside a hunk is context. */
const MAX_BLANK_LOOKAHEAD = 50;

export type DiffLineType = 'add' | 'del' | 'ctx';

export interface DiffLine {
  type: DiffLineType;
  /** The line's number before the change. Null for an added line. */
  oldNumber: number | null;
  /** The line's number after the change. Null for a removed line. */
  newNumber: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  /** The text git puts after the second "@@", usually the enclosing function. */
  context: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export type DiffFileStatus = 'added' | 'deleted' | 'renamed' | 'modified';

export interface DiffFile {
  /** The path after the change, or the path before it for a deleted file. */
  path: string;
  /** The path before the change, when it differs. */
  oldPath: string | null;
  status: DiffFileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  /** The new version of the file ends without a newline. */
  noNewlineAtEnd: boolean;
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
  /** True when a limit was reached and part of the diff was left out. */
  truncated: boolean;
}

interface Draft {
  headerOld: string | null;
  headerNew: string | null;
  minusPath: string | null | undefined;
  plusPath: string | null | undefined;
  renameFrom: string | null;
  renameTo: string | null;
  added: boolean;
  deleted: boolean;
  sawMinus: boolean;
  file: DiffFile;
}

const HUNK_RE = /^@@\s+-(\d{1,9})(?:,(\d{1,9}))?\s+\+(\d{1,9})(?:,(\d{1,9}))?\s+@@(.*)$/;

export function parseUnifiedDiff(text: unknown): DiffFile[] {
  return parseDiff(text).files;
}

export function parseDiff(text: unknown): ParsedDiff {
  if (typeof text !== 'string' || text === '') return { files: [], truncated: false };
  let truncated = text.length > MAX_DIFF_CHARS;
  const lines = (truncated ? text.slice(0, MAX_DIFF_CHARS) : text).split('\n');
  // The cut almost certainly landed inside a line; half a line is worse than none.
  if (truncated) lines.pop();
  const at = (i: number): string => {
    const raw = lines[i] ?? '';
    return raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  };

  const files: DiffFile[] = [];
  let draft: Draft | null = null;
  let hunk: DiffHunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let oldNumber = 0;
  let newNumber = 0;
  let kept = 0;
  let last: DiffLineType | null = null;

  const finish = (): void => {
    if (!draft) return;
    const file = settle(draft);
    if (file) files.push(file);
    draft = null;
    hunk = null;
  };

  const push = (file: DiffFile, target: DiffHunk, type: DiffLineType, line: string): void => {
    if (type === 'add') file.additions += 1;
    if (type === 'del') file.deletions += 1;
    const entry: DiffLine = {
      type,
      oldNumber: type === 'add' ? null : oldNumber,
      newNumber: type === 'del' ? null : newNumber,
      content: line.slice(1, 1 + MAX_LINE_CHARS),
    };
    if (type !== 'add') {
      oldNumber += 1;
      oldLeft -= 1;
    }
    if (type !== 'del') {
      newNumber += 1;
      newLeft -= 1;
    }
    last = type;
    if (kept >= MAX_DIFF_LINES) {
      truncated = true;
      return;
    }
    kept += 1;
    target.lines.push(entry);
  };

  /** A blank line inside a hunk is context only when more of the hunk follows it. */
  const moreHunkFollows = (from: number): boolean => {
    for (let j = from + 1; j < lines.length && j <= from + MAX_BLANK_LOOKAHEAD; j += 1) {
      const next = at(j);
      if (next === '') continue;
      return /^[+\- \\]/.test(next) && !next.startsWith('--- ') && !next.startsWith('+++ ');
    }
    return false;
  };

  const startsFileHeader = (i: number): boolean => at(i).startsWith('--- ') && at(i + 1).startsWith('+++ ');

  for (let i = 0; i < lines.length; i += 1) {
    const line = at(i);

    if (line.startsWith('diff --git ')) {
      finish();
      if (files.length >= MAX_DIFF_FILES) {
        truncated = true;
        break;
      }
      const [headerOld, headerNew] = headerPaths(line.slice('diff --git '.length));
      draft = newDraft(headerOld, headerNew);
      continue;
    }

    if (draft && hunk) {
      const file: DiffFile = (draft as Draft).file;
      const counting = oldLeft > 0 || newLeft > 0;
      const first = line[0];
      if (first === '\\') {
        // "\ No newline at end of file" describes the line before it.
        if (last === 'add' || last === 'ctx') file.noNewlineAtEnd = true;
        continue;
      }
      // Once the counts in the hunk header are used up, "--- " and "+++ " are file headers again.
      const header = counting
        ? startsFileHeader(i) && HUNK_RE.test(at(i + 2))
        : /^(?:--- |\+\+\+ )/.test(line);
      if (!header) {
        if (first === '+') {
          push(file, hunk, 'add', line);
          continue;
        }
        if (first === '-') {
          push(file, hunk, 'del', line);
          continue;
        }
        if (first === ' ') {
          push(file, hunk, 'ctx', line);
          continue;
        }
        if (line === '') {
          // Some tools strip the single space of an empty context line.
          if (counting && moreHunkFollows(i)) push(file, hunk, 'ctx', ' ');
          continue;
        }
      }
      hunk = null;
    }

    const hunkMatch = HUNK_RE.exec(line);
    if (hunkMatch) {
      if (!draft) continue;
      const file: DiffFile = (draft as Draft).file;
      if (file.hunks.length >= MAX_HUNKS_PER_FILE) {
        truncated = true;
        continue;
      }
      const oldStart = Number(hunkMatch[1]);
      const newStart = Number(hunkMatch[3]);
      hunk = {
        header: line.slice(0, MAX_LINE_CHARS),
        context: (hunkMatch[5] ?? '').trim().slice(0, MAX_LINE_CHARS),
        oldStart,
        newStart,
        lines: [],
      };
      file.hunks.push(hunk);
      oldLeft = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      newLeft = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      oldNumber = oldStart;
      newNumber = newStart;
      last = null;
      continue;
    }

    if (line.startsWith('--- ') && at(i + 1).startsWith('+++ ')) {
      // A plain patch has no "diff --git" line: "---" then "+++" is all that starts a file.
      const current = draft as Draft | null;
      if (!current || current.file.hunks.length > 0 || current.sawMinus) {
        finish();
        if (files.length >= MAX_DIFF_FILES) {
          truncated = true;
          break;
        }
        draft = newDraft(null, null);
      }
      const target = draft as Draft;
      target.sawMinus = true;
      target.minusPath = sidePath(line.slice(4));
      continue;
    }
    if (!draft) continue;
    const current = draft as Draft;
    if (line.startsWith('+++ ')) {
      // Only a header before the first hunk names the file: a later "+++ " line must not rename it.
      if (current.file.hunks.length === 0) current.plusPath = sidePath(line.slice(4));
    } else if (line.startsWith('new file mode')) current.added = true;
    else if (line.startsWith('deleted file mode')) current.deleted = true;
    else if (line.startsWith('rename from '))
      current.renameFrom = cleanPath(line.slice('rename from '.length));
    else if (line.startsWith('rename to ')) current.renameTo = cleanPath(line.slice('rename to '.length));
    else if (line.startsWith('copy to ')) {
      // A copy is a new file as far as a reviewer is concerned.
      current.renameTo = cleanPath(line.slice('copy to '.length));
      current.added = true;
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') current.file.binary = true;
  }
  finish();
  return { files, truncated };
}

function newDraft(headerOld: string | null, headerNew: string | null): Draft {
  return {
    headerOld,
    headerNew,
    minusPath: undefined,
    plusPath: undefined,
    renameFrom: null,
    renameTo: null,
    added: false,
    deleted: false,
    sawMinus: false,
    file: {
      path: '',
      oldPath: null,
      status: 'modified',
      binary: false,
      additions: 0,
      deletions: 0,
      noNewlineAtEnd: false,
      hunks: [],
    },
  };
}

/** Decides the file's paths and status from everything its header said. Null when it has no path. */
function settle(draft: Draft): DiffFile | null {
  const { file } = draft;
  const added = draft.added || draft.minusPath === null;
  const deleted = draft.deleted || draft.plusPath === null;
  const oldPath = draft.renameFrom ?? draft.minusPath ?? draft.headerOld;
  const newPath = draft.renameTo ?? draft.plusPath ?? draft.headerNew;
  const path = deleted ? (oldPath ?? newPath) : (newPath ?? oldPath);
  if (!path) return null;
  file.path = path;
  if (deleted) file.status = 'deleted';
  else if (added) file.status = 'added';
  else if (oldPath && oldPath !== path) file.status = 'renamed';
  file.oldPath = file.status === 'renamed' && oldPath ? oldPath : null;
  return file;
}

/** The two paths of a "diff --git a/x b/y" line, as well as they can be told apart. */
function headerPaths(rest: string): [string | null, string | null] {
  const text = rest.trim();
  if (text.startsWith('"')) {
    const end = closingQuote(text);
    if (end !== -1) {
      const first = stripPrefix(unquote(text.slice(0, end + 1)));
      const second = text.slice(end + 1).trim();
      return [cleanPath(first), second ? cleanPath(stripPrefix(unquote(second))) : cleanPath(first)];
    }
  }
  // Unchanged name, the usual case, and the only one where a space in the path is unambiguous.
  const middle = (text.length - 1) / 2;
  if (
    Number.isInteger(middle) &&
    text[middle] === ' ' &&
    text.startsWith('a/') &&
    text.slice(2, middle) === text.slice(middle + 3) &&
    text.startsWith('b/', middle + 1)
  ) {
    const same = cleanPath(text.slice(2, middle));
    return [same, same];
  }
  const split = text.indexOf(' b/');
  if (text.startsWith('a/') && split !== -1) {
    return [cleanPath(text.slice(2, split)), cleanPath(stripPrefix(unquote(text.slice(split + 1))))];
  }
  const whole = cleanPath(text);
  return [whole, whole];
}

/** The path on a "--- " or "+++ " line. Null means /dev/null: the file does not exist on that side. */
function sidePath(rest: string): string | null | undefined {
  const tab = rest.indexOf('\t');
  const token = unquote((tab === -1 ? rest : rest.slice(0, tab)).trim());
  if (token === '/dev/null') return null;
  return cleanPath(stripPrefix(token)) ?? undefined;
}

function stripPrefix(path: string): string {
  return /^[ab]\//.test(path) ? path.slice(2) : path;
}

function cleanPath(path: string): string | null {
  // Control characters have no place in a path that will be shown to people and to a model.
  let clean = '';
  for (const ch of unquote(path.trim()).slice(0, MAX_PATH_CHARS * 2)) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 32 && code !== 127) clean += ch;
  }
  clean = clean.slice(0, MAX_PATH_CHARS);
  return clean === '' ? null : clean;
}

function closingQuote(text: string): number {
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '"') return i;
  }
  return -1;
}

const ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };

/** Undoes git's C-style quoting of unusual paths ("caf\303\251.txt"). Leaves anything else alone. */
function unquote(token: string): string {
  if (token.length < 2 || !token.startsWith('"') || !token.endsWith('"')) return token;
  const body = token.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    if (ch !== '\\') {
      bytes.push(...encoder.encode(ch));
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    const next = body[i + 1] ?? '';
    bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    i += 1;
  }
  return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
}
