import { escapeHtml, repoUrl } from './util.mjs';

/** The mark: two registration circles, intent and proof, and the patch where they meet. */
export const markSvg = (size = 28) =>
  `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" focusable="false">` +
  '<circle cx="12" cy="16" r="9" class="m-intent"/><circle cx="20" cy="16" r="9" class="m-proof"/></svg>';

/**
 * One page. `site.root` is the umbrella's base (assets and umbrella pages live there) and
 * `site.base` is the product's (/<productPath>/). A page with `umbrella: true` is an umbrella
 * page: the umbrella's name in the header and footer, the umbrella's navigation, no search box.
 */
export function shell(site, page, body) {
  const { config, base, root } = site;
  const { umbrella } = config;
  const isUmbrella = Boolean(page.umbrella);
  const nav = isUmbrella ? site.umbrellaNav : site.nav;
  const linkBase = isUmbrella ? root : base;
  const name = escapeHtml(config.name);
  const uname = escapeHtml(umbrella.name);
  let title;
  if (page.umbrella && page.home) title = `${umbrella.name}: ${umbrella.tagline}`;
  else if (page.umbrella) title = `${page.title} - ${umbrella.name}`;
  else if (page.home) title = `${config.name}: ${config.tagline} - ${umbrella.name}`;
  else title = `${page.title} - ${config.name} - ${umbrella.name}`;
  const description = page.description ?? (isUmbrella ? umbrella.tagline : config.tagline);
  const links = nav
    .map(
      (n) =>
        `<li><a href="${linkBase}${n.href}"${page.section === n.id ? ' aria-current="page"' : ''}>${escapeHtml(n.label)}</a></li>`,
    )
    .join('');
  const brand = isUmbrella
    ? `<a class="brand" href="${root}"><span>${uname}</span></a>`
    : `<a class="brand" href="${base}">${markSvg()}<span>${name}</span></a><a class="umbrella-link" href="${root}">${uname}</a>`;
  const search = isUmbrella
    ? ''
    : `<form class="search" role="search" action="${base}docs/" data-search>
      <label class="sr-only" for="q">Search the docs and pages</label>
      <input id="q" name="q" type="search" placeholder="Search" autocomplete="off" aria-autocomplete="list" aria-controls="search-results" aria-expanded="false" role="combobox" spellcheck="false">
      <ul id="search-results" class="results" role="listbox" aria-label="Search results" hidden></ul>
    </form>`;
  const sourceRoot = repoUrl(config, 'root');
  const sourceLink = sourceRoot ? `      <li><a href="${sourceRoot}">Source on GitHub</a></li>\n` : '';
  const footer = isUmbrella
    ? `<p><strong>${uname}</strong>. A book by ${escapeHtml(umbrella.author)}, and the tools that follow it.</p>
    <ul>
      <li><a href="${root}#products">Products</a></li>
      <li><a href="${root}#writing">Writing</a></li>
      <li><a href="${root}#book">The book</a></li>
      <li><a href="${base}">${name}</a></li>
    </ul>`
    : `<p><strong>${name}</strong>. ${escapeHtml(config.tagline)} A product of <a href="${root}">${uname}</a>, by ${escapeHtml(umbrella.author)}.</p>
    <ul>
      <li><a href="${base}features/">What it does</a></li>
      <li><a href="${base}docs/${config.docsVersions[0].id}/guide/">Docs</a></li>
      <li><a href="${base}status/">Status and limits</a></li>
      <li><a href="${base}book/">The book</a></li>
      <li><a href="${root}">${uname}</a></li>
${sourceLink}    </ul>`;
  const canonical = page.noindex ? '' : '\n@@CANONICAL@@';
  return `<!doctype html>
<html lang="en-AU" data-base="${escapeHtml(isUmbrella ? root : base)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">${canonical}
<meta property="og:site_name" content="${uname}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml">
<link rel="preload" href="${root}fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${root}fonts/ibm-plex-sans-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}site.css">
<script src="${root}theme.js"></script>
<script src="${root}site.js" defer></script>
</head>
<body class="${page.bodyClass ?? ''}">
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <div class="top-in">
    ${brand}
    <nav class="primary" aria-label="Main"><ul>${links}</ul></nav>
    ${search}
    <button class="theme" type="button" data-theme-toggle aria-label="Colour scheme" title="Colour scheme">
      <span data-theme-label>Auto</span>
    </button>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="foot-in">
    ${footer}
    <p class="fine">The site is built from the repository's own docs and sample data. It shows nothing from any real system.</p>
  </div>
</footer>
</body>
</html>
`;
}

/** A screenshot, in the light and the dark scheme, with its alt text and caption. */
export function figure(site, name, { caption } = {}) {
  const shot = site.shots[name];
  if (!shot) throw new Error(`shots.json has no entry for "${name}"`);
  const src = (scheme) => `${site.root}shots/${name}.${scheme}.png`;
  const alt = escapeHtml(shot.alt);
  return (
    `<figure class="shot"><div class="shot-frame">` +
    `<img class="shot-light" src="${src('light')}" alt="${alt}" width="1280" height="800" loading="lazy" decoding="async">` +
    `<img class="shot-dark" src="${src('dark')}" alt="${alt}" width="1280" height="800" loading="lazy" decoding="async">` +
    `</div><figcaption>${escapeHtml(caption ?? shot.caption)}</figcaption></figure>`
  );
}
