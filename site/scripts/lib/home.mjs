import { figure } from './layout.mjs';
import { escapeHtml } from './util.mjs';

/** The capabilities, in the order the features page and the home page list them. */
export const CAPABILITIES = [
  [
    'board',
    'The board and the walk',
    'What is at a limit, nearly done, or has not moved. Read from the tracker, never kept.',
  ],
  ['upstream', 'The Upstream board', 'Discovery and delivery on one page, as the book draws it.'],
  [
    'plan',
    'Plan and plan check',
    'A plan from your own agent, checked against the slice before anyone approves it.',
  ],
  [
    'review',
    'The review page',
    'A pull request read for what matters, with the conditions for merging shown and never enforced.',
  ],
  [
    'gates',
    'Gates that comment',
    'A move that breaks a rule asks why and goes ahead. It is never prevented.',
  ],
  [
    'releases',
    'Releases and deployments',
    'Two different things, kept apart: a deployment is technical, a release is a decision.',
  ],
  [
    'flags',
    'Dark code and feature flags',
    'What is merged and switched off, what is on for whom, and what is proved where.',
  ],
  ['handoff', 'Hand to agent', 'Prepare a slice for your own agent on your own machine. Nothing is pushed.'],
  [
    'specify-learn-operate',
    'Specify, shape, learn, operate',
    'What a slice asked for, what was expected, what was seen, what an incident left behind.',
  ],
  [
    'roadmap-reporting',
    'Roadmap and reporting',
    'Now, next and later with ranges, and flow measures that never name a person.',
  ],
  [
    'settings-wizard',
    'The settings wizard',
    'A first-run checklist and helpers that suggest values and never save them for you.',
  ],
  ['setup-check', 'The Setup check', 'Tries each connection and says what works, what does not and why.'],
  ['audit', 'Audit', 'Tickets that may not need to be open, with the evidence. Changes nothing.'],
  [
    'multi-tenant',
    'The multi-tenant platform',
    'Many organisations on one deployment, each in its own walls.',
  ],
  [
    'signup',
    'Self-service sign-up',
    'A person makes an organisation of their own and becomes its first admin.',
  ],
  [
    'backends',
    'Choose your backends',
    'Jira, Jira Server, Azure Boards, GitHub, GitLab, Bitbucket, Azure Repos, Confluence: pick what you use.',
  ],
  [
    'access',
    'People, tokens and the audit log',
    'Sessions a person can end, SCIM, read-only access tokens and an audit log that checks itself.',
  ],
  [
    'evidence',
    'Telemetry, email and supply chain',
    'Where its own signals go, the few messages it sends, and what the build proves about the image.',
  ],
  ['security', 'The security model', 'Who can write, where secrets live, and what the walls are.'],
];

