import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import {
  MAX_MESSAGE,
  WebhookConfigError,
  WebhookNotifier,
  WebhookNotifierConfigSchema,
  webhookPayload,
  webhookUrlFromEnv,
} from './index.js';

const SECRET_PATH = 'T000/B000/s3cr3t-token-value';
const URL_VALUE = `https://hooks.example.test/services/${SECRET_PATH}`;
const ENV = { BOARD_WEBHOOK_URL: URL_VALUE };
const config = (over: Record<string, unknown> = {}) =>
  WebhookNotifierConfigSchema.parse({ kind: 'webhook', urlEnv: 'BOARD_WEBHOOK_URL', ...over });
const MESSAGE = { text: 'Nothing needs attention today.', markdown: '**Nothing** needs attention today.' };

interface Call {
  url: string;
  init: RequestInit;
}
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** Everything a caller or a log could see of a failure, cause chain included. */
function everything(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error, depth = 0; e instanceof Error && depth < 10; e = e.cause, depth += 1) {
    parts.push(e.name, e.message, e.stack ?? '', JSON.stringify(e, Object.getOwnPropertyNames(e)));
  }
  return parts.join('\n');
}

async function failure(notifier: WebhookNotifier): Promise<PortUnavailableError> {
  const error = await notifier.send(MESSAGE).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PortUnavailableError);
  const unavailable = error as PortUnavailableError;
  expect(unavailable.port).toBe('notifier');
  const seen = everything(unavailable);
  expect(seen).not.toContain(SECRET_PATH);
  expect(seen).not.toContain('hooks.example.test');
  return unavailable;
}
const cause = (error: PortUnavailableError): string => (error.cause as Error).message;

describe('config', () => {
  it('defaults to slack with a timeout', () => {
    expect(config()).toEqual({
      kind: 'webhook',
      urlEnv: 'BOARD_WEBHOOK_URL',
      format: 'slack',
      timeoutMs: 10_000,
    });
  });

  it('rejects unknown settings and unknown formats', () => {
    expect(() => config({ url: URL_VALUE })).toThrow();
    expect(() => config({ format: 'discord' })).toThrow();
    expect(() => config({ timeoutMs: 0 })).toThrow();
    expect(() => config({ retries: 3 })).toThrow();
  });

  it('refuses an address pasted where the variable name belongs, without repeating it', () => {
    const result = WebhookNotifierConfigSchema.safeParse({ kind: 'webhook', urlEnv: URL_VALUE });
    expect(result.success).toBe(false);
    const messages = result.success ? '' : result.error.issues.map((issue) => issue.message).join(' ');
    expect(messages).toContain('must be the name of an environment variable');
    expect(messages).not.toContain(SECRET_PATH);
  });
});

describe('the address', () => {
  it('is read from the named variable', () => {
    expect(webhookUrlFromEnv(config(), ENV)).toBe(URL_VALUE);
  });

  it.each([
    ['missing', {}, 'is not set'],
    ['empty', { BOARD_WEBHOOK_URL: '' }, 'is not set'],
    [
      'not https',
      { BOARD_WEBHOOK_URL: `http://hooks.example.test/services/${SECRET_PATH}` },
      'must hold an https URL',
    ],
    ['not a URL', { BOARD_WEBHOOK_URL: `hooks.example.test ${SECRET_PATH}` }, 'does not hold a URL'],
    [
      'carrying credentials',
      { BOARD_WEBHOOK_URL: `https://user:${SECRET_PATH.replaceAll('/', '')}@hooks.example.test/x` },
      'no credentials',
    ],
  ])('is refused when %s, naming the variable and not its value', (_, env, expected) => {
    for (const attempt of [
      () => webhookUrlFromEnv(config(), env),
      () => WebhookNotifier.fromEnv(config(), env),
    ]) {
      let error: unknown;
      try {
        attempt();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(WebhookConfigError);
      const seen = everything(error);
      expect((error as Error).message).toContain('BOARD_WEBHOOK_URL');
      expect((error as Error).message).toContain(expected);
      expect(seen).not.toContain('s3cr3t');
      expect(seen).not.toContain('hooks.example.test');
    }
  });

  it('is checked again by the constructor', () => {
    expect(() => new WebhookNotifier(config(), 'http://hooks.example.test/x')).toThrow(WebhookConfigError);
  });
});

describe('payloads', () => {
  it('slack sends the plain text only', () => {
    expect(webhookPayload('slack', MESSAGE)).toEqual({ text: MESSAGE.text });
  });

  it('teams sends one adaptive card, preferring the Markdown', () => {
    const card = (text: string) => ({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [{ type: 'TextBlock', text, wrap: true }],
          },
        },
      ],
    });
    expect(webhookPayload('teams', MESSAGE)).toEqual(card(MESSAGE.markdown));
    expect(webhookPayload('teams', { text: 'plain' })).toEqual(card('plain'));
  });

  it('plain-json sends both, or just the text when there is no Markdown', () => {
    expect(webhookPayload('plain-json', MESSAGE)).toEqual(MESSAGE);
    expect(webhookPayload('plain-json', { text: 'plain' })).toEqual({ text: 'plain' });
  });

  it('cuts a message that is far too long', () => {
    const payload = webhookPayload('slack', { text: 'x'.repeat(1_000_000) }) as { text: string };
    expect(payload.text.length).toBe(MAX_MESSAGE);
    expect(payload.text.endsWith('…')).toBe(true);
  });
});

