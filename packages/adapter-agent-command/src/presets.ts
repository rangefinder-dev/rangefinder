/**
 * Known harnesses, so a person does not have to assemble flags. Adding one is one entry here.
 *
 * Only harnesses whose help text someone on this project has read belong in the table: a guessed
 * flag is worse than none, and any harness can be run by writing its `command` out in the config.
 */
interface Preset {
  /** The program, then its arguments. Placeholders work as they do in `command`. */
  readonly command: readonly string[];
  /** The flag that precedes a model's name, or null when nobody here has read what it is. */
  readonly modelFlag: string | null;
  /**
   * How the harness is run to read checked-out repos and answer, or null when nobody here has
   * verified a way to run it that can read and do nothing else. It starts in the first directory;
   * `extraDirFlag` precedes each of the others. The prompt always goes on standard input.
   */
  readonly explore: { readonly command: readonly string[]; readonly extraDirFlag: string } | null;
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
     * tool for it to call, so there is nothing to deny. `--add-dir <dir>` adds each directory after
     * the first, which is the working directory.
     *
     * Where the flags come from: `--tools` and the rest of the seal are the plain command's, read
     * from `claude --help` of CLAUDE_CODE_FLAGS_READ_FROM. That `--tools` takes a list of built-in
     * tool names and that `--add-dir` adds a working directory are as the Claude Code CLI reference
     * gives them; the version of the reference was not recorded when this was written.
     * NOT RUN: nobody on this project has run this command against a real Claude Code. The first
     * real draft is its test.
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
  },
  /**
   * Antigravity, as in config/example.plan-check.yaml. Its flags, `--model` among them, are as its own
   * `agy --help` lists them (read on 2026-11-23); its first run from Rangefinder showed that
   * `--mode plan` does nothing beside `--disable-slash-commands` (agy says so), so it is not passed.
   * What keeps it from changing anything is `--sandbox` and the empty, private working directory. It takes the prompt as an argument, so the prompt can be seen by other users of the same
   * machine in the process list while it runs, and a very long prompt is refused.
   */
  antigravity: {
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
 * preset, each directory after the first follows the preset's flag for one. Written out, every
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
    return [program, ...model, ...rest, ...dirs.slice(1).flatMap((dir) => [explore.extraDirFlag, dir])];
  }
  if (config.exploreCommand === undefined) return null;
  return config.exploreCommand.flatMap((entry) =>
    entry.includes(DIRS_PLACEHOLDER) ? dirs.map((dir) => entry.split(DIRS_PLACEHOLDER).join(dir)) : [entry],
  );
}
