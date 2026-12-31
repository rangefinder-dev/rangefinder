# The site

A static website with two layers. The umbrella is the book, "More Waste, Less Speed", at the root of the site: a home page with the book's idea, a Products section (Rangefinder is the first) and Writing and Book sections that are placeholders until there is something real to link. The product's own pages live under `/rangefinder/`: what it is, a page for each capability, an honest status page, and a Docs section built from the repository's `docs/` folder. No server runs: `pnpm --filter site build` writes plain files to `site/dist`. Nothing here is deployed or published by the repository.

```
pnpm --filter site build         # build to site/dist (SITE_BASE=/prefix/ if it is not served from a root)
pnpm --filter site preview       # serve site/dist at http://127.0.0.1:4500
pnpm --filter site a11y          # axe, keyboard, search and phone checks in a real browser
pnpm --filter site screenshots   # retake every screenshot (below)
```

Tests of the build and of every internal link are `site/tests/site.test.ts`, run by `pnpm test` with the rest.

## The umbrella and the product

`site.config.mjs` holds the umbrella (`umbrella.name`, `umbrella.domain` `morewastelessspeed.com`, `umbrella.author`) and, separately, the product (`name`, `productPath`). The domain is configuration only: it builds the canonical links, `sitemap.xml` and `robots.txt`. Nothing registers or serves it, and the domain is the owner's to register.

Paths: the umbrella home is `/`; every product page moved under `/rangefinder/` (`/rangefinder/features/...`, `/rangefinder/docs/latest/...`, `/rangefinder/status/`, `/rangefinder/book/`). The move breaks no repository doc, because the docs link to each other and to files, never to site addresses, and the site had not been deployed, so there are no old addresses to redirect. If a host already serves the old paths, add redirects from `/features/*`, `/docs/*`, `/status/` and `/book/` to the same path under `/rangefinder/`. `SITE_BASE` is the base of the umbrella; the product's pages sit under it.

## The name

The product's name is in one place, `site.config.mjs`. Pages under `content/` write `{{name}}`. Two things are outside it: the repository's own docs, which say "Rangefinder" and show `rangefinder ...` commands (a rename needs the repository changed too), and `nameStory`, the two sentences on why the product has its name, which is also in the config for that reason.

## Why no framework

The site is about 40 pages of Markdown and a hand-built home page. `scripts/build.mjs` reads Markdown with `markdown-it` (the one runtime dependency of the build), writes HTML, and builds a search index. The browser gets no framework: one stylesheet, one deferred script of about 6 KB (colour scheme, copy buttons, the search, the home page's focus control), and a tiny script in the head to set the colour scheme before first paint. Every page reads without JavaScript. A generator such as Astro or Eleventy would add a large dependency tree to a workspace whose other packages have almost none, to do what 300 lines do here. If the site grows past what a script should do, move it; the content is plain Markdown and moves as it is.

## Content

- `content/features/*.md`: one page per capability. The list and the order are in `scripts/lib/home.mjs`; a page not in the list fails the build.
- `content/status.md`, `content/book.md`.
- The Docs section is `docs/` as it stands. `scripts/lib/docs.mjs` says which group each doc is in. A doc not listed there is shown under "More" and the build warns, so a new doc is never lost.
- Links in content: `doc:release#flags` points at a doc and fails the build if it is not there; `/features/gates/` is a site address and gets the base path.
- A line `[[shot board]]` on its own puts in a screenshot from `shots.json`, in the light and the dark scheme, with its alt text and caption.

Style: plain words, no em dashes, simple double quotes. A test checks the punctuation of `content/`.

## Screenshots

`public/shots/<name>.light.png` and `.dark.png`, all 1280 by 800. `pnpm --filter site screenshots` starts the real server on a free port with the in-memory sample data (the demo's tracker and source control, and for the platform pages the platform test stack with fakes), takes each page in both schemes with Playwright, and writes the files. Nothing outside the machine is called and no real name, host or value is in any shot. If a browser is installed by hand, `E2E_BROWSER_PATH=/usr/bin/google-chrome`. Add a shot in `screenshots/*.shots.ts` and give it alt text and a caption in `shots.json`; the build fails if a shot in `shots.json` has no files.

## Design

One idea: a rangefinder brings two images of one thing into alignment, so the page shows intent and proof as two registration colours (magenta and teal) that fall on one another and turn to ink when they agree. The mark, the home page's focus control and the screenshot frames' accents all come from it. Type is Schibsted Grotesk for headings and IBM Plex Sans for text (the app itself is set in Plex), both self-hosted. Motion is only in answer to the reader's own action.

Edit and "view source" links: `repo.public` in `site.config.mjs` (`true`: the repository is public) says whether the repository can be read by anyone. If it is false the site shows no "Edit this page on GitHub" link, no "Source on GitHub" link, and a link from a doc to a file in the repository keeps its words as plain text, because every such address would answer 404. Set it to false if the repository is ever made private.
