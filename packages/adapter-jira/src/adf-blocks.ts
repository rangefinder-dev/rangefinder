import {
  type IntentBlock,
  isLinkUrl,
  MAX_INTENT_BLOCK_TEXT,
  MAX_INTENT_BLOCKS,
  MAX_INTENT_BLOCKS_TEXT,
  MAX_INTENT_ITEM_TEXT,
  MAX_INTENT_LIST_DEPTH,
  MAX_INTENT_LIST_ITEMS,
} from '@rangefinder-dev/core';

/**
 * A Jira description (Atlassian Document Format) as a short list of plain blocks, so that a page can
 * show the headings, lists and code its author wrote instead of one run of words.
 *
 * Only text comes through. There is no code here that makes a link, an image or a mark, so a
 * description cannot put one on a page whatever it holds. Anything unexpected is passed over or read
 * for its words; nothing throws, and every size is bounded: a strange description must not hide a slice.
 *
 * Where a link goes is kept as words too. In a description the address often hides behind a label
 * ("the design doc"), so it is written out after the label; whoever shows the text decides what to
 * make of an address, and a label never stands in for one. Only an address that may be a link
 * (`isLinkUrl`) is written: anything else is left out and the label stays.
 */

type Node = { type?: unknown; text?: unknown; content?: unknown; attrs?: unknown; marks?: unknown };

/** Deeper than any real description; beyond it the rest is ignored. */
const MAX_DEPTH = 100;
/** How many nodes one description may cost to read. Far more than a real one holds. */
const MAX_NODES = 50_000;
/** Text is gathered to a little past what a block may hold, so a cut can be seen and marked. */
const GATHER_CAP = MAX_INTENT_BLOCK_TEXT * 2;
const MAX_CELLS = 100;
/** How many marks on one piece of text are looked at for a link. Real text carries a handful. */
const MAX_MARKS = 20;
const ELLIPSIS = '…';

const LISTS = new Set(['bulletList', 'orderedList', 'taskList', 'decisionList']);

export function adfToBlocks(value: unknown): IntentBlock[] {
  const out = new Blocks();
  if (typeof value === 'string') {
    // Text from a tracker that sends no structure: a blank line is the only shape it has.
    const text = tidy(value.slice(0, MAX_INTENT_BLOCKS_TEXT * 2));
    for (const part of text.split(/\n{2,}/)) {
      if (out.full) break;
      out.text('paragraph', part);
    }
    return out.finish();
  }
  if (!isNode(value)) return [];
  walk(value, 0, out);
  return out.finish();
}

/** The blocks so far, and what is left of every bound. */
class Blocks {
  readonly #blocks: IntentBlock[] = [];
  /** Words met outside any paragraph, waiting to become one. */
  #loose = new Gathered();
  #left = MAX_INTENT_BLOCKS_TEXT;
  nodes = MAX_NODES;
  full = false;

  /** Counts one node against the budget. False when reading should stop. */
  enter(depth: number): boolean {
    if (this.full || depth > MAX_DEPTH) return false;
    this.nodes -= 1;
    return this.nodes >= 0;
  }

  loose(text: string): void {
    this.#loose.add(text);
  }

  /** Turns any waiting words into a paragraph, so they keep their place among the blocks. */
  settle(): void {
    const text = tidy(this.#loose.text);
    this.#loose = new Gathered();
    if (text !== '') this.#push({ type: 'paragraph', text: this.take(text, MAX_INTENT_BLOCK_TEXT) });
  }

  text(type: 'paragraph' | 'code' | 'quote', text: string): void {
    if (text.trim() === '') return;
    this.settle();
    this.#push({ type, text: this.take(text, MAX_INTENT_BLOCK_TEXT) });
  }

  heading(level: number, text: string): void {
    if (text === '') return;
    this.settle();
    this.#push({ type: 'heading', level, text: this.take(text, MAX_INTENT_BLOCK_TEXT) });
  }

  rule(): void {
    this.settle();
    this.#push({ type: 'rule' });
  }

  list(ordered: boolean, items: { text: string; depth: number }[]): void {
    if (items.length === 0) return;
    this.settle();
    this.#push({ type: 'list', ordered, items });
  }

  /**
   * The text cut to `max` and to what is left of the total. One character of the total is always
   * held back, so that the mark saying "there was more" never takes the whole past its bound.
   */
  take(text: string, max: number): string {
    const fitted = cut(text, max);
    const usable = this.#left - 1;
    if (fitted.length <= usable) {
      this.#left -= fitted.length;
      return fitted;
    }
    this.full = true;
    // `fitted` is longer than `usable` here, so this always cuts and always leaves the mark.
    const last = cut(fitted, Math.max(usable, 1));
    this.#left -= last.length;
    return last;
  }

  #push(block: IntentBlock): void {
    if (this.#blocks.length < MAX_INTENT_BLOCKS) {
      this.#blocks.push(block);
      return;
    }
    // One too many: the last place is given to the mark, so a reader can see the list was cut.
    this.#blocks[MAX_INTENT_BLOCKS - 1] = { type: 'paragraph', text: ELLIPSIS };
    this.full = true;
  }

