/**
 * A unified diff of two texts, made here because Azure DevOps has no endpoint that gives one: it gives the
 * two versions of a file, and this says what changed between them. Pure, and bounded: where the part that
 * changed is too large to compare line by line, it is shown as every old line removed and every new line added.
 */

export interface UnifiedDiff {
  /** The hunks, from the first "@@" line on. Empty when the two texts have the same lines. */
  text: string;
  additions: number;
  deletions: number;
}

/** The most cells of the comparison table: beyond it the changed part is shown as a whole replacement. */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

type Op = { kind: ' ' | '-' | '+'; line: string };

const linesOf = (text: string): string[] => {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
};

function script(before: string[], after: string[]): Op[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let endB = before.length;
  let endA = after.length;
  while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
    endB -= 1;
    endA -= 1;
  }
  const ops: Op[] = before.slice(0, start).map((line) => ({ kind: ' ', line }));
  const a = before.slice(start, endB);
  const b = after.slice(start, endA);
  if (a.length > 0 && b.length > 0 && a.length * b.length <= MAX_CELLS) {
    // Longest common subsequence, by rows of lengths from the end.
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i * width + j] =
          a[i] === b[j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ kind: ' ', line: a[i] ?? '' });
        i += 1;
        j += 1;
      } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
        ops.push({ kind: '-', line: a[i] ?? '' });
        i += 1;
      } else {
        ops.push({ kind: '+', line: b[j] ?? '' });
        j += 1;
      }
    }
    for (; i < a.length; i += 1) ops.push({ kind: '-', line: a[i] ?? '' });
    for (; j < b.length; j += 1) ops.push({ kind: '+', line: b[j] ?? '' });
  } else {
    for (const line of a) ops.push({ kind: '-', line });
    for (const line of b) ops.push({ kind: '+', line });
  }
  for (const line of before.slice(endB)) ops.push({ kind: ' ', line });
  return ops;
}

export function unifiedDiff(before: string, after: string): UnifiedDiff {
  const ops = script(linesOf(before), linesOf(after));
  const changed: number[] = [];
  ops.forEach((op, index) => {
    if (op.kind !== ' ') changed.push(index);
  });
  const additions = ops.filter((op) => op.kind === '+').length;
  const deletions = ops.filter((op) => op.kind === '-').length;
  if (changed.length === 0) return { text: '', additions: 0, deletions: 0 };

  // Each change, with CONTEXT lines either side; changes whose contexts meet share a hunk.
  const ranges: Array<[number, number]> = [];
  for (const at of changed) {
    const from = Math.max(0, at - CONTEXT);
    const to = Math.min(ops.length, at + CONTEXT + 1);
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  // The line each op is at, in the old and the new text.
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let o = 1;
  let n = 1;
  for (const op of ops) {
    oldAt.push(o);
    newAt.push(n);
    if (op.kind !== '+') o += 1;
    if (op.kind !== '-') n += 1;
  }
  const out: string[] = [];
  for (const [from, to] of ranges) {
    const slice = ops.slice(from, to);
    const oldCount = slice.filter((op) => op.kind !== '+').length;
    const newCount = slice.filter((op) => op.kind !== '-').length;
    // As git writes them: a text with no lines on a side starts at 0.
    const oldStart = oldCount === 0 ? Math.max(0, (oldAt[from] ?? 1) - 1) : (oldAt[from] ?? 1);
    const newStart = newCount === 0 ? Math.max(0, (newAt[from] ?? 1) - 1) : (newAt[from] ?? 1);
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) out.push(`${op.kind}${op.line}`);
  }
  return { text: out.join('\n'), additions, deletions };
}
