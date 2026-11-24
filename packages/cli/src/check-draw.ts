import type { CheckReport, CheckSection } from './check.js';

/**
 * How the report of `rangefinder check` is drawn as text: a mark and a colour on each line, a
 * status on each heading, and a summary at the end.
 *
 * This only draws what the check found. It decides nothing, reads nothing and adds no words of its
 * own beyond the marks and the summary, so `--json`, the exit code and what a section says are
 * all untouched by it. Colour never carries meaning alone: every colour sits on a mark or a word,
 * so the text reads the same piped to a file, in a terminal with no colour, or to someone who
 * cannot tell red from green.
 */

/** What decides whether to colour: the flag if one was given, then the environment, then the terminal. */
export interface ColourChoice {
  /** `--color` is true, `--no-color` is false, neither is undefined. */
  flag?: boolean | undefined;
  env: Record<string, string | undefined>;
  /** Whether the text goes to a terminal. Unknown is taken as not: a pipe must never be given codes. */
  isTTY?: boolean | undefined;
}

/**
 * Whether to colour. A flag wins over everything. Then FORCE_COLOR (0 is off, anything else on),
 * then NO_COLOR and TERM=dumb (off), then whether the text goes to a terminal. A variable that is
 * set but empty says nothing, which is how https://no-color.org words it.
 */
export function useColour({ flag, env, isTTY }: ColourChoice): boolean {
  if (flag !== undefined) return flag;
  const forced = env.FORCE_COLOR;
  // Before NO_COLOR, as Node itself has it: asking for colour is the more deliberate of the two.
  if (forced !== undefined && forced !== '') return forced !== '0';
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb') return false;
  return isTTY === true;
}

// Characters that move a cursor or end a line anywhere, which a name from outside may hold.
const SPACING = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
// Every other control character (the escape that starts a colour or a terminal command among
// them, and the one-character form of it at U+009B), and the marks that reorder text on screen so
// that a line reads as something it is not.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text as it may be printed: with nothing in it that a terminal would act on. Most of what a check
 * says holds a name from outside (a status, a repo, a path, a cause), and the drawing cannot tell
 * which words those are, so every word goes through here, colour on or off. Rangefinder's own
 * words hold none of these characters, so they come out as they went in.
 */
export function printable(text: string): string {
  return String(text).replace(SPACING, ' ').replace(UNPRINTABLE, '');
}

type Kind = 'sound' | 'warning' | 'problem' | 'information';

/** Glyphs found in the fonts of common terminals; the words beside them say the same without them. */
const MARK: Record<Kind, string> = { sound: '✓', warning: '!', problem: '✗', information: '-' };
const GREEN = 32;
const AMBER = 33;
const RED = 31;
const DIM = 2;
const TINT: Record<Kind, number> = { sound: GREEN, warning: AMBER, problem: RED, information: DIM };

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** A line the check wrote as a warning: it says so in its first word. */
const isWarning = (line: string): boolean => line.startsWith('Warning:');

/**
 * What a line under a heading is. The check marks its own lines in words, and those words are read
 * here: "Warning:" is a warning, "Note:" is information, and so is a line saying something is off,
 * was not tested, tried, read, checked or available, or that nothing was done or shown: true and
 * worth knowing, but not a thing found to be sound. Everything in a section that is not configured is information. The rest was tried and
 * worked.
 */
function kindOf(line: string, section: CheckSection): Kind {
  if (isWarning(line)) return 'warning';
  if (section.status === 'not configured') return 'information';
  if (
    line.startsWith('Note:') ||
    /\bnot (?:tested|tried|read|checked|available)\b|\b(?:is|are) off\b|\bNothing\b/i.test(line)
  ) {
    return 'information';
  }
  return 'sound';
}

/** The report as lines of text, one block per section and a summary after them. */
export function drawCheck(report: CheckReport, options: { colour?: boolean } = {}): string[] {
  const paint = (code: number, text: string): string =>
    options.colour ? `\u001b[${code}m${text}\u001b[0m` : text;
  /** A line with its mark. Information is dim to its end; anything else keeps its words plain to read. */
  const marked = (kind: Kind, text: string): string =>
    kind === 'information'
      ? `  ${paint(DIM, `${MARK[kind]} ${text}`)}`
      : `  ${paint(TINT[kind], MARK[kind])} ${text}`;

  const out: string[] = [];
  const problems: string[] = [];
  const warnings: string[] = [];
  const count = { passed: 0, warned: 0, failed: 0, skipped: 0 };
  for (const one of report.sections) {
    const title = printable(one.title);
    const lines = one.lines.map(printable);
    const warned = lines.filter(isWarning);
    // The words a heading has always had, so that what is grepped for is still there; a section
    // that is sound but warns of something says so after them.
    const [tint, status] =
      one.status === 'problem'
        ? [RED, 'problem']
        : one.status === 'not configured'
          ? [DIM, 'not configured']
          : warned.length > 0
            ? [AMBER, `ok, with ${plural(warned.length, 'warning')}`]
            : [GREEN, 'ok'];
    if (one.status === 'problem') count.failed += 1;
    else if (one.status === 'not configured') count.skipped += 1;
    else if (warned.length > 0) count.warned += 1;
    else count.passed += 1;

    out.push(`${paint(1, title)}: ${paint(tint, status)}`);
    for (const line of lines) out.push(marked(kindOf(line, one), line));
    for (const line of warned) warnings.push(marked('warning', `${title}: ${line}`));
    for (const problem of one.problems) {
      const message = printable(problem.message);
      // A fix may run over several lines (lines to paste, say): each stays under the first.
      const [first = '', ...others] = problem.fix.split('\n').map(printable);
      out.push(marked('problem', `Problem: ${message}`));
      out.push(`    To fix: ${first}`);
      for (const line of others) out.push(`      ${line}`);
      // Said again at the end with its next step, so nobody scrolls back to find what failed.
      problems.push(marked('problem', `${title}: ${message}`), `    To fix: ${first}`);
    }
    out.push('');
  }

  out.push(
    `Summary: ${plural(count.passed, 'section')} passed, ${count.warned} with warnings, ` +
      `${count.failed} with problems, ${count.skipped} not configured.`,
    ...problems,
    ...warnings,
  );
  const bad = report.sections.filter((s) => s.status === 'problem');
  out.push(
    bad.length > 0
      ? `${plural(bad.length, 'section needs', 'sections need')} attention: ${bad.map((s) => printable(s.title)).join(', ')}.`
      : warnings.length > 0
        ? `Nothing checked is a problem; ${plural(warnings.length, 'warning is', 'warnings are')} listed above.`
        : 'Nothing checked needs attention.',
  );
  return out;
}
