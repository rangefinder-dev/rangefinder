import { z } from 'zod';
import { PRESET_NAMES, presetTakesModel } from './presets.js';

/**
 * Any headless agent, run as a command. The config says how to call it: either `command`, written
 * out, or `preset`, the name of a harness whose flags are kept in presets.ts.
 *
 * In `command`, the first entry is the program. Later entries may contain:
 *   {prompt}      the prompt, as one argument
 *   {promptFile}  the path of a private file holding the prompt
 *   {workDir}     the private directory the agent runs in (it holds only that file)
 * With none of these, the prompt is sent on standard input. There is never a shell in between.
 *
 * `exploreCommand`, beside `command`, is how the same harness is run to read checked-out repos and
 * answer (drafting a plan needs this). It starts in a private, empty directory, never in a checkout;
 * every entry holding {dirs} is repeated once per directory; the prompt always arrives on standard
 * input. Writing one is a promise that the command can only read: Rangefinder cannot check that, so
 * whoever wrote the config vouches for it, and without one a hand-written command is never asked to
 * explore.
 */
export const CommandAgentConfigSchema = z
  .strictObject({
    kind: z.literal('command'),
    command: z
      .array(z.string().min(1))
      .min(1)
      .max(64)
      .refine((command) => !/\{(prompt|promptFile|workDir)\}/.test(command[0] ?? ''), {
        message: 'the first entry is the program to run and cannot be a placeholder',
      })
      .optional(),
    exploreCommand: z
      .array(z.string().min(1))
      .min(2)
      .max(64)
      .refine((command) => !(command[0] ?? '').includes('{'), {
        message: 'the first entry is the program to run and cannot be a placeholder',
      })
      .refine((command) => !command.some((entry) => /\{(prompt|promptFile|workDir)\}/.test(entry)), {
        message: 'takes only the {dirs} placeholder: the prompt is always sent on standard input',
      })
      .refine((command) => command.some((entry) => entry.includes('{dirs}')), {
        message: 'needs {dirs} where the directories to read go',
      })
      .optional(),
    /**
     * How the same harness is run to edit files in a worktree handed to it (Hand to agent). It
     * starts in a private, empty directory, never in a checkout or the worktree; every entry
     * holding {worktree} has the worktree's directory put in; the prompt always arrives on
     * standard input. Writing one is a promise that the command edits files in that directory and
     * nothing wider: Rangefinder cannot check that, so whoever wrote the config vouches for it.
     */
    editCommand: z
      .array(z.string().min(1))
      .min(2)
      .max(64)
      .refine((command) => !(command[0] ?? '').includes('{'), {
        message: 'the first entry is the program to run and cannot be a placeholder',
      })
      .refine((command) => !command.some((entry) => /\{(prompt|promptFile|workDir|dirs)\}/.test(entry)), {
        message: 'takes only the {worktree} placeholder: the prompt is always sent on standard input',
      })
      .refine((command) => command.some((entry) => entry.includes('{worktree}')), {
        message: 'needs {worktree} where the worktree directory goes',
      })
      .optional(),
    /**
     * Written by whoever wrote the config: a promise that `command` can do nothing but answer (no
     * tools, no edits, no network beyond its model). Rangefinder cannot check it. Without it, a
     * written-out command is not asked for a first diagnosis: the prompt is shown to be pasted.
     * A preset says for itself, and this is not read with one.
     */
    readOnly: z.boolean().optional(),
    /** A known harness, in place of `command`. */
    preset: z.enum(PRESET_NAMES).optional(),
    /**
     * The model the preset's harness should use. It becomes an argument, so it must look like a name:
     * starting with a letter or digit means it can never be read as a flag.
     */
    model: z
      .string()
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/,
        'must be a model name: letters, digits and . _ : / @ [ ] -, starting with a letter or digit',
      )
      .optional(),
    timeoutMs: z.number().int().min(1).max(900_000).default(180_000),
    /** The NAMES of environment variables the agent may see, beyond PATH, HOME and locale. */
    env: z
      .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable'))
      .max(50)
      .default([]),
    /** An answer is only ever read from the first 2 MB, so more is never useful. */
    maxOutputBytes: z.number().int().min(1).max(2_000_000).default(2_000_000),
  })
  .superRefine((config, ctx) => {
    if ((config.preset === undefined) === (config.command === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'give exactly one of "preset" or "command"',
      });
    }
    if (config.editCommand !== undefined && config.command === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['editCommand'],
        message: 'is used only beside "command": a preset knows its own, where it has one',
      });
    }
    if (config.exploreCommand !== undefined && config.command === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['exploreCommand'],
        message: 'is used only beside "command": a preset knows its own, where it has one',
      });
    }
    if (config.model === undefined) return;
    if (config.preset === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['model'],
        message: 'is used only with a preset: with "command", put the model among the arguments',
      });
    } else if (!presetTakesModel(config.preset)) {
      ctx.addIssue({
        code: 'custom',
        path: ['model'],
        message: `cannot be set with the ${config.preset} preset, which has no model flag here: write "command" out to choose a model`,
      });
    }
  });
export type CommandAgentConfig = z.infer<typeof CommandAgentConfigSchema>;
