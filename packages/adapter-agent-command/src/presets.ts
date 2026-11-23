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
  },
  /**
   * Antigravity, as in config/example.plan-check.yaml: from earlier work with it, not yet tried from
   * here. It takes the prompt as an argument, so the prompt can be seen by other users of the same
   * machine in the process list while it runs, and a very long prompt is refused.
   */
  antigravity: {
    command: [
      'agy',
      '--add-dir',
      '{workDir}',
      '--mode',
      'plan',
      '--sandbox',
      '--disable-slash-commands',
      '--output-format',
      'json',
      '--print-timeout',
      '170s',
      '-p',
      '{prompt}',
    ],
    modelFlag: null,
  },
} as const satisfies Record<string, Preset>;

export type PresetName = keyof typeof PRESETS;
export const PRESET_NAMES = Object.keys(PRESETS) as [PresetName, ...PresetName[]];

/** Whether the preset has a flag for naming a model. */
export const presetTakesModel = (preset: PresetName): boolean => PRESETS[preset].modelFlag !== null;

/** The command a preset stands for: the program first, then its arguments. A model the preset cannot pass is left out. */
export function expandPreset(preset: PresetName, model?: string): string[] {
  const { command, modelFlag }: Preset = PRESETS[preset];
  return model !== undefined && modelFlag !== null ? [...command, modelFlag, model] : [...command];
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