  finish(): IntentBlock[] {
    // Words still waiting are settled even when the walk stopped early.
    const text = tidy(this.#loose.text);
    if (text !== '' && !this.full) this.settle();
    return this.#blocks;
  }
}

/** Text put together piece by piece, never much longer than a block may hold. */
class Gathered {
  text = '';
  add(piece: string): void {
    if (this.text.length > GATHER_CAP) return;
    this.text += piece.length > GATHER_CAP ? piece.slice(0, GATHER_CAP + 1) : piece;
  }
  /** Starts a new line (or a new word, in a table cell) unless one has just been started. */
  separate(separator: string): void {
    if (this.text !== '' && !this.text.endsWith(separator)) this.add(separator);
  }
}

function walk(node: Node, depth: number, out: Blocks): void {
  if (!out.enter(depth)) return;
  switch (node.type) {
    case 'paragraph':
      out.text('paragraph', tidy(textOf(node, depth, out)));
      return;
    case 'heading':
      out.heading(headingLevel(node), oneLine(textOf(node, depth, out)));
      return;
    case 'codeBlock':
      // Indentation is the point of a code block, so only blank lines at its ends are dropped.
      out.text('code', normalise(textOf(node, depth, out)).replace(/^\n+|\s+$/g, ''));
      return;
    case 'blockquote':
      out.text('quote', tidy(textOf(node, depth, out)));
      return;
    case 'rule':
      out.rule();
      return;
    case 'table':
      table(node, depth, out);
      return;
  }
  if (typeof node.type === 'string' && LISTS.has(node.type)) {
    const items: { text: string; depth: number }[] = [];
    listItems(node, depth, 0, items, out);
    out.list(node.type === 'orderedList', items);
    return;
  }

  const inline = inlineText(node);
  if (inline !== null) {
    out.loose(inline);
    return;
  }
  const children = childrenOf(node);
  if (children === null) {
    // A kind we do not know, with nothing inside it: whatever words it carries itself.
    out.loose(ownText(node));
    return;
  }
  // A panel, an expand, a layout, or a kind we do not know: what is inside it, in order.
  out.settle();
  for (const child of children) {
    if (out.full) return;
    walk(child, depth + 1, out);
  }
  out.settle();
}

/**
 * The items of a list and of the lists inside it, flat, each with how far in it sits. A list of
 * another kind nested inside reads as part of the same list: a block has one kind.
 */
function listItems(
  list: Node,
  depth: number,
  level: number,
  items: { text: string; depth: number }[],
  out: Blocks,
): void {
  const add = (gathered: Gathered): void => {
    const text = tidy(gathered.text);
    if (text === '' || out.full) return;
    if (items.length >= MAX_INTENT_LIST_ITEMS) {
      items[MAX_INTENT_LIST_ITEMS - 1] = { text: ELLIPSIS, depth: 0 };
      return;
    }
    items.push({ text: out.take(text, MAX_INTENT_ITEM_TEXT), depth: Math.min(level, MAX_INTENT_LIST_DEPTH) });
  };
  const stopped = (): boolean => out.full || items.at(MAX_INTENT_LIST_ITEMS - 1)?.text === ELLIPSIS;

  for (const item of childrenOf(list) ?? []) {
    if (stopped() || !out.enter(depth + 1)) return;
    if (isList(item)) {
      listItems(item, depth + 1, level + 1, items, out);
      continue;
    }
    let gathered = new Gathered();
    const children = childrenOf(item);
    if (children === null) {
      gathered.add(inlineText(item) ?? ownText(item));
    } else {
      for (const child of children) {
        if (stopped()) return;
        if (isList(child)) {
          // What came before the inner list is the item; the inner list's items follow it.
          add(gathered);
          gathered = new Gathered();
          listItems(child, depth + 2, level + 1, items, out);
        } else {
          gather(child, depth + 2, '\n', gathered, out);
          gathered.separate('\n');
        }
      }
    }
    add(gathered);
  }
}

/** One paragraph per row, the cells joined by a bar: the words survive, the grid does not. */
function table(node: Node, depth: number, out: Blocks): void {
  out.settle();
  for (const row of childrenOf(node) ?? []) {
    if (out.full) return;
    if (row.type !== 'tableRow') {
      walk(row, depth + 1, out);
      continue;
    }
    if (!out.enter(depth + 1)) return;
    const cells: string[] = [];
    for (const cell of (childrenOf(row) ?? []).slice(0, MAX_CELLS)) {
      const gathered = new Gathered();
      gather(cell, depth + 2, ' ', gathered, out);
      cells.push(oneLine(gathered.text));
    }
    // An empty first cell keeps its place, so the columns still line up by their bars.
    if (cells.some((cell) => cell !== '')) out.text('paragraph', cells.join(' | ').trimEnd());
  }
}

function textOf(node: Node, depth: number, out: Blocks): string {
  const gathered = new Gathered();
  for (const child of childrenOf(node) ?? []) gather(child, depth + 1, '\n', gathered, out);
  return gathered.text;
}

/** Every word under a node, in order. Anything with children of its own starts on a new line. */
function gather(node: Node, depth: number, separator: string, into: Gathered, out: Blocks): void {
  if (into.text.length > GATHER_CAP || !out.enter(depth)) return;
  const inline = inlineText(node);
  if (inline !== null) {
    into.add(inline);
    return;
  }
  const children = childrenOf(node);
  if (children === null) {
    into.add(ownText(node));
    return;
  }
  into.separate(separator);
  for (const child of children) gather(child, depth + 1, separator, into, out);
  into.separate(separator);
}

/** The text of a node that sits inside a line, or null when it is not one of those. */
function inlineText(node: Node): string | null {
  const attrs = record(node.attrs);
  switch (node.type) {
    case 'text':
      return str(node.text);
    case 'hardBreak':
      return '\n';
    case 'mention':
    case 'emoji':
    case 'status':
      return str(attrs?.text) || str(attrs?.shortName);
    case 'date':
      return dateText(attrs?.timestamp);
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard': {
      // The address as words: a card has no label to fall back on.
      const url = str(attrs?.url);
      if (isLinkUrl(url)) return url;
      // A plain http address is still where the ticket points: kept as words, never as a link.
      return /^http:\/\/[^\s\p{Cc}]{1,200}$/u.test(url) ? url : '';
    }
    default:
      return null;
  }
}