export function homeBody(site) {
  const { config, base } = site;
  const name = escapeHtml(config.name);
  const feat = (id) => `${base}features/${id}/`;
  const ledger = CAPABILITIES.slice(0, 12)
    .map(
      ([id, t, d]) =>
        `<li><a href="${feat(id)}"><span class="l-name">${escapeHtml(t)}</span><span class="l-desc">${escapeHtml(d)}</span></a></li>`,
    )
    .join('');
  return `
<section class="hero" aria-labelledby="h-hero">
  <div class="hero-text">
    <h1 id="h-hero">Is what was built what was asked for?</h1>
    <p class="lede">${name} is the lens that shows what matters. It lays one view over Jira, GitHub and Confluence: what each slice of work asked for, what has been built and shown to work, and where the two do not yet line up. It does not block anything, move anything or decide anything. People own the intent and the proof, and people decide.</p>
    <p class="cta">
      <a class="btn primary" href="${base}features/">See what it does</a>
      <a class="btn" href="${base}docs/${config.docsVersions[0].id}/getting-started/">Run it yourself</a>
    </p>
  </div>
  <div class="focus" data-focus>
    <div class="focus-stage">
      <div class="focus-card focus-intent" aria-hidden="true">
        <p class="fc-title">A customer can file a claim with a photo of the receipt</p>
        <p class="fc-line">Example 1: the claim reaches the claims queue in under a minute.</p>
      </div>
      <div class="focus-card focus-proof">
        <p class="fc-title">A customer can file a claim with a photo of the receipt</p>
        <p class="fc-line">Example 1: the claim reaches the claims queue in under a minute.</p>
      </div>
    </div>
    <ul class="focus-key" aria-label="Key">
      <li><span class="sw sw-intent"></span>Intent: what was asked</li>
      <li><span class="sw sw-proof"></span>Proof: what was shown to work</li>
    </ul>
    <div class="focus-control">
      <label for="focus-range">Bring the two into focus</label>
      <input id="focus-range" type="range" min="0" max="100" value="100" data-focus-range aria-describedby="focus-note">
      <p id="focus-note" class="focus-note" role="status" data-focus-note>In focus: every example has proof, and a person has decided.</p>
    </div>
  </div>
</section>

<div class="scale" aria-hidden="true"></div>

<section class="band never" aria-labelledby="h-never">
  <h2 id="h-never">What ${name} never does</h2>
  <ul class="never-list">
    <li><strong>It never moves a ticket by itself.</strong> A person can move their own work, as themselves, with their own credential, where the config allows it.</li>
    <li><strong>It never approves, and never merges by itself.</strong> It shows the conditions. The people on the pull request decide; where an admin allows it, a person can merge as themselves, with their own GitHub account.</li>
    <li><strong>Its gates comment and never block.</strong> A rule that is broken asks why. Answer, and the move goes ahead. One opt-in, off by default: a commit status a team may choose to require.</li>
    <li><strong>It keeps no work of its own.</strong> Jira, GitHub and Confluence stay the source of truth. Switch ${name} off and nothing is lost.</li>
  </ul>
</section>

<section class="band" aria-labelledby="h-model">
  <div class="two">
    <div>
      <h2 id="h-model">One model of the work</h2>
      <p>A <strong>feature</strong> is something a user can do, as it is named on the roadmap. A <strong>slice</strong> is one version of it that could be released on its own. A <strong>task</strong> is a technical piece of a slice, and the unit of deployment.</p>
      <p>The names map onto the tracker you already have. In Jira the defaults are Epic, Story and Sub-task, and they can be changed.</p>
      <p><a href="${base}features/model/">How the model works</a></p>
    </div>
    <div class="model" role="img" aria-label="A feature holds slices, and a slice holds tasks. Epic, Story and Sub-task in Jira by default.">
      <div class="m-row m-1"><span class="m-term">Feature</span><span class="m-jira">Epic</span></div>
      <div class="m-row m-2"><span class="m-term">Slice</span><span class="m-jira">Story</span></div>
      <div class="m-row m-3"><span class="m-term">Task</span><span class="m-jira">Sub-task</span></div>
    </div>
  </div>
</section>

<section class="band" aria-labelledby="h-shots">
  <h2 id="h-shots">What it looks like</h2>
  <p class="band-lede">These are the real pages, shown with sample data only: a made-up claims team. No client, no real system.</p>
  <div class="shots-two">
    ${figure(site, 'board')}
    ${figure(site, 'review')}
  </div>
</section>

<section class="band" aria-labelledby="h-does">
  <h2 id="h-does">What it does</h2>
  <ul class="ledger">${ledger}</ul>
  <p><a href="${base}features/">All of it, with a page for each part</a></p>
</section>

<section class="band" aria-labelledby="h-who">
  <h2 id="h-who">Who it is for</h2>
  <div class="two">
    <div>
      <h3>Engineering leaders</h3>
      <p>See where work waits, what came back, and which slices have proof, without asking five teams for a status. Measures describe the system and never a person.</p>
    </div>
    <div>
      <h3>Platform and delivery teams</h3>
      <p>Run it yourself: one container, a config file, an optional encrypted store. Serve many organisations from one deployment, each in its own walls. Read every line that touches your credentials.</p>
      <p><a href="${base}docs/${config.docsVersions[0].id}/deploy/">Deploy it</a>, or <a href="${base}features/multi-tenant/">run it for many organisations</a>.</p>
    </div>
  </div>
</section>

<section class="band status-band" aria-labelledby="h-status">
  <h2 id="h-status">An honest status</h2>
  <p>Everything so far has been tested against stand-ins for Jira, GitHub, Confluence and the rest. The shapes of the real services' answers have been written from documentation and memory, and have not yet been checked against live systems. Treat it as pre-release software.</p>
  <p><a href="${base}status/">Status and limits, in full</a></p>
</section>

<section class="band" aria-labelledby="h-book">
  <h2 id="h-book">The first product of ${escapeHtml(config.umbrella.name)}</h2>
  <p>${name} is the working system for the delivery model in <cite>${escapeHtml(config.book.title)}</cite>, and the first product under that name: slices a user can see, proof before release, deployment and release kept apart. ${escapeHtml(config.nameStory)}</p>
  <p><a href="${base}book/">How the product follows the book</a></p>
</section>
`;
}

/** The umbrella's home page: the book's idea, the products, and placeholders for writing and the book. */
export function umbrellaHome(site) {
  const { config, base } = site;
  const { umbrella } = config;
  const uname = escapeHtml(umbrella.name);
  const name = escapeHtml(config.name);
  return `
<section class="hero hero-umbrella" aria-labelledby="h-hero">
  <div class="hero-text">
    <h1 id="h-hero">${uname}</h1>
    <p class="lede">The code is fast now. Why isn't delivery? AI has made writing code quick, and almost nothing else has changed. Faster code just reaches the same queues sooner.</p>
    <p class="lede">The title takes an old proverb, "more haste, less speed", and changes one word. Making work faster than the next step can use it only piles it up. The book is about finding that waste and taking it out.</p>
    <p class="cta">
      <a class="btn primary" href="${base}">See ${name}, the first product</a>
      <a class="btn" href="#book">About the book</a>
    </p>
  </div>
</section>

<div class="scale" aria-hidden="true"></div>

<section class="band" id="products" aria-labelledby="h-products">
  <h2 id="h-products">Products</h2>
  <p class="band-lede">Tools that follow the book's way of working. Each has its own pages, docs and status.</p>
  <ul class="ledger">
    <li><a href="${base}"><span class="l-name">${name}</span><span class="l-desc">The lens that shows what matters in the work: what was asked for, what was built, and where the two do not yet line up. It points things out and blocks nothing of its own.</span></a></li>
  </ul>
</section>

<section class="band" id="writing" aria-labelledby="h-writing">
  <h2 id="h-writing">Writing</h2>
  <p>Articles and notes will be listed here. There is nothing to read yet.</p>
</section>

<section class="band" id="book" aria-labelledby="h-book">
  <h2 id="h-book">The book</h2>
  <p><cite>${uname}</cite> is a field guide to enterprise software delivery in the age of AI, by ${escapeHtml(umbrella.author)}. Details of the book, and where to get it, will be added here when there is something to say.</p>
  <p><a href="${base}book/">How ${name} follows the book</a></p>
</section>
`;
}