describe('send', () => {
  it.each(['slack', 'teams', 'plain-json'] as const)(
    'posts the %s payload as JSON, once, without following redirects',
    async (format) => {
      const { fetch, calls } = fakeFetch(() => new Response('ok', { status: 200 }));
      await WebhookNotifier.fromEnv(config({ format }), ENV, { fetch }).send(MESSAGE);
      expect(calls).toHaveLength(1);
      const [call] = calls;
      expect(call?.url).toBe(URL_VALUE);
      expect(call?.init.method).toBe('POST');
      expect(call?.init.redirect).toBe('error');
      expect(call?.init.signal).toBeInstanceOf(AbortSignal);
      expect(call?.init.headers).toEqual({ 'Content-Type': 'application/json' });
      expect(JSON.parse(String(call?.init.body))).toEqual(webhookPayload(format, MESSAGE));
    },
  );

  it('a 500 is one request and an error without the address, even when the body repeats it', async () => {
    const { fetch, calls } = fakeFetch(() => new Response(`cannot POST ${URL_VALUE}`, { status: 500 }));
    const error = await failure(WebhookNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('the webhook answered 500');
    expect(calls).toHaveLength(1);
  });

  it('a network failure is one request and an error without the address', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError(`fetch failed for ${URL_VALUE}`, {
        cause: Object.assign(new Error(`connect ECONNREFUSED ${URL_VALUE}`), { code: 'ECONNREFUSED' }),
      });
    });
    const error = await failure(WebhookNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('the webhook could not be reached: ECONNREFUSED');
    expect(calls).toHaveLength(1);
  });

  it('an error whose code or name carries the address shows neither', async () => {
    const { fetch } = fakeFetch(() => {
      const inner = Object.assign(new Error('x'), { code: URL_VALUE });
      const outer = new Error('x', { cause: inner });
      outer.name = URL_VALUE;
      throw outer;
    });
    const error = await failure(WebhookNotifier.fromEnv(config(), ENV, { fetch }));
    expect(cause(error)).toBe('the webhook could not be reached: unknown error');
  });

  it('a timeout is one request and an error without the address', async () => {
    const { fetch, calls } = fakeFetch(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const error = await failure(WebhookNotifier.fromEnv(config({ timeoutMs: 20 }), ENV, { fetch }));
    expect(cause(error)).toBe('the webhook could not be reached: the request timed out');
    expect(calls).toHaveLength(1);
  });

  it('a redirect is refused, whether fetch rejects it or hands it back', async () => {
    const rejecting = fakeFetch(() => {
      throw new TypeError(`redirect mode is set to error: ${URL_VALUE}`);
    });
    const first = await failure(WebhookNotifier.fromEnv(config(), ENV, { fetch: rejecting.fetch }));
    expect(cause(first)).toBe('the webhook could not be reached: TypeError');
    expect(rejecting.calls).toHaveLength(1);

    const returning = fakeFetch(
      () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example.test/' } }),
    );
    const second = await failure(WebhookNotifier.fromEnv(config(), ENV, { fetch: returning.fetch }));
    expect(cause(second)).toBe('the webhook answered 302');
    expect(returning.calls).toHaveLength(1);
  });

  it('sends exactly one request per send', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('ok'));
    const notifier = WebhookNotifier.fromEnv(config(), ENV, { fetch });
    await notifier.send(MESSAGE);
    await notifier.send(MESSAGE);
    await notifier.send(MESSAGE);
    expect(calls).toHaveLength(3);
  });
});