/** What a childless node of an unknown kind says for itself. Media and the like say nothing. */
function ownText(node: Node): string {
  return str(node.text) || str(record(node.attrs)?.text);
}

/** Jira stores a date as milliseconds in a string. Shown as the day, in UTC, as Jira means it. */
function dateText(timestamp: unknown): string {
  const ms =
    typeof timestamp === 'number' ? timestamp : /^\d{1,15}$/.test(str(timestamp)) ? Number(timestamp) : NaN;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function headingLevel(node: Node): number {
  const level = record(node.attrs)?.level;
  return typeof level === 'number' && Number.isInteger(level) ? Math.min(6, Math.max(1, level)) : 1;
}

/** Cut to `max`, the last place given to an ellipsis, and never through the middle of a character. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let head = text.slice(0, Math.max(0, max - 1));
  const last = head.charCodeAt(head.length - 1);
  // Half of a pair: the character it began is dropped whole.
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}${ELLIPSIS}`;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isList = (node: Node): boolean => typeof node.type === 'string' && LISTS.has(node.type);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const record = (value: unknown): Record<string, unknown> | undefined =>
  isNode(value) ? (value as Record<string, unknown>) : undefined;
/** The node's children that are nodes, or null when it has no list of children at all. */
const childrenOf = (node: Node): Node[] | null =>
  Array.isArray(node.content) ? withAddresses(node.content.filter(isNode)) : null;

/** Where a piece of text links to, when that is an address that may be a link. Otherwise null. */
function linkOf(node: Node): string | null {
  if (node.type !== 'text' || !Array.isArray(node.marks)) return null;
  for (const mark of node.marks.slice(0, MAX_MARKS)) {
    const fields = record(mark);
    if (fields?.type !== 'link') continue;
    const href = str(record(fields.attrs)?.href);
    if (isLinkUrl(href)) return href;
  }
  return null;
}

/**
 * The same children, with the address of each link written after its label: `label (address)`.
 *
 * One link is often several pieces of text (part of it bold, say), each carrying the same mark, so
 * the address goes once after the last piece. When the label already holds the address it is not
 * said twice. What comes back is plain text with no marks; nothing given in is changed.
 */
function withAddresses(children: Node[]): Node[] {
  if (!children.some((child) => Array.isArray(child.marks))) return children;
  const hrefs = children.map(linkOf);
  const out = children.slice();
  let at = 0;
  while (at < out.length) {
    const href = hrefs[at];
    if (href === null || href === undefined) {
      at += 1;
      continue;
    }
    let last = at;
    let label = str(out[at]?.text);
    while (hrefs[last + 1] === href) {
      last += 1;
      // Only whether the label holds the address matters, so it need not grow without end.
      if (label.length <= href.length * 2) label += str(out[last]?.text);
    }
    if (!label.includes(href)) {
      const text = str(out[last]?.text);
      const words = text.trimEnd();
      // The address goes before any space that ended the label, so the sentence reads on after it.
      const joined = label.trim() === '' ? href : `${words} (${href})`;
      out[last] = { type: 'text', text: `${joined}${text.slice(words.length)}` };
    }
    at = last + 1;
  }
  return out;
}

const normalise = (text: string): string => text.replace(/\r\n?/g, '\n');
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
function tidy(text: string): string {
  return normalise(text)
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
