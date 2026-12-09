import { z } from 'zod';
import { REVIEW_LAYERS } from './classify.js';
import { MAX_PATH_CHARS } from './diff.js';
import type { Finding } from './findings.js';
import { LENS_NAMES } from './lenses/index.js';
import type { ReviewResult } from './review.js';
import { RISKS, type Risk } from './risk.js';
import { selectedLensNames } from './select.js';

/**
 * Turns a review into what a code host shows: one summary comment, and one comment per finding that
 * has a line to sit on. This package posts nothing; whoever calls it does, and decides whether to.
 *
 * Every comment starts with a marker, an HTML comment holding a little JSON, so a later run can find
 * the comments an earlier run left and replace them instead of adding more. A marker proves nothing
 * about who wrote a comment: anyone can type one. Before replacing or trusting a marked comment, the
 * caller must also check that its author is the account Rangefinder posts as.
 *
 * Ported from code-review-lens: the marker idea and its escaping, table-cell escaping and the size cap
 * (packages/core/github-comments.js), and the pre-scan summary (renderTier1Summary in
 * packages/core/ci.js). Changes: one marker format for both kinds of comment; no triage table, because
 * triage (block, comment, dismiss) belonged to the original's workbench; no emoji badges or long
 * dashes; text from the model is neutralised before it is placed, which the original did not need to
 * the same degree because a person curated findings before they were published.
 */

/** Code hosts reject very long comments (GitHub at 65,536 characters); keep headroom. */
export const MAX_COMMENT_CHARS = 60_000;
export const MARKER_PREFIX = '<!-- rangefinder:review v1 ';
const MAX_MARKER_CHARS = 2_000;
const MAX_LISTED = 20;

const sha = z
  .string()
  .regex(/^[0-9a-f]{7,64}$/)
  .nullable();
const pr = z.number().int().positive().nullable();

export const ReviewMarkerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('summary'),
    pr,
    head: sha,
    findings: z.number().int().min(0).max(10_000),
    modelPass: z.enum(['ran', 'skipped', 'failed']),
  }),
  z.strictObject({
    kind: z.literal('finding'),
    pr,
    head: sha,
    id: z.string().regex(/^[HMLDN][1-9][0-9]{0,2}$/),
    risk: z.enum(RISKS),
    lens: z.enum(LENS_NAMES),
    file: z.string().min(1).max(MAX_PATH_CHARS),
    line: z.number().int().min(1),
  }),
]);
export type ReviewMarker = z.infer<typeof ReviewMarkerSchema>;

export interface InlineComment {
  path: string;
  /** The last line of the range, in the new version of the file. */
  line: number;
  /** The first line, when the finding covers more than one. */
  startLine?: number;
  body: string;
}

/**
 * The marker line. Its JSON never holds a raw "<" or ">", so nothing inside it can end the HTML
 * comment early, whatever a path or a title contains.
 */
function markerLine(marker: ReviewMarker): string {
  const json = JSON.stringify(marker).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `${MARKER_PREFIX}${json} -->`;
}

/**
 * Reads the marker of a comment this package rendered, or null. Only a marker on the very first line
 * counts, so marker-like text further down a comment (quoted from a diff, say) is never mistaken for one.
 */
