import type { IntentBlock } from '@rangefinder-dev/core';
import { adfToBlocks } from './adf-blocks.js';
import { splitDescription } from './examples.js';

/**
 * The intent of a slice as blocks: the description's blocks up to where its examples begin.
 *
 * The examples have a section of their own on the page, so they are not shown twice. Where they
 * begin is decided by the same reader that finds the examples, over the same words, so the two
 * cannot disagree about what an example is. The `intent` text is not made from these blocks and is
 * not changed by them.
 */
export function intentBlocksOf(sliceKey: string, description: unknown): IntentBlock[] {
  const blocks = adfToBlocks(description);
  const lines = blocks.map(linesOf);
  const total = lines.reduce((sum, own) => sum + own.length, 0);
  const keep = splitDescription(sliceKey, lines.flat().join('\n')).intentLineCount;
  if (keep >= total) return blocks;

  const kept: IntentBlock[] = [];
  let left = keep;
  for (const [index, block] of blocks.entries()) {
    const size = lines[index]?.length ?? 0;
    if (size <= left) {
      kept.push(block);
      left -= size;
      continue;
    }
    // The example starts part of the way through this block: what is above it is still intent.
    const part = firstLines(block, left);
    if (part) kept.push(part);
    break;
  }
  // A heading or a rule left at the end introduced the examples, and now introduces nothing.
  while (kept.at(-1)?.type === 'heading' || kept.at(-1)?.type === 'rule') kept.pop();
  return kept;
}

/** A block as the lines the examples reader sees. A rule is a blank line: it ends an example. */
function linesOf(block: IntentBlock): string[] {
  if (block.type === 'rule') return [''];
  if (block.type === 'list') return block.items.flatMap((item) => item.text.split('\n'));
  return block.text.split('\n');
}

function firstLines(block: IntentBlock, count: number): IntentBlock | null {
  if (count <= 0 || block.type === 'rule') return null;
  if (block.type === 'list') {
    const items: typeof block.items = [];
    let left = count;
    for (const item of block.items) {
      if (left <= 0) break;
      const own = item.text.split('\n');
      const text = own.slice(0, left).join('\n').trimEnd();
      if (text !== '') items.push({ ...item, text });
      left -= own.length;
    }
    return items.length > 0 ? { ...block, items } : null;
  }
  const text = block.text.split('\n').slice(0, count).join('\n').trimEnd();
  return text.trim() === '' ? null : { ...block, text };
}
