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
  return tidy(adfToExactText(value));
}

/**
 * The same words with nothing tidied away: every line as it is stored, blank lines and the spaces at
 * the ends of lines included. For text we wrote ourselves and must hand back as it was given.
 */
export function adfToExactText(value: unknown): string {
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n');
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
  return lines.join('\n');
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

export interface AdfText {
  type: 'text';
  text: string;
}
export interface AdfParagraph {
  type: 'paragraph';
  content: AdfText[];
}
export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfParagraph[];
}

/**
 * Plain text as a document: one paragraph per line, an empty paragraph for an empty line.
 *
 * Only paragraphs of unmarked text are ever produced. A link, a mention or any other markup is a
 * different kind of node, and there is no code here that makes one, so whatever the text says
 * ("@someone", "[a](b)", JSON that looks like a node) it reaches Jira as those characters and no more.
 */
export function textToAdf(text: string): AdfDoc {
  const lines = text === '' ? [] : text.split('\n');
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({
      type: 'paragraph',
      // Jira refuses a text node with no text, so an empty line is a paragraph with nothing in it.
      content: line === '' ? [] : [{ type: 'text', text: line }],
    })),
  };
}
