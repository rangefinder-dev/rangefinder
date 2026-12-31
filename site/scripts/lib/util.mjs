import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function slugify(text) {
  return (
    text
      .toLowerCase()
      .replace(/<[^>]*>/g, '')
      .replace(/&[a-z]+;/g, '')
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s/g, '-') || 'section'
  );
}

export function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** "---\nkey: value\n---\nbody" into { data, body }. Values are plain strings; a list is "a, b". */
export function frontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0)
      data[line.slice(0, i).trim()] = line
        .slice(i + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1');
  }
  return { data, body: text.slice(m[0].length) };
}

/** Replaces {{name}} and the other names the config gives. An unknown {{x}} is an error, so a typo shows. */
export function fill(text, values, where) {
  return text.replace(/\{\{([a-zA-Z]+)\}\}/g, (all, key) => {
    if (!(key in values)) throw new Error(`${where}: unknown placeholder ${all}`);
    return values[key];
  });
}

/**
 * An address in the project's repository on GitHub, or null while the repository is not public
 * (config.repo.public), because every such address would answer 404. kind is "root", "edit", "blob" or "tree".
 */
export function repoUrl(config, kind, path = '') {
  const { owner, name, branch, public: isPublic } = config.repo;
  if (isPublic !== true) return null;
  const root = `https://github.com/${owner}/${name}`;
  return kind === 'root' ? root : `${root}/${kind}/${branch}/${path}`;
}
