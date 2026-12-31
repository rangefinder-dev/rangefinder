import MarkdownIt from 'markdown-it';
import { escapeHtml, slugify } from './util.mjs';

/**
 * Markdown to HTML for the docs and the pages. Raw HTML in the source is shown as text, not
 * passed on, so a doc cannot put script into the site. Links go through env.rewrite(href), which
 * returns the address to use; headings get ids and are collected for the "On this page" list and
 * the search; each table sits in a region that scrolls and can be reached by keyboard.
 */
export function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

  const defaultLinkOpen =
    md.renderer.rules.link_open ?? ((tokens, i, options, _env, self) => self.renderToken(tokens, i, options));
  md.renderer.rules.link_open = (tokens, i, options, env, self) => {
    const token = tokens[i];
    const href = token.attrGet('href') ?? '';
    const rewritten = env.rewrite ? env.rewrite(href) : href;
    if (rewritten === null) {
      // The address would be dead (a private repository): keep the words, drop the link.
      token.tag = 'span';
      token.attrs = [];
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].type === 'link_close' && tokens[j].level === token.level) {
          tokens[j].tag = 'span';
          break;
        }
      }
      return defaultLinkOpen(tokens, i, options, env, self);
    }
    token.attrSet('href', rewritten);
    if (/^https?:\/\//.test(rewritten) && !rewritten.startsWith(env.siteOrigin ?? '\u0000')) {
      token.attrSet('rel', 'noopener');
    }
    return defaultLinkOpen(tokens, i, options, env, self);
  };

  md.renderer.rules.table_open = () =>
    '<div class="table-wrap" role="region" aria-label="Table" tabindex="0"><table>';
  md.renderer.rules.table_close = () => '</table></div>';

  md.renderer.rules.fence = (tokens, i) => {
    const token = tokens[i];
    const lang = token.info.trim().split(/\s+/)[0] ?? '';
    const label = lang || 'text';
    return (
      `<div class="code" data-lang="${escapeHtml(label)}">` +
      `<div class="code-bar"><span class="code-lang">${escapeHtml(label)}</span>` +
      `<button type="button" class="code-copy" data-copy>Copy</button></div>` +
      `<pre tabindex="0"><code>${escapeHtml(token.content)}</code></pre></div>\n`
    );
  };

  md.renderer.rules.heading_open = (tokens, i, options, env, self) => {
    const token = tokens[i];
    const inline = tokens[i + 1];
    const text = inline.children?.map((c) => c.content).join('') ?? inline.content;
    const level = Number(token.tag.slice(1));
    env.usedIds = env.usedIds ?? new Set();
    const used = env.usedIds;
    let id = slugify(text);
    for (let n = 2; used.has(id); n += 1) id = `${slugify(text)}-${n}`;
    used.add(id);
    token.attrSet('id', id);
    env.headings = env.headings ?? [];
    env.headings.push({ level, id, text });
    return self.renderToken(tokens, i, options);
  };
  return md;
}

/** The plain text of a rendered document: for the search index and the one-line summary. */
export function plainText(tokens) {
  const parts = [];
  for (const t of tokens) {
    if (t.type === 'inline')
      parts.push(
        t.children.map((c) => (c.type === 'code_inline' || c.type === 'text' ? c.content : ' ')).join(''),
      );
    else if (t.type === 'fence' || t.type === 'code_block') parts.push(t.content);
  }
  return parts.join('\n');
}
