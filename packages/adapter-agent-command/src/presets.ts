/**
 * Known harnesses, so a person does not have to assemble flags. Adding one is one entry here.
 *
 * Only harnesses whose help text someone on this project has read belong in the table: a guessed
 * flag is worse than none, and any harness can be run by writing its `command` out in the config.
 */
interface Preset {
  /**
   * Whether the harness, run with the flags of `command`, is known to be unable to do anything but
   * answer (no tools, no edits). Only true where someone here has read what the flags do.
   */
  readonly readOnly: boolean;
  /** The program, then its arguments. Placeholders work as they do in `command`. */
  readonly command: readonly string[];
  /** The flag that precedes a model's name, or null when nobody here has read what it is. */
  readonly modelFlag: string | null;
  /**
   * How the harness is run to read checked-out repos and answer, or null when nobody here has
   * verified a way to run it that can read and do nothing else. It starts in a private, empty
   * directory; `extraDirFlag` precedes every directory it is given. The prompt always goes on
   * standard input.
   */
  readonly explore: { readonly command: readonly string[]; readonly extraDirFlag: string } | null;
  /**
   * How the harness is run to edit files in a worktree handed to it (Hand to agent), or null when
   * nobody here has verified a way to run it that edits and can do nothing wider. It starts in a
   * private, empty directory and the worktree follows `extraDirFlag`; the prompt goes on standard
   * input. `runsCommands` says whether the agent can run commands at all.
   */
  readonly edit: {
    readonly command: readonly string[];
    readonly extraDirFlag: string;
    readonly runsCommands: boolean;
  } | null;
}

/**
 * The version of Claude Code whose `claude --help` the claude-code preset's flags were read from.
 * An older version may not know some of them (`--safe-mode` and `--permission-prompts` are the
 * newest) and will then refuse to start, which shows as the agent exiting with an error.
 */
export const CLAUDE_CODE_FLAGS_READ_FROM = '2.1.330';

