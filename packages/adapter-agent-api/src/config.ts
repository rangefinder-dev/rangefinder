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
  // Before any parsing: a parser forgives spaces, treats "\" as "/" and reads "@" as the end of a
  // sign-in, so what it makes of such an address may not be what the person reading the config sees.
  if (/[\s\p{Cc}@\\]/u.test(value)) return false;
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

/** What is added to the base address for each request. */
export const REQUEST_PATHS = {
  anthropic: '/v1/messages',
  'openai-compatible': '/chat/completions',
} as const;
/** Endings a base address cannot have: it would then hold the request's path, or part of it, twice. */
const REQUEST_PATH_ENDINGS: Record<keyof typeof REQUEST_PATHS, readonly string[]> = {
  anthropic: ['/v1/messages', '/v1'],
  'openai-compatible': ['/chat/completions'],
};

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
        'must be an https address with no credentials, no query, no spaces and no "@" or "\\" (http is allowed only for localhost, 127.0.0.1 or [::1])',
      )
      // Kept as the parser read it, so what is checked here is exactly what requests are sent to.
      .transform((value) => {
        // A refused address still passes through here; it is left as it is, with its refusal.
        if (!isBaseUrl(value)) return value;
        const url = new URL(value);
        return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
      })
      .optional(),
    /**
     * The name the API gives the limit on its answer. Only for "openai-compatible", where newer
     * models take "max_completion_tokens" and refuse "max_tokens". The default is "max_tokens".
     */
    tokenLimitField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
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
    if (config.provider === 'anthropic' && config.tokenLimitField !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tokenLimitField'],
        message: 'is only for openai-compatible: the anthropic API has one name for the limit',
      });
    }
    // The adapter adds the request's own path. Given twice, every request would go to an address
    // that does not exist, and the 404 that came back would read as a missing model.
    const path =
      config.baseUrl !== undefined && isBaseUrl(config.baseUrl)
        ? new URL(config.baseUrl).pathname.toLowerCase()
        : '';
    const doubled = REQUEST_PATH_ENDINGS[config.provider].find((ending) => path.endsWith(ending));
    if (doubled !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: `must not end in ${doubled}: agent.baseUrl is the address before ${REQUEST_PATHS[config.provider]}, which is added to it for each request`,
      });
    }
  });
export type ApiAgentConfig = z.infer<typeof ApiAgentConfigSchema>;
export type ApiProvider = ApiAgentConfig['provider'];

/** The address requests go to, without a trailing slash. */
export function apiBaseUrl(config: Pick<ApiAgentConfig, 'baseUrl'>): string {
  return (config.baseUrl ?? ANTHROPIC_BASE_URL).replace(/\/+$/, '');
}

/** The name the limit on the answer goes under in a request to an openai-compatible API. */
export function apiTokenLimitField(
  config: Pick<ApiAgentConfig, 'tokenLimitField'>,
): 'max_tokens' | 'max_completion_tokens' {
  return config.tokenLimitField ?? 'max_tokens';
}

/**
 * The variable that should hold the key does not. The message names the variable and never its
 * value; `problem` is the rest of the sentence, for a caller that words it with its own setting.
 */
export class ApiAgentConfigError extends Error {
  readonly variable: string;
  readonly problem: string;
  constructor(variable: string, problem: string) {
    super(`The environment variable ${variable} ${problem}.`);
    this.name = 'ApiAgentConfigError';
    this.variable = variable;
    this.problem = problem;
  }
}
