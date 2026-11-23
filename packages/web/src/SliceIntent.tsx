import type { IntentBlock } from '@rangefinder-dev/core/model';
import { type ReactNode, useId, useState } from 'react';
import { LinkedText } from './LinkedText';

/** Past either of these, the intent is shown in part until someone asks for all of it. */
const SHORT_LINES = 12;
const SHORT_CHARS = 1200;
const ELLIPSIS = '…';

type ListBlock = Extract<IntentBlock, { type: 'list' }>;
type ListItem = ListBlock['items'][number];

/**
 * What the slice is for, with the headings, lists and code its author gave it. Every word is put on
 * the page as text: nothing here can make an image or markup out of what a ticket says. An https
 * address in the words is a link that shows that address and nothing else; code is left exactly as it is.
 */
export function SliceIntent({ intent, blocks }: { intent: string; blocks: IntentBlock[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  // A tracker with no structure to give sends none: then the plain words stand in.
  const all = blocks.length > 0 ? blocks : paragraphs(intent);
  if (all.length === 0) return <p className="muted">No intent recorded</p>;

  const long = sizeOf(all).lines > SHORT_LINES || sizeOf(all).chars > SHORT_CHARS;
  const shown = long && !open ? clip(all) : all;

  return (
    <>
      <div className="intent" id={id}>
        <Blocks blocks={shown} />
      </div>
      {long && (
        <p>
          <button
            type="button"
            className="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Show less of the intent' : 'Show all of the intent'}
          </button>
        </p>
      )}
    </>
  );
}

function Blocks({ blocks }: { blocks: IntentBlock[] }) {
  // The page's own "Intent" is an h2. Each heading here sits one below the heading it falls under,
  // so the order never skips a level whatever levels the ticket used, and never goes past h6.
  const above: number[] = [];
  const out: ReactNode[] = [];
  for (const [index, block] of blocks.entries()) {
    const key = `block-${index}`;
    switch (block.type) {
      case 'heading': {
        while (above.length > 0 && (above.at(-1) ?? 0) >= block.level) above.pop();
        above.push(block.level);
        const Heading = (['h3', 'h4', 'h5', 'h6'] as const)[Math.min(above.length, 4) - 1] ?? 'h6';
        out.push(
          <Heading key={key}>
            <LinkedText text={block.text} />
          </Heading>,
        );
        break;
      }
      case 'paragraph':
        out.push(
          <p key={key} className="intent-text">
            <LinkedText text={block.text} />
          </p>,
        );
        break;
      case 'list':
        out.push(<List key={key} ordered={block.ordered} items={nest(block.items)} />);
        break;
      case 'code':
        out.push(
          <pre key={key} className="intent-code">
            <code>{block.text}</code>
          </pre>,
        );
        break;
      case 'quote':
        out.push(
          <blockquote key={key} className="intent-quote">
            <p className="intent-text">
              <LinkedText text={block.text} />
            </p>
          </blockquote>,
        );
        break;
      case 'rule':
        out.push(<hr key={key} />);
        break;
    }
  }
  return <>{out}</>;
}

interface Nested {
  id: string;
  text: string;
  children: Nested[];
}

/**
 * The flat items as a tree. An item goes under the nearest item above it that sits less far in; a
 * depth that jumps, or a list that starts deep, is taken one step at a time.
 */
function nest(items: readonly ListItem[]): Nested[] {
  const top: Nested[] = [];
  const path: Nested[] = [];
  for (const [index, item] of items.entries()) {
    const depth = Math.max(0, Math.min(item.depth, path.length));
    path.length = depth;
    const node: Nested = { id: `item-${index}`, text: item.text, children: [] };
    (path.at(-1)?.children ?? top).push(node);
    path.push(node);
  }
  return top;
}

function List({ ordered, items }: { ordered: boolean; items: Nested[] }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag className="intent-list">
      {items.map((item) => (
        <li key={item.id} className="intent-text">
          <LinkedText text={item.text} />
          {item.children.length > 0 && <List ordered={ordered} items={item.children} />}
        </li>
      ))}
    </Tag>
  );
}

/** Plain text as paragraphs: a blank line is the only structure it has. */
function paragraphs(intent: string): IntentBlock[] {
  return intent
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .map((text) => ({ type: 'paragraph', text }));
}

const linesIn = (text: string): number => text.split('\n').length;

function sizeOf(blocks: readonly IntentBlock[]): { lines: number; chars: number } {
  let lines = 0;
  let chars = 0;
  for (const block of blocks) {
    if (block.type === 'rule') lines += 1;
    else if (block.type === 'list') {
      for (const item of block.items) {
        lines += linesIn(item.text);
        chars += item.text.length;
      }
    } else {
      lines += linesIn(block.text);
      chars += block.text.length;
    }
  }
  return { lines, chars };
}

/** The first part of a long intent: whole blocks while they fit, then as much of the next as does. */
function clip(blocks: readonly IntentBlock[]): IntentBlock[] {
  const kept: IntentBlock[] = [];
  let lines = SHORT_LINES;
  let chars = SHORT_CHARS;
  /** As much of the text as is left to show, and whether that was all of it. */
  const take = (text: string): string => {
    const own = text.split('\n');
    let part = own.slice(0, lines).join('\n');
    let whole = own.length <= lines;
    if (part.length > chars) {
      part = part.slice(0, chars);
      // Half of a pair: the character it began is dropped whole.
      if (/[\ud800-\udbff]$/.test(part)) part = part.slice(0, -1);
      whole = false;
    }
    lines -= linesIn(part);
    chars -= part.length;
    return whole ? part : `${part.trimEnd()}${ELLIPSIS}`;
  };

  for (const block of blocks) {
    if (lines <= 0 || chars <= 0) break;
    if (block.type === 'rule') {
      kept.push(block);
      lines -= 1;
    } else if (block.type === 'list') {
      const items: ListItem[] = [];
      for (const item of block.items) {
        if (lines <= 0 || chars <= 0) break;
        items.push({ ...item, text: take(item.text) });
      }
      kept.push({ ...block, items });
    } else {
      kept.push({ ...block, text: take(block.text) });
    }
  }
  // A heading or a rule with nothing under it says nothing: the cut comes before it.
  while (kept.length > 1 && (kept.at(-1)?.type === 'heading' || kept.at(-1)?.type === 'rule')) kept.pop();
  return kept;
}
