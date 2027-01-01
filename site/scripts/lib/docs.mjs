import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { createMarkdown } from './markdown.mjs';
import { escapeHtml, repoUrl } from './util.mjs';

/** The groups of the Docs navigation, in order, and which doc is in which. A doc nobody lists is put under "More". */
export const DOC_GROUPS = [
  {
    title: 'Start here',
    docs: ['guide', 'getting-started', 'changelog', 'deploy', 'deploy-coolify', 'configuration', 'testing'],
  },
  {
    title: 'Connect your systems',
    docs: [
      'setup-walkthrough',
      'first-contact',
      'settings',
      'jira',
      'jira-server',
      'azure-boards',
      'jira-setup',
      'jira-bootstrap',
      'github',
      'gitlab',
      'bitbucket',
      'azure-repos',
      'launchdarkly',
      'deployments',
      'sign-in',
      'oauth',
      'roles',
      'api',
      'scim',
    ],
  },
  {
    title: 'Plan and build',
    docs: [
      'shape',
      'specify',
      'slicing',
      'plan-check',
      'handoff',
      'agents',
      'review',
      'pr-actions',
      'gate-log',
    ],
  },
  {
    title: 'See the work',
    docs: ['board', 'roadmap', 'reporting', 'audit', 'moves', 'moves-oauth', 'teams', 'pulse-survey'],
  },
  {
    title: 'Release, learn and operate',
    docs: [
      'release',
      'signed-notes',
      'learn',
      'operate',
      'diagnosis',
      'observability',
      'telemetry',
      'design/telemetry',
      'design/identity-sessions-audit',
      'audit-log',
      'design/audit-log',
      'email',
      'design/email',
      'systems',
      'documentation',
    ],
  },
  {
    title: 'Many organisations',
    docs: [
      'multi-tenancy',
      'multi-tenant-quickstart',
      'deploy-multi-tenant',
      'operations-multi-tenant',
      'design/multi-tenancy',
      'design/clustering',
    ],
  },
  {
    title: 'How it is built',
    docs: [
      'architecture',
      'security-adapters',
      'supply-chain',
      'design/design',
      'design/roadmap',
      'design/signed-notes',
      'design/jira-mapping',
      'design/mobile-first',
      'design/agent-jobs',
      'design/api-and-scim',
      'design/cloud-spaces',
      'design/cloud-agents-requirements',
      'design/book-alignment-next',
    ],
  },
];

const walk = (dir, base = '') =>
  readdirSync(dir).flatMap((name) => {
    const full = posix.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    return statSync(full).isDirectory() ? walk(full, rel) : name.endsWith('.md') ? [rel] : [];
  });

/**
 * Reads docs/ of the repository and renders each file. Returns the docs, in navigation order,
 * and the groups. repoRoot is the repository's root; config gives the repository's address.
 */
