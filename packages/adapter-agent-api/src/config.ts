import { z } from 'zod';

/** A variable NAME. A key does not fit the pattern, so one pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the key itself');

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

/**
 * Where the key may be sent: an https address, or a model server on this machine. No credentials
 * and no query, since either would put a secret in the config file.
 */
function isBaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !local) return false;
  return (
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    !value.includes('?') &&
    !value.includes('#')
  );
}

/**
 * A model reached over its HTTPS API: one request per prompt. It has no tools and reads nothing
 * but the prompt, which is all a check needs.
 */
export const ApiAgentConfigSchema = z
  .strictObject({
    kind: z.literal('api'),
    /**
     * The shape of the API. "openai-compatible" is the chat-completions shape that OpenAI, most
     * gateways and most local model servers speak.
     */
    provider: z.enum(['anthropic', 'openai-compatible']),
    /** The model's id, as the API names it. Required: no default is guessed. */
    model: z.string().regex(/^[^\p{Cc}]{1,200}$/u, 'must be a model id: one line of at most 200 characters'),
    /** The NAME of the environment variable that holds the API key. */
    apiKeyEnv: EnvNameSchema,
    /**
     * Where the API is. For "anthropic" the default is its own address. For "openai-compatible" it
     * is required and includes any path prefix, such as https://gateway.example/v1.
     */
    baseUrl: z
      .string()
      .max(300)
      // The message never repeats what was given: an address is where a credential gets pasted.
      .refine(
        isBaseUrl,
        'must be an https address with no credentials and no query (http is allowed only for localhost or 127.0.0.1)',
      )
      .optional(),
    /** The most the model may write. An answer cut off here is refused, since it cannot be validated. */
    maxOutputTokens: z.number().int().min(256).max(32_000).default(4000),
    timeoutMs: z.number().int().min(1).max(900_000).default(120_000),
  })
  .superRefine((config, ctx) => {
    if (config.provider === 'openai-compatible' && config.baseUrl === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message:
          'is required for openai-compatible: the address of the API, with its path, such as https://gateway.example/v1',
      });
    }
  });
export type ApiAgentConfig = z.infer<typeof ApiAgentConfigSchema>;
export type ApiProvider = ApiAgentConfig['provider'];

/** The address requests go to, without a trailing slash. */
export function apiBaseUrl(config: Pick<ApiAgentConfig, 'baseUrl'>): string {
  return (config.baseUrl ?? ANTHROPIC_BASE_URL).replace(/\/+$/, '');
}

/** The configuration or its environment is wrong. The message names the variable and never its value. */
export class ApiAgentConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiAgentConfigError';
  }
}