const PRESETS = {
  /**
   * Claude Code in print mode, flags as `claude --help` (CLAUDE_CODE_FLAGS_READ_FROM) gives them.
   * With no placeholder the prompt goes on standard input, so its length is no matter. The seal:
   *   --tools ""                  the model has no tools at all
   *   --permission-prompts none   anything that would still ask for permission is denied
   *   --safe-mode                 no CLAUDE.md, skills, plugins, hooks, MCP servers, custom commands
   *                               or agents of the person's own, while sign-in works as usual
   * Not `--bare`: it would skip the sign-in a person has already done.
   */
  'claude-code': {
    readOnly: true,
    command: [
      'claude',
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--no-session-persistence',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--permission-mode',
      'plan',
      '--permission-prompts',
      'none',
      '--safe-mode',
    ],
    modelFlag: '--model',
    /**
     * The same seal as above with one thing let in: `--tools "Read Grep Glob"` leaves the model
     * three built-in tools, all of which only read. There is no Bash, no Edit, no Write and no web
     * tool for it to call. The space-separated form is the one the reference shows
     * (`--tools "Bash Read"`).
     *
     * It never starts inside a checkout. A checkout's files are whatever was last pulled, and a
     * harness takes settings, hooks, instructions and MCP servers from the directory it starts in.
     * So it starts in a private, empty temporary directory (as `run` does) and every checkout is
     * passed with `--add-dir <dir>`. The Claude Code CLI reference says `--add-dir` grants file
     * access to a directory, and that most `.claude/` configuration is not discovered from
     * directories added that way: that is the reason for the arrangement. Read from the online CLI
     * reference, 2026-11-24, not run.
     *
     * What is NOT known: whether Claude Code confines the three tools to the directories it is
     * given. Nothing here assumes it does: docs/plan-check.md, "Prove it before you trust it", has
     * the steps for a person to find out.
     *
     * The rest of the seal is the plain command's, read from `claude --help` of
     * CLAUDE_CODE_FLAGS_READ_FROM.
     * NOT RUN: nobody on this project has run this command against a real Claude Code.
     */
    explore: {
      command: [
        'claude',
        '-p',
        '--output-format',
        'json',
        '--tools',
        'Read Grep Glob',
        '--no-session-persistence',
        '--disable-slash-commands',
        '--strict-mcp-config',
        '--permission-mode',
        'plan',
        '--permission-prompts',
        'none',
        '--safe-mode',
      ],
      extraDirFlag: '--add-dir',
    },
    /**
     * Hand to agent: the exploring seal with two tools let in beside the three that read: `Edit`
     * and `Write`, which change files, and `--permission-mode acceptEdits` in place of `plan`, so
     * that an edit is not asked for. There is still no Bash, so the agent can run nothing, commit
     * nothing and push nothing; it leaves its changes in the files. It starts in a private, empty
     * directory and is given the worktree with `--add-dir`, as exploring is given checkouts.
     * `acceptEdits` is a permission mode of Claude Code's documented set; the rest of the seal is
     * read from `claude --help` of CLAUDE_CODE_FLAGS_READ_FROM. NOT RUN: nobody on this project
     * has run this command against a real Claude Code, and whether it can write to a directory it
     * was given only by `--add-dir` is not known.
     */
    edit: {
      command: [
        'claude',
        '-p',
        '--output-format',
        'json',
        '--tools',
        'Read Grep Glob Edit Write',
        '--no-session-persistence',
        '--disable-slash-commands',
        '--strict-mcp-config',
        '--permission-mode',
        'acceptEdits',
        '--permission-prompts',
        'none',
        '--safe-mode',
      ],
      extraDirFlag: '--add-dir',
      runsCommands: false,
    },
  },
  /**
   * Antigravity, as in config/example.plan-check.yaml. Its flags, `--model` among them, are as its own
   * `agy --help` lists them (read on 2026-11-23); its first run from Rangefinder showed that
   * `--mode plan` does nothing beside `--disable-slash-commands` (agy says so), so it is not passed.
   * What keeps it from changing anything is `--sandbox` and the empty, private working directory. It takes the prompt as an argument, so the prompt can be seen by other users of the same
   * machine in the process list while it runs, and a very long prompt is refused.
   */
  antigravity: {
    readOnly: false,
    command: [
      'agy',
      '--add-dir',
      '{workDir}',
      '--sandbox',
      '--disable-slash-commands',
      '--output-format',
      'json',
      '--print-timeout',
      '170s',
      '-p',
      '{prompt}',
    ],
    modelFlag: '--model',
    // Nobody here has verified a mode of this harness that can read a checkout and change nothing.
    explore: null,
    // Nobody here has verified a mode of this harness that edits files in a directory and can do
    // nothing wider: its sandbox is not known to confine writes. Hand to agent uses "paste" for it.
    edit: null,
  },
} as const satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;
export const PRESET_NAMES = Object.keys(PRESETS) as [PresetName, ...PresetName[]];

/** Whether the preset has a flag for naming a model. */
export const presetTakesModel = (preset: PresetName): boolean => PRESETS[preset].modelFlag !== null;

/** The command a preset stands for: the program first, then its arguments. A model the preset cannot pass is left out. */
export function expandPreset(preset: PresetName, model?: string): string[] {
  const { command, modelFlag }: Preset = PRESETS[preset];
  if (model === undefined || modelFlag === null) return [...command];
  // Straight after the program, ahead of the prompt: some parsers stop reading flags at the first
  // argument that is not one.
  const [program = '', ...rest] = command;
  return [program, modelFlag, model, ...rest];
}

/** The command a command-agent config asks for, whether written out or named by a preset. */
export function resolveCommand(config: {
  command?: readonly string[] | undefined;
  preset?: PresetName | undefined;
  model?: string | undefined;
}): string[] {
  if (config.preset !== undefined) return expandPreset(config.preset, config.model);
  return [...(config.command ?? [])];
}