export function parseReviewMarker(body: unknown): ReviewMarker | null {
  if (typeof body !== 'string' || !body.startsWith(MARKER_PREFIX)) return null;
  const firstLine = body.slice(0, MAX_MARKER_CHARS).split(/\r?\n/, 1)[0] ?? '';
  if (!firstLine.endsWith(' -->')) return null;
  try {
    const parsed = ReviewMarkerSchema.safeParse(
      JSON.parse(firstLine.slice(MARKER_PREFIX.length, -' -->'.length)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const ZERO_WIDTH = '\u200b';

/**
 * Makes text from the model or the diff safe to place in a comment. It cannot open a tag or open or
 * close an HTML comment (which could hide the rest of the comment from the reader), cannot spell the
 * marker, cannot notify people by mentioning them, and cannot become a link, an image or a reference
 * to another issue: a comment from Rangefinder must never carry somebody else's "click here". A zero-width space is put inside each such sequence, so the
 * text reads the same to a person, in prose and in code blocks alike.
 */
export function neutralise(text: string): string {
  return (
    text
      // A character reference (&commat; &#64;) is turned back into its character by the code host, after
      // which it would be a mention or a reference like any other. Broken here, it stays as written.
      .replace(/&(?=#|[A-Za-z][A-Za-z0-9]*;)/g, `&${ZERO_WIDTH}`)
      // A tag or a comment needs a name, a slash or a bang straight after the bracket. "a < b" is left alone.
      .replace(/<(?=[A-Za-z/!?])/g, `<${ZERO_WIDTH}`)
      .replace(/--(!?)>/g, `--${ZERO_WIDTH}$1>`)
      .replace(/rangefinder:review/gi, (match) => `${match.slice(0, 11)}${ZERO_WIDTH}${match.slice(11)}`)
      .replace(/(^|[^A-Za-z0-9_])@(?=[A-Za-z0-9])/g, `$1@${ZERO_WIDTH}`)
      // Links and images, inline or by reference: all of them need a bracket closed against "(", "[" or ":".
      .replace(/\](?=[([:])/g, `]${ZERO_WIDTH}`)
      .replace(/!(?=\[)/g, `!${ZERO_WIDTH}`)
      // Bare addresses, which the code host would link on its own.
      .replace(/:\/\//g, `:${ZERO_WIDTH}//`)
      .replace(/\bwww\./gi, (match) => `${match.slice(0, 3)}${ZERO_WIDTH}.`)
      // "#12" and "owner/repo#12" would link to, and leave a notice on, another issue or pull request.
      .replace(/#(?=\d)/g, `#${ZERO_WIDTH}`)
  );
}

/** Model prose placed as a block: neutralised, and with any code fence it left open closed again. */
function block(text: string): string {
  const safe = neutralise(text);
  const fences = safe.split('\n').filter((line) => /^\s*(?:```|~~~)/.test(line)).length;
  return fences % 2 === 1 ? `${safe}\n\`\`\`` : safe;
}

const oneLine = (text: string, max = 200): string => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** Text for a table cell or a list item: one line, with nothing that could break out of it. */
function cell(text: string, max = 200): string {
  return neutralise(oneLine(text, max)).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/</g, '&lt;');
}

/** A path or an id as inline code. */
function code(text: string, max = 200): string {
  return `\`${cell(text.replace(/`/g, "'"), max)}\``;
}

const RISK_LABEL: Record<Risk, string> = {
  high: 'HIGH',
  medium: 'MEDIUM',
  low: 'LOW',
  design: 'DESIGN',
  nit: 'NIT',
};

function cap(body: string): string {
  if (body.length <= MAX_COMMENT_CHARS) return body;
  const note = '\n\n_Cut by Rangefinder to fit the comment size limit._';
  return body.slice(0, MAX_COMMENT_CHARS - note.length) + note;
}

function location(finding: Finding): string {
  if (!finding.file) return 'the change';
  if (!finding.lines) return code(finding.file);
  const { start, end } = finding.lines;
  return code(`${finding.file}:${start}${end > start ? `-${end}` : ''}`, MAX_PATH_CHARS);
}

function footer(finding: Finding): string {
  const bits = [`Lens: ${finding.lens}`, `Layer ${finding.layer}: ${REVIEW_LAYERS[finding.layer]}`];
  if (finding.exampleIds?.length)
    bits.push(`Examples: ${finding.exampleIds.map((id) => code(id, 100)).join(', ')}`);
  if (finding.planTaskId) bits.push(`Plan task: ${code(finding.planTaskId, 40)}`);
  bits.push('Advice from a model. A person decides what to do with it.');
  return `<sub>${bits.join(' · ')}</sub>`;
}

/** What the disproving pass made of a finding, in one line. Nothing when that pass did not run. */
function checkLine(finding: Finding): string {
  if (finding.check === 'stands')
    return `Checked: it stands.${finding.checkNote ? ` ${cell(finding.checkNote, 400)}` : ''}`;
  if (finding.check === 'argued-against')
    return `A second check argued against this: ${cell(finding.checkNote ?? 'no reason was given', 400)} It is still a finding: the second check does not remove a medium or high finding. You decide.`;
  if (finding.check === 'not-confirmed')
    return `Not confirmed: a second check could not tell.${finding.checkNote ? ` ${cell(finding.checkNote, 400)}` : ''}`;
  if (finding.check === 'not-checked') return 'Not checked: no second check was made of this finding.';
  return '';
}

function findingText(finding: Finding): string[] {
  const lines = [block(finding.body), ''];
  if (finding.action) lines.push('**Suggested action:**', '', block(finding.action), '');
  if (finding.outOfScope) {
    lines.push(
      `The specification says this is out of scope (${cell(finding.outOfScope.id, 20)}): "${cell(finding.outOfScope.text, 300)}". Advice: say if it is meant.`,
      '',
    );
  }
  if (finding.beforeNote) lines.push(cell(finding.beforeNote, 600), '');
  const checked = checkLine(finding);
  if (checked) lines.push(checked, '');
  lines.push(footer(finding));
  return lines;
}

/** One comment for each finding that names lines of the diff. Findings without lines are in the summary. */
export function renderInlineComments(result: ReviewResult): InlineComment[] {
  const comments: InlineComment[] = [];
  for (const finding of result.findings) {
    if (!finding.file || !finding.lines) continue;
    const { start, end } = finding.lines;
    const marker = markerLine({
      kind: 'finding',
      pr: result.pullRequest.number,
      head: result.pullRequest.headSha,
      id: finding.id,
      risk: finding.risk,
      lens: finding.lens,
      file: finding.file,
      line: end,
    });
    const body = [
      marker,
      `### **${RISK_LABEL[finding.risk]}** \`${finding.id}\`: ${cell(finding.title)}`,
      '',
      ...findingText(finding),
    ].join('\n');
    comments.push({
      path: finding.file,
      line: end,
      ...(end > start ? { startLine: start } : {}),
      body: cap(body),
    });
  }
  return comments;
}

/**
 * What can truthfully be said of how the edited rules were used: judged by their earlier versions
 * only where a model ran and those versions were what it was given. Never claimed otherwise.
 * Plain text: file names are given as they are, for whoever shows it to make safe.
 */
export function rulesJudgedSaid(result: ReviewResult): string {
  if (result.modelPass.status !== 'ran')
    return 'No model read this change, so nothing was judged by these files: they are pointed out by rule.';
  const edited = result.rulesEdited ?? [];
  const unread = result.rulesUnread ?? [];
  const guidance = edited.some((r) => r.kind === 'guidance');
  const lint = edited.some((r) => r.kind === 'lint or config');
  const said: string[] = [];
  if (unread.length === 1) {
    said.push(
      `The earlier version of \`${unread[0]}\` could not be read, so the change was not judged by it as it stood before the change.`,
    );
  } else if (unread.length > 1) {
    const more = unread.length > 5 ? ` and ${unread.length - 5} more` : '';
    said.push(
      `The earlier versions of ${unread
        .slice(0, 5)
        .map((name) => `\`${name}\``)
        .join(
          ', ',
        )}${more} could not be read, so the change was not judged by them as they stood before the change.`,
    );
  }
  if (guidance && result.guidanceAt !== 'merge-base') {
    said.push(
      result.guidanceAt === 'base-branch'
        ? `The guidance files were read as they stand on the base branch now, which may not be how they stood when this change began${lint && unread.length === 0 ? '; the lint and config files were read as they stood before the change' : ''}.`
        : 'Which version of the guidance files the review was given is not known here, so nothing is claimed of them.',
    );
  }
  // A guidance file this change adds had no earlier version: nothing was judged by it "as it stood".
  const fresh = (result.rulesNew ?? []).filter((name) => !unread.includes(name));
  if (fresh.length > 0 && said.length === 0) {
    const more = fresh.length > 5 ? ` and ${fresh.length - 5} more` : '';
    const names = `${fresh
      .slice(0, 5)
      .map((name) => `\`${name}\``)
      .join(', ')}${more}`;
    said.push(
      `${names} ${fresh.length === 1 ? 'is' : 'are'} new in this change: there was no earlier version to judge the change by.`,
    );
    if (edited.length > fresh.length)
      said.push('The review judged the change by the other files as they stood before it.');
  }
  return said.length > 0
    ? said.join(' ')
    : 'The review judged the change by these files as they stood before it.';
}

/** A cut list says what it does not show. */
const andMore = (n: number | undefined): string[] =>
  n !== undefined && n > 0 ? [`- ...and ${n} more that ${n === 1 ? 'is' : 'are'} not listed here.`] : [];

/** What the second check did, in one sentence: how many it argued against, and how many low ones were folded. */
function secondCheckSaid(result: ReviewResult): string {
  const argued = result.findings.filter((f) => f.check === 'argued-against').length;
  const folded = (result.disproved?.length ?? 0) + (result.notShown?.disproved ?? 0);
  const parts: string[] = [];
  if (argued > 0)
    parts.push(
      `the second check argued against ${argued} of them, which ${argued === 1 ? 'is' : 'are'} still shown`,
    );
  if (folded > 0) parts.push(`${folded} low finding${folded === 1 ? ' was' : 's were'} folded as disproved`);
  if (parts.length === 0) return '';
  const said = parts.join(', and ');
  return ` ${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

/** Tests that look changed so that they pass: by rule, and said before anything else. */
function testsChangedLines(result: ReviewResult): string[] {
  const changes = result.testsChanged ?? [];
  if (changes.length === 0) return [];
  const listed = changes.slice(0, MAX_LISTED);
  const unlisted = changes.length - listed.length + (result.notShown?.testsChanged ?? 0);
  return [
    `### Tests changed (${changes.length + (result.notShown?.testsChanged ?? 0)})`,
    '',
    'Found by rule, with no model. A test changed so that the build passes is worth a look in itself.',
    '',
    ...listed.map((t) => `- ${code(t.line ? `${t.file}:${t.line}` : t.file)}: ${cell(t.text, 400)}`),
    ...andMore(unlisted),
    '',
  ];
}

/** The single summary comment: what the pre-scan found, what ran, and every finding in rank order. */
export function renderSummaryComment(result: ReviewResult): string {
  const { classification: c, findings, exampleCoverage, modelPass } = result;
  const signals = c.attentionSignals;
  const rotRisk = signals.shortcuts.filter((s) => s.rotRisk).length;
  const lines = [
    markerLine({
      kind: 'summary',
      pr: result.pullRequest.number,
      head: result.pullRequest.headSha,
      findings: findings.length,
      modelPass: modelPass.status,
    }),
    '## Rangefinder review',
    '',
    ...testsChangedLines(result),
    '**Pre-scan** (by rule, no model). Everything below points things out for the people reviewing; they decide what to do with each item.',
    '',
    '| Layer | Signal | Count |',
    '| :--- | :--- | :---: |',
    `| Contracts | public contract / schema files changed | ${c.contracts.length} |`,
    `| Flows | production flow files changed | ${c.flows.reduce((sum, f) => sum + f.files.length, 0)} |`,
    `| Tests | test files in the behavioural matrix | ${c.testMatrix.length} |`,
    `| Tests | source files changed with no changed test of the same name | ${c.untestedSources.length} |`,
    `| Attention | removed guards / unmentioned high-risk changes | ${signals.removedGuards.length} / ${signals.stealthChanges.length} |`,
    `| Attention | deliberate shortcuts (with no limit or trigger) | ${signals.shortcuts.length} (${rotRisk}) |`,
    `| Scope | files changed against the description's out-of-scope list | ${signals.specAlignment.negativeSpaceViolations.length} |`,
  ];
  if (exampleCoverage) {
    lines.push(
      `| Examples | named by a test changed here | ${exampleCoverage.covered.length} of ${exampleCoverage.total} |`,
    );
  }
  lines.push('');
  // Who is asked to look, by the tier of the task: said before anything else a person reads.
  if (result.route && result.route.lines.length > 0) {
    lines.push(
      '**Who is asked to look**',
      '',
      ...result.route.lines.slice(0, 4).map((l) => cell(l, 600)),
      '',
    );
  }
  // By rule: a change that edits what it is judged by. Said early, because it colours everything below.
  if (result.rulesEdited?.length) {
    lines.push(
      `**This change edits its own rules (${result.rulesEdited.length + (result.notShown?.rulesEdited ?? 0)})**`,
      '',
      ...result.rulesEdited.slice(0, MAX_LISTED).map((r) => `- ${code(r.file)} (${r.kind})`),
      ...andMore(Math.max(0, result.rulesEdited.length - MAX_LISTED) + (result.notShown?.rulesEdited ?? 0)),
      '',
      `${cell(rulesJudgedSaid(result), 900)} Looks like the change alters the rules it is held to: say if that is meant.`,
      '',
    );
  }
  if (result.diff.truncated) {
    lines.push('**The diff was too large to read whole. Part of it was not reviewed.**', '');
  } else if (c.size.large) {
    lines.push(
      `This is a large change for one review (${c.size.files} files, ${c.size.changedLines} changed lines).`,
      '',
    );
  }

  if (signals.humanFocusPrompts.length) {
    lines.push(
      '**Where to look first**',
      '',
      ...signals.humanFocusPrompts.map((p) => `- ${cell(p, 400)}`),
      '',
    );
  }

  if (result.hardRules.length) {
    lines.push(`### Hard-rule findings (${result.hardRules.length})`, '');
    for (const h of result.hardRules.slice(0, MAX_LISTED)) {
      lines.push(`- ${code(h.rule)} in ${code(h.line ? `${h.file}:${h.line}` : h.file)}: ${cell(h.detail)}`);
    }
    if (result.hardRules.length > MAX_LISTED)
      lines.push(`- ...and ${result.hardRules.length - MAX_LISTED} more`);
    lines.push('');
  } else {
    lines.push('No hard-rule findings.', '');
  }

  if (exampleCoverage?.uncovered.length) {
    const gaps = exampleCoverage.uncovered;
    lines.push(`**Examples with no test naming them in this change (${gaps.length}):**`, '');
    for (const g of gaps.slice(0, MAX_LISTED)) {
      lines.push(
        `- ${code(g.id, 100)}${g.reason === 'hollow-only' ? ' (only a test with no assertion)' : ''}`,
      );
    }
    if (gaps.length > MAX_LISTED) lines.push(`- ...and ${gaps.length - MAX_LISTED} more`);
    lines.push(
      '',
      '<sub>A slice built over several changes is expected to look partly uncovered in each one.</sub>',
      '',
    );
  }
  if (result.exampleNotes.length) {
    lines.push("**The model's reading of the examples**", '');
    for (const n of result.exampleNotes.slice(0, MAX_LISTED)) {
      lines.push(
        `- ${code(n.exampleId, 100)}: ${n.covered ? 'checked by a changed test' : 'not checked'}${n.note ? `. ${cell(n.note, 300)}` : ''}`,
      );
    }
    if (result.exampleNotes.length > MAX_LISTED)
      lines.push(
        `- ...and ${result.exampleNotes.length - MAX_LISTED} more examples that are not listed here.`,
      );
    lines.push('');
  }

  if (result.sliceTie) lines.push(cell(result.sliceTie, 400), '');
  if (result.specification?.status === 'used') {
    const { examples, outOfScope } = result.specification;
    lines.push(
      `**Checked against the specification:** ${examples} example${examples === 1 ? '' : 's'} and ${outOfScope} out-of-scope line${outOfScope === 1 ? '' : 's'}.`,
      '',
    );
  } else if (result.specification?.status === 'none') {
    lines.push(
      'This pull request could not be tied to a slice with a specification, so the change was not checked against one.',
      '',
    );
  }
  const run = selectedLensNames(result.lenses);
  lines.push(
    `**Lenses triggered (${run.length} of ${result.lenses.length}):** ${run.join(', ') || 'none'}`,
    '',
  );
  lines.push(
    modelPass.status === 'ran'
      ? `**Model pass:** ran. ${findings.length} finding(s), each one advice to check.${secondCheckSaid(result)}`
      : `**Model pass:** ${modelPass.status}. ${cell(modelPass.reason, 300)}`,
    '',
  );

  if (findings.length) {
    lines.push(
      `### Findings (${findings.length}), most severe first`,
      '',
      '| ID | Risk | Lens | Location | Finding |',
      '| :--- | :--- | :--- | :--- | :--- |',
      ...findings.map(
        (f) => `| \`${f.id}\` | ${RISK_LABEL[f.risk]} | ${f.lens} | ${location(f)} | ${cell(f.title)} |`,
      ),
      '',
    );
    if (findings.some((f) => f.check)) {
      lines.push(
        `**The second check of each finding** (a separate pass, starting fresh, asked to prove it wrong${result.disprovePass?.differentModel ? ', made by a different model than the one that raised them' : ''})`,
        '',
        ...findings.map((f) => `- \`${f.id}\` ${checkLine(f)}`),
        '',
      );
    }
    const unplaced = findings.filter((f) => !f.file || !f.lines);
    if (unplaced.length) {
      lines.push('### Findings with no line in the diff', '');
      let used = lines.join('\n').length;
      let shown = 0;
      for (const f of unplaced) {
        const entry = [
          `#### **${RISK_LABEL[f.risk]}** \`${f.id}\`: ${cell(f.title)} (${location(f)})`,
          '',
          ...findingText(f),
          '',
        ];
        const size = entry.join('\n').length + 1;
        // Leave room for the notes and the footer; what does not fit is counted, not silently lost.
        if (used + size > MAX_COMMENT_CHARS - 4_000) break;
        lines.push(...entry);
        used += size;
        shown += 1;
      }
      if (shown < unplaced.length)
        lines.push(`_...and ${unplaced.length - shown} more that did not fit here._`, '');
    }
  }

  // Nothing is silently dropped: what the second check disproved is listed, folded away, with why.
  if (result.disproved?.length) {
    lines.push(
      `<details><summary>Raised and disproved (${result.disproved.length + (result.notShown?.disproved ?? 0)})</summary>`,
      '',
      'The review raised these low findings, and a second check with a fresh start argued each to be wrong. They are folded here and not counted among the findings. A medium or high finding is never folded: it stays above with the argument shown.',
      '',
      ...result.disproved
        .slice(0, MAX_LISTED)
        .map(
          (d) =>
            `- **${RISK_LABEL[d.risk]}** ${cell(d.title)} (${d.file ? code(d.line ? `${d.file}:${d.line}` : d.file) : 'whole change'}). Why it is not so: ${cell(d.reason, 400)}`,
        ),
      ...andMore(Math.max(0, result.disproved.length - MAX_LISTED) + (result.notShown?.disproved ?? 0)),
      '',
      '</details>',
      '',
    );
  }

  // Only what this change introduced is a finding. The rest is here so that nothing is silently dropped.
  if (result.alreadyThere?.length) {
    lines.push(
      `<details><summary>Already there before this change (${result.alreadyThere.length + (result.notShown?.alreadyThere ?? 0)})</summary>`,
      '',
      "Checked by code: each is a low finding or a nit, and none of the lines it names lie in a part of the diff where this change added or removed anything. The review's view, not checked: that the fault was there before the change. A medium or high finding is never put here. These are not counted and nobody is asked to decide on them here.",
      '',
      ...result.alreadyThere
        .slice(0, MAX_LISTED)
        .map(
          (a) =>
            `- ${cell(a.title)} (${a.file ? code(a.line ? `${a.file}:${a.line}` : a.file) : 'whole change'}; said by ${a.saidBy}). ${cell(a.body, 400)}`,
        ),
      ...andMore(Math.max(0, result.alreadyThere.length - MAX_LISTED) + (result.notShown?.alreadyThere ?? 0)),
      '',
      '</details>',
      '',
    );
  }

  if (result.problems.length) {
    lines.push(
      '**Notes on this run**',
      '',
      ...result.problems.slice(0, MAX_LISTED).map((p) => `- ${cell(p, 300)}`),
      ...(result.problems.length > MAX_LISTED
        ? [`- ...and ${result.problems.length - MAX_LISTED} more notes that are not listed here.`]
        : []),
      '',
    );
  }
  if (result.pullRequest.headSha) lines.push(`<sub>Reviewed commit \`${result.pullRequest.headSha}\`</sub>`);
  return cap(lines.join('\n').trim());
}
