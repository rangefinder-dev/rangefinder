/**
 * Jira descriptions arrive in Atlassian Document Format. We only need the words, line by line.
 * Anything unexpected yields nothing instead of throwing: a strange description must not hide a slice.
 */

type Node = { type?: unknown; text?: unknown; content?: unknown; attrs?: Record<string, unknown> };

const BLOCKS = new Set([
  'paragraph',
  'heading',
  'codeBlock',
  'blockquote',
  'rule',
  'tableCell',
  'tableHeader',
  'panel',
]);

export function adfToText(value: unknown): string {
  if (typeof value === 'string') return tidy(value);
  if (!value || typeof value !== 'object') return '';
  const lines: string[] = [];
  let current = '';
  const flush = () => {
    lines.push(current);
    current = '';
  };

  const walk = (node: Node): void => {
    const children = Array.isArray(node.content) ? (node.content as Node[]) : [];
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
      default:
        for (const child of children) walk(child);
        if (typeof node.type === 'string' && BLOCKS.has(node.type) && current !== '') flush();
    }
  };

  walk(value as Node);
  if (current !== '') flush();
  return tidy(lines.join('\n'));
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}
