/**
 * Does the change edit the rules it is judged by? By rule, from the paths alone: the repo's own
 * guidance for people and agents, and its lint, type-check, format and test-runner configuration.
 * The review judges by those files as they stood before the change, and says that the change edits
 * them: that is worth a reviewer's eye whatever the edit is.
 */

export type RulesKind = 'guidance' | 'lint or config';

export interface RulesEdited {
  file: string;
  kind: RulesKind;
}

export const MAX_RULES_EDITED = 20;

const GUIDANCE = [
  /^\.rangefinder\/[^/]+\.md$/i,
  /(^|\/)(AGENTS|CLAUDE|GEMINI|CONTRIBUTING)\.md$/,
  /(^|\/)\.cursorrules$/,
  /(^|\/)\.cursor\/rules\//,
  /^\.github\/copilot-instructions\.md$/,
];
const LINT_OR_CONFIG = [
  /(^|\/)biome\.jsonc?$/,
  /(^|\/)\.eslintrc(\.[a-z]+)?$/,
  /(^|\/)eslint\.config\.[cm]?[jt]s$/,
  /(^|\/)\.eslintignore$/,
  /(^|\/)tsconfig(\.[A-Za-z0-9_-]+)?\.json$/,
  /(^|\/)\.prettierrc(\.[a-z]+)?$/,
  /(^|\/)prettier\.config\.[cm]?[jt]s$/,
  /(^|\/)\.editorconfig$/,
  /(^|\/)(vitest|jest|playwright|cypress)\.config\.[cm]?[jt]sx?$/,
  /(^|\/)(ruff|\.ruff)\.toml$/,
  /(^|\/)(\.flake8|\.pylintrc|mypy\.ini|setup\.cfg|tox\.ini|pytest\.ini)$/,
  /(^|\/)\.golangci\.ya?ml$/,
  /(^|\/)\.rubocop\.ya?ml$/,
  /(^|\/)(checkstyle|pmd|detekt)[A-Za-z0-9_.-]*\.(xml|ya?ml)$/,
  /(^|\/)\.stylelintrc(\.[a-z]+)?$/,
];

export function rulesKindOf(path: string): RulesKind | null {
  if (GUIDANCE.some((re) => re.test(path))) return 'guidance';
  if (LINT_OR_CONFIG.some((re) => re.test(path))) return 'lint or config';
  return null;
}

/** The rules files a change touches, in the order the diff has them, and how many there are in all. */
export function rulesEditedIn(files: readonly { path: string; oldPath?: string | null | undefined }[]): {
  rules: RulesEdited[];
  total: number;
} {
  const found: RulesEdited[] = [];
  let total = 0;
  for (const file of files) {
    const kind = rulesKindOf(file.path) ?? (file.oldPath ? rulesKindOf(file.oldPath) : null);
    if (!kind) continue;
    total += 1;
    if (found.length < MAX_RULES_EDITED) found.push({ file: file.path, kind });
  }
  return { rules: found, total };
}

/** The rules files a change touches: at most MAX_RULES_EDITED. A renamed file counts under either name. */
export function rulesEditedBy(
  files: readonly { path: string; oldPath?: string | null | undefined }[],
): RulesEdited[] {
  return rulesEditedIn(files).rules;
}
