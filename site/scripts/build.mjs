import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import defaultConfig from '../site.config.mjs';
import { buildDocs, DOWNLOADS, downloadsNav, navHtml } from './lib/docs.mjs';
import { CAPABILITIES, homeBody, umbrellaHome } from './lib/home.mjs';
import { figure, shell } from './lib/layout.mjs';
import { createMarkdown } from './lib/markdown.mjs';
import { escapeHtml, fill, frontMatter, repoUrl, slugify, write } from './lib/util.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const siteRoot = join(here, '..');

/**
 * Builds the site to `out` (default site/dist): static files only, no server at run time.
 * Everything is read from the repository: the docs/ folder, site/content, site/public and
 * the screenshots. Returns what it wrote, for the tests.
 */
export function build({
  out = join(siteRoot, 'dist'),
  repoRoot = join(siteRoot, '..'),
  base: baseOption,
  config = defaultConfig,
} = {}) {
  // `root` is where the umbrella site is served from; `base` is where the product's pages are.
  const root = (baseOption ?? process.env.SITE_BASE ?? config.base).replace(/\/?$/, '/');
  const base = `${root}${config.productPath}/`;
  const version = config.docsVersions[0].id;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const warnings = [];

  const shots = JSON.parse(readFileSync(join(siteRoot, 'shots.json'), 'utf8'));
  for (const [name, shot] of Object.entries(shots)) {
    if (!shot.alt || !shot.caption) throw new Error(`shots.json: "${name}" needs alt and caption`);
    for (const scheme of ['light', 'dark']) {
      if (!existsSync(join(siteRoot, 'public/shots', `${name}.${scheme}.png`)))
        throw new Error(
          `screenshot missing: public/shots/${name}.${scheme}.png (run pnpm --filter site screenshots)`,
        );
    }
  }

  const nav = [
    { id: 'features', label: 'What it does', href: 'features/' },
    { id: 'docs', label: 'Docs', href: `docs/${version}/guide/` },
    { id: 'status', label: 'Status and limits', href: 'status/' },
    { id: 'book', label: 'The book', href: 'book/' },
  ];
  const umbrellaNav = [
    { id: 'home', label: 'Home', href: '' },
    { id: 'products', label: 'Products', href: '#products' },
    { id: 'writing', label: 'Writing', href: '#writing' },
    { id: 'book', label: 'The book', href: '#book' },
  ];
  const site = { config, root, base, nav, umbrellaNav, shots };

  // Static files.
  cpSync(join(siteRoot, 'public'), out, { recursive: true });
  const fonts = join(out, 'fonts');
  mkdirSync(fonts, { recursive: true });
  const nm = (p) => join(siteRoot, 'node_modules', p);
  cpSync(
    nm('@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2'),
    join(fonts, 'schibsted-grotesk.woff2'),
  );
  for (const w of [400, 500, 600])
    cpSync(
      nm(`@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-${w}-normal.woff2`),
      join(fonts, `ibm-plex-sans-${w}.woff2`),
    );
  cpSync(
    nm('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2'),
    join(fonts, 'ibm-plex-mono-400.woff2'),
  );

  const docsBuilt = buildDocs({ repoRoot, config, base, version });
  const putP = (rel, html) => put(`${config.productPath}/${rel}`, html);
  warnings.push(...docsBuilt.warnings);
  const searchEntries = [];
  const written = [];
  const put = (rel, html) => {
    // The canonical address is built from the umbrella's domain; a page with no canonical (404) has the marker dropped.
    const canonical = `https://${config.umbrella.domain}${root}${rel.replace(/index\.html$/, '')}`;
    write(
      join(out, rel),
      html
        .replace('@@CANONICAL@@', `<link rel="canonical" href="${canonical}">`)
        .replace(/\n?@@CANONICAL@@/, ''),
    );
    written.push(rel);
  };

  const values = {
    name: config.name,
    command: config.command,
    book: config.book.title,
    nameStory: config.nameStory,
  };

  /** Rewrites the site's own link forms: doc:slug#frag, and absolute site paths get the base. */
  const rewritePage = (href, where) => {
    if (href.startsWith('doc:')) {
      const [slug, frag] = href.slice(4).split('#');
      if (!docsBuilt.bySlug.has(slug)) throw new Error(`${where}: doc:${slug} is not in docs/`);
      return docsBuilt.docUrl(slug) + (frag ? `#${frag}` : '');
    }
    if (href.startsWith('/')) return base + href.slice(1);
    return href;
  };

  /** Markdown of a content page to html, with [[shot name]] lines turned into figures. */
  const renderPage = (source, where) => {
    const md = createMarkdown();
    const env = { rewrite: (h) => rewritePage(h, where) };
    const text = fill(source, values, where);
    const tokens = md.parse(text, env);
    let html = md.renderer.render(tokens, md.options, env);
    html = html.replace(/<p>\[\[shot ([a-z0-9-]+)\]\]<\/p>/g, (_, n) => figure(site, n));
    return { html, tokens, env };
  };

  const indexTokens = (url, pageTitle, tokens, boost = '') => {
    let section = { id: '', heading: '', text: [] };
    const sections = [];
    const flush = () => {
      if (section.text.join(' ').trim() || section.heading) sections.push(section);
    };
    const ids = new Map();
    for (let i = 0; i < tokens.length; i += 1) {
      const t = tokens[i];
      if (t.type === 'heading_open' && (t.tag === 'h2' || t.tag === 'h3')) {
        flush();
        const text = tokens[i + 1].children.map((c) => c.content).join('');
        let id = slugify(text);
        const n = (ids.get(id) ?? 0) + 1;
        ids.set(id, n);
        if (n > 1) id = `${id}-${n}`;
        section = { id, heading: text, text: [] };
      } else if (t.type === 'inline' && tokens[i - 1]?.type !== 'heading_open') {
        section.text.push(
          t.children.map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : ' ')).join(''),
        );
      } else if (t.type === 'fence') {
        section.text.push(t.content);
      }
    }
    flush();
    for (const s of sections) {
      const body = s.text.join(' ').replace(/\s+/g, ' ').trim();
      const words = new Set(
        `${pageTitle} ${s.heading} ${body} ${boost}`.toLowerCase().match(/[a-z0-9][a-z0-9_.-]{2,}/g) ?? [],
      );
      for (const w of [...words]) {
        const trimmed = w.replace(/[.-]+$/, '');
        if (trimmed !== w) {
          words.delete(w);
          words.add(trimmed);
        }
      }
      searchEntries.push({
        u: url + (s.id ? `#${s.id}` : ''),
        t: pageTitle,
        h: s.heading,
        s: body.slice(0, 150),
        w: [...words].filter((w) => w.length >= 3).join(' '),
      });
    }
  };

  // Home.
  put(
    'index.html',
    shell(site, { home: true, umbrella: true, section: 'home', bodyClass: 'home' }, umbrellaHome(site)),
  );
  putP('index.html', shell(site, { home: true, section: 'home', bodyClass: 'home' }, homeBody(site)));

  // Content pages: status, book, features (each), the features index.
  const readContent = (dir) =>
    readdirSync(join(siteRoot, 'content', dir))
      .filter((f) => f.endsWith('.md'))
      .sort();

  const plainPages = [
    ['status', 'status'],
    ['book', 'book'],
  ];
  for (const [file, id] of plainPages) {
    const { data, body } = frontMatter(readFileSync(join(siteRoot, 'content', `${file}.md`), 'utf8'));
    const where = `content/${file}.md`;
    const { html, tokens } = renderPage(body, where);
    const title = fill(data.title, values, where);
    const content = `<article class="page prose"><h1>${escapeHtml(title)}</h1><p class="lede">${escapeHtml(fill(data.summary ?? '', values, where))}</p>${html}</article>`;
    putP(`${id}/index.html`, shell(site, { title, description: data.summary, section: id }, content));
    indexTokens(`${base}${id}/`, title, tokens);
  }

  const featurePages = new Map();
  for (const file of readContent('features')) {
    const id = file.replace(/\.md$/, '');
    const { data, body } = frontMatter(readFileSync(join(siteRoot, 'content/features', file), 'utf8'));
    featurePages.set(id, { id, data, body, file });
  }
  for (const [id] of CAPABILITIES) {
    if (!featurePages.has(id))
      throw new Error(`content/features/${id}.md is missing (listed in lib/home.mjs)`);
  }
  const order = ['model', ...CAPABILITIES.map(([id]) => id)];
  for (const [id, page] of featurePages) {
    if (!order.includes(id)) throw new Error(`content/features/${id}.md is not in the list in lib/home.mjs`);
    const where = `content/features/${page.file}`;
    const { html, tokens } = renderPage(page.body, where);
    const title = fill(page.data.title, values, where);
    const summary = fill(page.data.summary, values, where);
    const i = order.indexOf(id);
    const link = (j, label) => {
      const other = j >= 0 && j < order.length ? featurePages.get(order[j]) : null;
      return other
        ? `<a href="${base}features/${order[j]}/"><span class="pn-label">${label}</span><span>${escapeHtml(fill(other.data.title, values, where))}</span></a>`
        : '<span></span>';
    };
    const edit = repoUrl(config, 'edit', `site/content/features/${page.file}`);
    const content = `<article class="page prose feature">
<p class="crumb"><a href="${base}features/">What it does</a></p>
<h1>${escapeHtml(title)}</h1>
<p class="lede">${escapeHtml(summary)}</p>
${html}
<aside class="status-note" aria-label="Status of this part">
<p><strong>Status.</strong> Tested against stand-ins for the systems it reads and writes, not against the real services. See <a href="${base}status/">status and limits</a>.</p>
</aside>
<nav class="prevnext" aria-label="More pages">${link(i - 1, 'Before')}${link(i + 1, 'Next')}</nav>
${edit ? `<p class="edit"><a href="${edit}">Edit this page on GitHub</a></p>` : ''}
</article>`;
    putP(
      `features/${id}/index.html`,
      shell(site, { title, description: summary, section: 'features' }, content),
    );
    indexTokens(`${base}features/${id}/`, title, tokens);
  }

  const cap = new Map(CAPABILITIES.map(([id, t, d]) => [id, { t, d }]));
  const list = (ids) =>
    `<ul class="ledger">${ids
      .map(
        (id) =>
          `<li><a href="${base}features/${id}/"><span class="l-name">${escapeHtml(cap.get(id).t)}</span><span class="l-desc">${escapeHtml(cap.get(id).d)}</span></a></li>`,
      )
      .join('')}</ul>`;
  const featuresBody = `<article class="page prose wide"><h1>What ${escapeHtml(config.name)} does</h1>
<p class="lede">One page for each part. Start with the model if the words feature, slice and task are new to you.</p>
<p><a href="${base}features/model/">The model: feature, slice, task</a></p>
<h2 id="see">See the work</h2>${list(['board', 'upstream', 'roadmap-reporting', 'audit'])}
<h2 id="plan">Plan, build and review</h2>${list(['plan', 'handoff', 'review', 'gates', 'specify-learn-operate'])}
<h2 id="release">Release</h2>${list(['releases', 'flags'])}
<h2 id="run">Set it up and run it</h2>${list(['settings-wizard', 'setup-check', 'backends', 'multi-tenant', 'signup', 'security'])}
</article>`;
  putP('features/index.html', shell(site, { title: 'What it does', section: 'features' }, featuresBody));

  // Docs.
  const docsLanding = () => {
    const groups = docsBuilt.groups
      .map(
        (g) =>
          `<section><h2 id="${slugify(g.title)}">${escapeHtml(g.title)}</h2><ul class="doclist">${g.docs
            .map(
              (d) =>
                `<li><a href="${d.url}">${escapeHtml(d.title)}</a><span>${escapeHtml(d.summary.slice(0, 140))}${d.summary.length > 140 ? '...' : ''}</span></li>`,
            )
            .join('')}</ul></section>`,
      )
      .join('')
      .concat(
        `<section><h2 id="downloads">Downloads</h2><ul class="doclist">${DOWNLOADS.map(
          (d) =>
            `<li><a href="${base}${d.path}">${escapeHtml(d.label)}</a><span>${escapeHtml(d.note)}</span></li>`,
        ).join('')}</ul></section>`,
      );
    return `<article class="page prose wide"><h1>Docs</h1>
<p class="lede">The docs are the repository's own docs/ folder, built into this site each time it is built. They are written for the people who run and use ${escapeHtml(config.name)}. Use the search box at the top, or start with <a href="${base}docs/${version}/guide/">how to use it</a>.</p>
<p class="muted">Version: ${escapeHtml(config.docsVersions[0].label)}. Pages built from the commit this site was built from.</p>
${groups}</article>`;
  };
  putP('docs/index.html', shell(site, { title: 'Docs', section: 'docs' }, docsLanding()));
  putP(`docs/${version}/index.html`, shell(site, { title: 'Docs', section: 'docs' }, docsLanding()));

  const versionSelect = `<div class="docver"><label for="docver">Version</label><select id="docver" data-docver>${config.docsVersions
    .map((v) => `<option value="${base}docs/${v.id}/">${escapeHtml(v.label)}</option>`)
    .join('')}</select></div>`;
  for (const d of docsBuilt.docs) {
    const toc = d.headings.length
      ? `<nav class="toc" aria-label="On this page"><h2>On this page</h2><ul>${d.headings
          .map((h) => `<li class="l${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
          .join('')}</ul></nav>`
      : '';
    const content = `<div class="docs">
