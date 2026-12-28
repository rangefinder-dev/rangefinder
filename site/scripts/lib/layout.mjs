import { escapeHtml } from './util.mjs';

/** The mark: two registration circles, intent and proof, and the patch where they meet. */
export const markSvg = (size = 28) =>
  `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" focusable="false">` +
  '<circle cx="12" cy="16" r="9" class="m-intent"/><circle cx="20" cy="16" r="9" class="m-proof"/></svg>';

export function shell(site, page, body) {
  const { config, base, nav } = site;
  const name = escapeHtml(config.name);
  const title = page.home ? `${config.name}: ${config.tagline}` : `${page.title} - ${config.name}`;
  const description = page.description ?? config.tagline;
  const links = nav
    .map(
      (n) =>
        `<li><a href="${base}${n.href}"${page.section === n.id ? ' aria-current="page"' : ''}>${escapeHtml(n.label)}</a></li>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en-AU" data-base="${escapeHtml(base)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="${base}favicon.svg" type="image/svg+xml">
<link rel="preload" href="${base}fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${base}fonts/ibm-plex-sans-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${base}site.css">
<script src="${base}theme.js"></script>
<script src="${base}site.js" defer></script>
</head>
<body class="${page.bodyClass ?? ''}">
<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <div class="top-in">
    <a class="brand" href="${base}">${markSvg()}<span>${name}</span></a>
    <nav class="primary" aria-label="Main"><ul>${links}</ul></nav>
    <form class="search" role="search" action="${base}docs/" data-search>
      <label class="sr-only" for="q">Search the docs and pages</label>
      <input id="q" name="q" type="search" placeholder="Search" autocomplete="off" aria-autocomplete="list" aria-controls="search-results" aria-expanded="false" role="combobox" spellcheck="false">
      <ul id="search-results" class="results" role="listbox" aria-label="Search results" hidden></ul>
    </form>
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
    <p><strong>${name}</strong>. ${escapeHtml(config.tagline)}</p>
    <ul>
      <li><a href="${base}features/">What it does</a></li>
      <li><a href="${base}docs/${config.docsVersions[0].id}/guide/">Docs</a></li>
      <li><a href="${base}status/">Status and limits</a></li>
      <li><a href="${base}book/">The book</a></li>
      <li><a href="https://github.com/${config.repo.owner}/${config.repo.name}">Source on GitHub</a></li>
    </ul>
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
  const src = (scheme) => `${site.base}shots/${name}.${scheme}.png`;
  const alt = escapeHtml(shot.alt);
  return (
    `<figure class="shot"><div class="shot-frame">` +
    `<img class="shot-light" src="${src('light')}" alt="${alt}" width="1280" height="800" loading="lazy" decoding="async">` +
    `<img class="shot-dark" src="${src('dark')}" alt="${alt}" width="1280" height="800" loading="lazy" decoding="async">` +
    `</div><figcaption>${escapeHtml(caption ?? shot.caption)}</figcaption></figure>`
  );
}
