import { z } from 'zod';

/**
 * Any headless agent, run as a command. No harness is named in code: the config says how to call it.
 *
 * In `command`, the first entry is the program. Later entries may contain:
 *   {prompt}      the prompt, as one argument
 *   {promptFile}  the path of a private file holding the prompt
 *   {workDir}     the private directory the agent runs in (it holds only that file)
 * With none of these, the prompt is sent on standard input. There is never a shell in between.
 */
export const CommandAgentConfigSchema = z.strictObject({
  kind: z.literal('command'),
  command: z
    .array(z.string().min(1))
    .min(1)
    .max(64)
    .refine((command) => !/\{(prompt|promptFile|workDir)\}/.test(command[0] ?? ''), {
      message: 'the first entry is the program to run and cannot be a placeholder',
    }),
  timeoutMs: z.number().int().min(1).max(900_000).default(180_000),
  /** The NAMES of environment variables the agent may see, beyond PATH, HOME and locale. */
  env: z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable'))
    .max(50)
    .default([]),
  /** An answer is only ever read from the first 2 MB, so more is never useful. */
  maxOutputBytes: z.number().int().min(1).max(2_000_000).default(2_000_000),
});
export type CommandAgentConfig = z.infer<typeof CommandAgentConfigSchema>;