<div class="docnav-wrap"><details class="docnav" data-docnav><summary>Docs menu</summary>
<div class="docnav-in">${versionSelect}<nav aria-label="Docs">${navHtml(docsBuilt.groups, d.slug)}${downloadsNav(base)}</nav></div></details></div>
<article class="doc prose">
<p class="crumb"><a href="${base}docs/${version}/">Docs</a></p>
<h1>${escapeHtml(d.title)}</h1>
${d.html}
${d.editUrl ? `<p class="edit"><a href="${d.editUrl}">Edit this page on GitHub</a> <span class="muted">(${escapeHtml(d.file)})</span></p>` : ''}
</article>
${toc}
</div>`;
    putP(
      `docs/${version}/${d.slug}/index.html`,
      shell(
        site,
        { title: d.title, description: d.summary.slice(0, 200), section: 'docs', bodyClass: 'with-docs' },
        content,
      ),
    );
    indexTokens(d.url, d.title, d.tokens);
  }

  put(
    '404.html',
    shell(
      site,
      { title: 'Page not found', section: '', umbrella: true, noindex: true },
      `<article class="page prose"><h1>Page not found</h1><p>That address is not on this site. Go to the <a href="${root}">home page</a>, or to ${escapeHtml(config.name)}: the <a href="${base}docs/">docs</a> or <a href="${base}features/">what it does</a>.</p></article>`,
    ),
  );

  write(join(out, config.productPath, 'search-index.json'), JSON.stringify(searchEntries));

  // The sitemap lists every page that has a canonical address, and robots.txt points to it.
  const origin = `https://${config.umbrella.domain}${root}`;
  const urls = written
    .filter((rel) => rel.endsWith('index.html'))
    .map((rel) => `${origin}${rel.replace(/index\.html$/, '')}`)
    .sort();
  write(
    join(out, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${escapeHtml(u)}</loc></url>`)
      .join('\n')}\n</urlset>\n`,
  );
  write(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${origin}sitemap.xml\n`);
  return {
    out,
    base,
    root,
    written,
    warnings,
    searchEntries: searchEntries.length,
    docs: docsBuilt.docs.length,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = build();
  for (const w of result.warnings) console.warn(`warning: ${w}`);
  console.log(
    `built ${result.written.length} pages (${result.docs} docs, ${result.searchEntries} search entries) to ${result.out}`,
  );
}
