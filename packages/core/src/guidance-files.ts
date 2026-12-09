/**
 * Standing guidance: the files a repo keeps to tell its people and its agents how to work. By
 * path alone, so it is the same everywhere it is asked (the review of a pull request, the plan
 * check). A change to any of them is always high tier, however small: it changes the rules every
 * later change is judged by.
 */
const GUIDANCE = [
  /^\.rangefinder\/[^/]+\.md$/i,
  /(^|\/)(AGENTS|CLAUDE|GEMINI|CONTRIBUTING)\.md$/,
  /(^|\/)\.cursorrules$/,
  /(^|\/)\.cursor\/rules\//,
  /^\.github\/copilot-instructions\.md$/,
];

/** Whether a path in a repo is standing guidance. */
export function isGuidanceFile(path: string): boolean {
  const slashed = path.replace(/\\/g, '/');
  return GUIDANCE.some((re) => re.test(slashed));
}
