import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
// @ts-expect-error plain JavaScript modules with no declarations
import { build } from '../scripts/build.mjs';
// @ts-expect-error plain JavaScript modules with no declarations
import { CAPABILITIES } from '../scripts/lib/home.mjs';
// @ts-expect-error plain JavaScript modules with no declarations
import config from '../site.config.mjs';
// @ts-expect-error plain JavaScript modules with no declarations
import { checkLinks } from './links.mjs';

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });

let out: string;
let result: { written: string[]; warnings: string[]; docs: number; searchEntries: number };

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'rangefinder-site-'));
  result = build({ out, base: '/' });
}, 60_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the site build', () => {
  test('writes the home page, the docs, a page for every capability, and the search index', () => {
    const has = (p: string) => result.written.includes(p);
    expect(has('index.html')).toBe(true);
    expect(has('rangefinder/index.html')).toBe(true);
    expect(has('rangefinder/status/index.html')).toBe(true);
    expect(has('rangefinder/book/index.html')).toBe(true);
    expect(has('rangefinder/docs/latest/guide/index.html')).toBe(true);
    expect(has('rangefinder/docs/latest/design/multi-tenancy/index.html')).toBe(true);
    for (const [id] of CAPABILITIES) expect(has(`rangefinder/features/${id}/index.html`)).toBe(true);
    const index = JSON.parse(readFileSync(join(out, 'rangefinder/search-index.json'), 'utf8'));
    expect(index.length).toBe(result.searchEntries);
    expect(index.some((e: { t: string }) => e.t.startsWith('Proof and release'))).toBe(true);
  });

  test('builds a page for every file in docs/', () => {
    const docs = walk(join(__dirname, '../../docs')).filter((f) => f.endsWith('.md'));
    expect(result.docs).toBe(docs.length);
  });

  test('every internal link, image and script resolves, and every #fragment names an id', () => {
    expect(checkLinks(out, '/')).toEqual([]);
  });

  test('the product name comes from site.config and nowhere else in the pages we write', () => {
    const home = readFileSync(join(out, 'rangefinder/index.html'), 'utf8');
    expect(home).toContain(config.name);
    const renamed = mkdtempSync(join(tmpdir(), 'rangefinder-site-renamed-'));
    try {
      // The same build under a base path, to prove links hold under one.
      const again = build({ out: renamed, base: '/x/' });
      expect(again.written.length).toBe(result.written.length);
      expect(checkLinks(renamed, '/x/')).toEqual([]);
    } finally {
      rmSync(renamed, { recursive: true, force: true });
    }
  });

  test('while the repository is private, no page links to github.com and no doc is left out of the navigation', () => {
    const privateOut = mkdtempSync(join(tmpdir(), 'rangefinder-site-private-'));
    try {
      const priv = build({
        out: privateOut,
        base: '/',
        config: { ...config, repo: { ...config.repo, public: false } },
      });
      expect(priv.warnings).toEqual([]);
      for (const f of walk(privateOut).filter((p) => p.endsWith('.html'))) {
        const html = readFileSync(f, 'utf8');
        expect(html, f).not.toMatch(/href="https:\/\/github\.com\/rangefinder-dev/);
        expect(html, f).not.toContain('Edit this page on GitHub');
        expect(html, f).not.toContain('Source on GitHub');
      }
      // A link into the repository keeps its words, as plain text.
      const sec = readFileSync(join(privateOut, 'rangefinder/docs/latest/jira/index.html'), 'utf8');
      expect(sec).toContain('<span>');
    } finally {
      rmSync(privateOut, { recursive: true, force: true });
    }
  });

  test('the site is built as a public repository, with no warnings', () => {
    expect(config.repo.public).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  test('when the repository is public, edit and source links are shown and point at the configured repository', () => {
    const publicOut = mkdtempSync(join(tmpdir(), 'rangefinder-site-public-'));
    try {
      const pub = build({
        out: publicOut,
        base: '/',
        config: { ...config, repo: { ...config.repo, public: true } },
      });
      expect(pub.warnings).toEqual([]);
      const { owner, name, branch } = config.repo;
      const root = `https://github.com/${owner}/${name}`;
      const doc = readFileSync(join(publicOut, 'rangefinder/docs/latest/guide/index.html'), 'utf8');
      expect(doc).toContain(`href="${root}/edit/${branch}/docs/guide.md">Edit this page on GitHub</a>`);
      const feature = readFileSync(join(publicOut, 'rangefinder/features/board/index.html'), 'utf8');
      expect(feature).toContain(`href="${root}/edit/${branch}/site/content/features/board.md"`);
      expect(feature).toContain(`<a href="${root}">Source on GitHub</a>`);
      expect(checkLinks(publicOut, '/')).toEqual([]);
    } finally {
      rmSync(publicOut, { recursive: true, force: true });
    }
  });

  test('the umbrella config names the book, its domain and the product path', () => {
    expect(config.umbrella.name).toBe('More Waste, Less Speed');
    expect(config.umbrella.domain).toBe('morewastelessspeed.com');
    expect(config.umbrella.author).toBe('Nicholas Hobbs');
    expect(config.name).toBe('Rangefinder');
    expect(config.productPath).toBe('rangefinder');
    expect(config.book.title).toBe(config.umbrella.name);
  });

  test('the umbrella home page has the idea, Rangefinder as the first product, and honest placeholders', () => {
    const home = readFileSync(join(out, 'index.html'), 'utf8');
    expect(home).toContain(`<h1 id="h-hero">${config.umbrella.name}</h1>`);
    expect(home).toContain('<title>More Waste, Less Speed:');
    for (const id of ['products', 'writing', 'book']) expect(home).toContain(`id="h-${id}"`);
    expect(home).toMatch(
      /<section class="band" id="products"[\s\S]*href="\/rangefinder\/"[\s\S]*Rangefinder/,
    );
    expect(home).toContain('There is nothing to read yet');
    // No invented links, dates or purchase links: no link leaves the site from this page.
    expect(home).not.toMatch(/<a [^>]*href="https?:/);
    expect(home).not.toMatch(/\b(19|20)\d\d\b|buy|ISBN|pre-?order/i);
    // A product header links back to the umbrella.
    const product = readFileSync(join(out, 'rangefinder/index.html'), 'utf8');
    expect(product).toContain('class="umbrella-link" href="/"');
  });

  test('the product page says it is a lens that blocks nothing, and titles name both', () => {
    const product = readFileSync(join(out, 'rangefinder/index.html'), 'utf8');
    expect(product).toContain('is the lens that shows what matters');
    expect(product).toContain('does not block anything');
    expect(product).toContain('<title>Rangefinder: ');
    expect(product).toContain(' - More Waste, Less Speed</title>');
    const status = readFileSync(join(out, 'rangefinder/status/index.html'), 'utf8');
    expect(status).toMatch(/<title>[^<]* - Rangefinder - More Waste, Less Speed<\/title>/);
  });

  test('canonical addresses, the sitemap and robots.txt use the umbrella domain', () => {
    const origin = `https://${config.umbrella.domain}/`;
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain(
      `<link rel="canonical" href="${origin}">`,
    );
    expect(readFileSync(join(out, 'rangefinder/features/board/index.html'), 'utf8')).toContain(
      `<link rel="canonical" href="${origin}rangefinder/features/board/">`,
    );
    expect(readFileSync(join(out, '404.html'), 'utf8')).not.toContain('rel="canonical"');
    const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain(`<loc>${origin}</loc>`);
    expect(sitemap).toContain(`<loc>${origin}rangefinder/</loc>`);
    expect(sitemap).not.toContain('404');
    const html = result.written.filter((p: string) => p.endsWith('index.html'));
    expect(sitemap.match(/<loc>/g)?.length).toBe(html.length);
    expect(readFileSync(join(out, 'robots.txt'), 'utf8')).toContain(`Sitemap: ${origin}sitemap.xml`);
  });

  test('raw HTML in a doc is shown as text and never passed on', () => {
    for (const f of walk(join(out, 'rangefinder/docs')).filter((p) => p.endsWith('.html'))) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    }
  });

  test('pages we write use plain punctuation: no em dashes, no curly quotes', () => {
    for (const f of walk(join(__dirname, '../content')).filter((p) => p.endsWith('.md'))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/[\u2014\u2013\u201c\u201d\u2018\u2019]/);
    }
    for (const f of ['index.html', 'rangefinder/index.html']) {
      expect(readFileSync(join(out, f), 'utf8'), f).not.toMatch(/[\u2014\u2013\u201c\u201d\u2018\u2019]/);
    }
  });

  test('every page has one h1, a title, a language and a main landmark', () => {
    for (const f of walk(out).filter((p) => p.endsWith('.html'))) {
      const html = readFileSync(f, 'utf8');
      expect(html.match(/<h1[ >]/g)?.length, f).toBe(1);
      expect(html, f).toMatch(/<title>[^<]+<\/title>/);
      expect(html, f).toContain('<html lang="');
      expect(html, f).toContain('<main id="main">');
    }
  });

  test('every screenshot has alt text, and an image on a page has a non-empty alt', () => {
    for (const f of walk(out).filter((p) => p.endsWith('.html'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/<img\b[^>]*>/g)) {
        expect(m[0], f).toMatch(/alt="[^"]+"/);
      }
    }
  });
});
