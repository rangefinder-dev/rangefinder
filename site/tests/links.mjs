import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });

/**
 * Checks every internal link, image and script of a built site: the file is there, and a
 * #fragment names an id on the page it points to. Returns the problems, one string each.
 */
export function checkLinks(out, base = '/') {
  const problems = [];
  const htmlFiles = walk(out).filter((f) => f.endsWith('.html'));
  const idsCache = new Map();
  const idsOf = (file) => {
    if (!idsCache.has(file)) {
      const html = readFileSync(file, 'utf8');
      idsCache.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
    }
    return idsCache.get(file);
  };
  for (const file of htmlFiles) {
    const rel = file.slice(out.length).replace(/\\/g, '/');
    const html = readFileSync(file, 'utf8');
    for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const raw = m[1].replace(/&amp;/g, '&');
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw === '') continue;
      const [pathPart, frag] = raw.split('#');
      let target;
      if (pathPart === '') target = file;
      else {
        let p = pathPart.startsWith('/') ? pathPart : posix.join(posix.dirname(rel), pathPart);
        if (!p.startsWith(base)) {
          problems.push(`${rel}: ${raw} is outside the site's base ${base}`);
          continue;
        }
        p = p.slice(base.length);
        target = join(out, p);
        if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
        if (!existsSync(target)) {
          problems.push(`${rel}: ${raw} does not exist`);
          continue;
        }
      }
      if (frag && target.endsWith('.html') && !idsOf(target).has(decodeURIComponent(frag)))
        problems.push(`${rel}: ${raw} names no id "${frag}" on the page`);
    }
  }
  return problems;
}
