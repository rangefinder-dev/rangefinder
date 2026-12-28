/**
 * The one place the product's name lives. The pages, the header, the page titles and the
 * search all read it from here; the content under content/ writes {{name}} where the name goes.
 *
 * What this file cannot change: the repository's own docs/ folder, which the Docs section is
 * built from as it stands (it says "Rangefinder", and its commands are `rangefinder ...`). A
 * rename needs the repository renamed too; this file is then the site's half of it.
 */
export default {
  /** The product's name, as written in running text and in the header. */
  name: 'Rangefinder',
  /** The name of the command line tool, as the docs write it. */
  command: 'rangefinder',
  /** One line, for the page title and the search result card. */
  tagline: 'A lens over Jira, GitHub and Confluence for teams that ship in large organisations.',
  /**
   * Why the product has the name it has. Two sentences, on the home page and the model page. If
   * the name changes, write the new one's story here or set this to an empty string to drop it.
   */
  nameStory:
    'A camera rangefinder focuses by bringing two images into alignment. Here the two images are intent (what a slice asked for) and proof (what was built and shown to work).',
  /** The repository that holds the code and the docs. Edit links and "view source" links are built from it. */
  repo: { owner: 'rangefinder-dev', name: 'rangefinder', branch: 'main' },
  /** The book this product is the working system for. */
  book: { title: 'More Waste, Less Speed' },
  /**
   * The versions of the docs the site lists. Only one is built, from the repository's docs/ folder
   * at the commit the site is built from. The structure (/docs/<id>/...) is ready for more.
   */
  docsVersions: [{ id: 'latest', label: 'main (latest)' }],
  /** Where the site is served from, for a site that is not at the root of its host: "/rangefinder/". Env SITE_BASE overrides it. */
  base: '/',
};