/**
 * Whether this agent is vouched for as unable to do more than answer. Only through a preset whose
 * flags are known to remove its tools, or `readOnly: true` written by whoever wrote the config:
 * that is their promise, and Rangefinder cannot check it.
 */
export function isVouchedReadOnly(config: {
  preset?: PresetName | undefined;
  readOnly?: boolean | undefined;
}): boolean {
  if (config.preset !== undefined) return (PRESETS[config.preset] as Preset).readOnly;
  return config.readOnly === true;
}

/** What marks, in a hand-written `exploreCommand`, where the directories go. */
export const DIRS_PLACEHOLDER = '{dirs}';

type ExploreConfig = {
  exploreCommand?: readonly string[] | undefined;
  preset?: PresetName | undefined;
  model?: string | undefined;
};

/** Whether this config can run its harness to read directories and answer, read-only. */
export function canExplore(config: ExploreConfig): boolean {
  if (config.preset !== undefined) return (PRESETS[config.preset] as Preset).explore !== null;
  return config.exploreCommand !== undefined;
}

/**
 * The command that explores the given directories, or null when the config offers none. With a
 * preset, every directory follows the preset's flag for one. Written out, every
 * entry holding {dirs} is repeated once for each directory, so `{dirs}` gives each as an argument
 * of its own and `--dir={dirs}` gives a flag for each. A directory is only ever a whole argument or
 * the end of one: there is no shell, and nothing in it is read as a flag by Rangefinder.
 */
export function resolveExploreCommand(config: ExploreConfig, dirs: readonly string[]): string[] | null {
  if (config.preset !== undefined) {
    const { explore, modelFlag }: Preset = PRESETS[config.preset];
    if (explore === null) return null;
    const [program = '', ...rest] = explore.command;
    const model = config.model !== undefined && modelFlag !== null ? [modelFlag, config.model] : [];
    return [program, ...model, ...rest, ...dirs.flatMap((dir) => [explore.extraDirFlag, dir])];
  }
  if (config.exploreCommand === undefined) return null;
  return config.exploreCommand.flatMap((entry) =>
    entry.includes(DIRS_PLACEHOLDER) ? dirs.map((dir) => entry.split(DIRS_PLACEHOLDER).join(dir)) : [entry],
  );
}

/** What marks, in a hand-written `editCommand`, where the worktree's directory goes. */
export const WORKTREE_PLACEHOLDER = '{worktree}';

type EditConfig = {
  editCommand?: readonly string[] | undefined;
  preset?: PresetName | undefined;
  model?: string | undefined;
};

/** Whether this config can be handed work to edit in a worktree: a preset with an editing mode, or an editCommand someone vouches for. */
export function canEdit(config: EditConfig): boolean {
  if (config.preset !== undefined) return (PRESETS[config.preset] as Preset).edit !== null;
  return config.editCommand !== undefined;
}

/**
 * Whether an agent run this way can run commands (tests, git). A preset says so; a command
 * written out is taken to, since Rangefinder cannot tell what it can do.
 */
export function editRunsCommands(config: EditConfig): boolean {
  if (config.preset !== undefined) return (PRESETS[config.preset] as Preset).edit?.runsCommands === true;
  return config.editCommand !== undefined;
}

/**
 * The command that edits the given worktree, or null when the config offers none. With a preset
 * the directory follows the preset's flag; written out, every entry holding {worktree} has it put
 * in. The directory is a whole argument or the end of one: there is no shell.
 */
export function resolveEditCommand(config: EditConfig, worktree: string): string[] | null {
  if (config.preset !== undefined) {
    const { edit, modelFlag }: Preset = PRESETS[config.preset];
    if (edit === null) return null;
    const [program = '', ...rest] = edit.command;
    const model = config.model !== undefined && modelFlag !== null ? [modelFlag, config.model] : [];
    return [program, ...model, ...rest, edit.extraDirFlag, worktree];
  }
  if (config.editCommand === undefined) return null;
  return config.editCommand.map((entry) => entry.split(WORKTREE_PLACEHOLDER).join(worktree));
}
