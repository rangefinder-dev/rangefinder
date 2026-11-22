/**
 * Jira descriptions arrive in Atlassian Document Format. We only need the words, line by line.
 * Anything unexpected yields nothing instead of throwing: a strange description must not hide a slice.
 */

type Node = { type?: unknown; text?: unknown; content?: unknown; attrs?: Record<string, unknown> };

/** Nodes that sit inside a line. Everything else that has children is treated as its own block. */
const INLINE_CONTAINERS = new Set(['doc', 'listItem', 'bulletList', 'orderedList', 'table', 'tableRow']);
/** Deeper than any real description; beyond it the rest is ignored. */
const MAX_DEPTH = 100;

export function adfToText(value: unknown): string {
  if (typeof value === 'string') return tidy(value);
  if (!isNode(value)) return '';
  const lines: string[] = [];
  let current = '';
  const flush = () => {
    lines.push(current);
    current = '';
  };

  const walk = (node: Node, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    switch (node.type) {
      case 'text':
        if (typeof node.text === 'string') current += node.text;
        return;
      case 'hardBreak':
        flush();
        return;
      case 'mention':
      case 'emoji':
      case 'status':
        current += str(node.attrs?.text) || str(node.attrs?.shortName);
        return;
      case 'inlineCard':
        current += str(node.attrs?.url);
        return;
      case 'rule':
        if (current !== '') flush();
        lines.push('');
        return;
    }
    const children = Array.isArray(node.content) ? node.content.filter(isNode) : [];
    const isBlock = typeof node.type !== 'string' || !INLINE_CONTAINERS.has(node.type);
    if (isBlock && current !== '') flush();
    for (const child of children) walk(child, depth + 1);
    if (!isBlock) return;
    if (current !== '') flush();
    // An empty paragraph is how people leave a gap between sections.
    else if (node.type === 'paragraph' && children.length === 0) lines.push('');
  };

  walk(value, 0);
  if (current !== '') flush();
  return tidy(lines.join('\n'));
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
