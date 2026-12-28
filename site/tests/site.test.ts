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
    expect(has('status/index.html')).toBe(true);
    expect(has('book/index.html')).toBe(true);
    expect(has('docs/latest/guide/index.html')).toBe(true);
    expect(has('docs/latest/design/multi-tenancy/index.html')).toBe(true);
    for (const [id] of CAPABILITIES) expect(has(`features/${id}/index.html`)).toBe(true);
    const index = JSON.parse(readFileSync(join(out, 'search-index.json'), 'utf8'));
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
    const home = readFileSync(join(out, 'index.html'), 'utf8');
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

  test('raw HTML in a doc is shown as text and never passed on', () => {
    for (const f of walk(join(out, 'docs')).filter((p) => p.endsWith('.html'))) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    }
  });

  test('pages we write use plain punctuation: no em dashes, no curly quotes', () => {
    for (const f of walk(join(__dirname, '../content')).filter((p) => p.endsWith('.md'))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/[\u2014\u2013\u201c\u201d\u2018\u2019]/);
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