export function buildDocs({ repoRoot, config, base, version }) {
  const docsDir = posix.join(repoRoot, 'docs');
  const files = walk(docsDir).sort();
  const slugs = new Set(files.map((f) => f.replace(/\.md$/, '')));
  const blob = (path, dir) => repoUrl(config, dir ? 'tree' : 'blob', path);
  const docUrl = (slug) => `${base}docs/${version}/${slug}/`;
  const warnings = [];

  const rewriteFor = (fromFile) => (href) => {
    if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
    const [pathPart, frag] = href.split('#');
    const target = posix.normalize(posix.join(posix.dirname(`docs/${fromFile}`), pathPart));
    const hash = frag ? `#${frag}` : '';
    if (target.startsWith('docs/') && target.endsWith('.md')) {
      const slug = target.slice('docs/'.length, -'.md'.length);
      if (slugs.has(slug)) return `${docUrl(slug)}${hash}`;
      warnings.push(`docs/${fromFile}: link to a doc that is not there: ${href}`);
    }
    if (target.startsWith('..')) return href;
    const full = posix.join(repoRoot, target);
    if (!existsSync(full)) warnings.push(`docs/${fromFile}: link to a file that is not there: ${href}`);
    const url = blob(target.replace(/\/$/, ''), existsSync(full) && statSync(full).isDirectory());
    return url === null ? null : url + hash;
  };

  const docs = files.map((file) => {
    const slug = file.replace(/\.md$/, '');
    const source = readFileSync(posix.join(docsDir, file), 'utf8');
    const md = createMarkdown();
    const env = { rewrite: rewriteFor(file) };
    const tokens = md.parse(source, env);
    const html = md.renderer.render(tokens, md.options, env);
    const h1 = env.headings.find((h) => h.level === 1);
    const title = h1?.text ?? slug;
    // The page has one h1, in the template; the doc's own is dropped from the body.
    const body = html.replace(/<h1 id="[^"]*">[\s\S]*?<\/h1>\n?/, '');
    // The summary is the first paragraph that is not a list, a table or a code block.
    const firstPara = tokens.findIndex(
      (t, i) => t.type === 'paragraph_open' && tokens[i - 1]?.type !== 'list_item_open',
    );
    const summary = firstPara >= 0 ? tokens[firstPara + 1].children.map((c) => c.content).join('') : '';
    return {
      slug,
      file: `docs/${file}`,
      title,
      summary,
      html: body,
      headings: env.headings.filter((h) => h.level === 2 || h.level === 3),
      tokens,
      url: docUrl(slug),
      editUrl: repoUrl(config, 'edit', `docs/${file}`),
      sourceUrl: blob(`docs/${file}`, false),
    };
  });

  const bySlug = new Map(docs.map((d) => [d.slug, d]));
  const listed = new Set();
  const groups = DOC_GROUPS.map((g) => ({
    title: g.title,
    docs: g.docs.flatMap((slug) => {
      const d = bySlug.get(slug);
      if (!d) {
        warnings.push(`site docs navigation lists ${slug}, which is not in docs/`);
        return [];
      }
      listed.add(slug);
      return [d];
    }),
  }));
  const more = docs.filter((d) => !listed.has(d.slug));
  if (more.length > 0) {
    groups.push({ title: 'More', docs: more });
    warnings.push(
      `not placed in the docs navigation (shown under More): ${more.map((d) => d.slug).join(', ')}`,
    );
  }
  const ordered = groups.flatMap((g) => g.docs);
  return { docs: ordered, groups, warnings, bySlug, docUrl };
}

/** Files offered for download, beside the docs: { href, label, note }. The files are in site/public. */
export const DOWNLOADS = [
  {
    path: 'downloads/Rangefinder-setup-and-use-guide.pdf',
    label: 'Setup and use guide (PDF)',
    note: 'For a system admin and a tenant admin signing an organisation up. Built from the docs at a point in time: the docs here are newer if they differ.',
  },
];

export const downloadsNav = (base) =>
  `<section class="docnav-group" aria-labelledby="dn-Downloads"><h2 id="dn-Downloads">Downloads</h2><ul>${DOWNLOADS.map(
    (d) => `<li><a href="${base}${d.path}">${escapeHtml(d.label)}</a></li>`,
  ).join('')}</ul></section>`;

export const navHtml = (groups, currentSlug) =>
  groups
    .map(
      (g) =>
        `<section class="docnav-group" aria-labelledby="dn-${escapeHtml(g.title.replace(/\W+/g, '-'))}"><h2 id="dn-${escapeHtml(g.title.replace(/\W+/g, '-'))}">${escapeHtml(g.title)}</h2><ul>` +
        g.docs
          .map(
            (d) =>
              `<li><a href="${d.url}"${d.slug === currentSlug ? ' aria-current="page"' : ''}>${escapeHtml(d.title)}</a></li>`,
          )
          .join('') +
        '</ul></section>',
    )
    .join('');
