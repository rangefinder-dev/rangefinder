import { type Notifier, type NotifierMessage, PortUnavailableError } from '@rangefinder-dev/ports';
import { checkedUrl, type WebhookFormat, type WebhookNotifierConfig, webhookUrlFromEnv } from './config.js';

/** A morning summary is a few hundred characters. Anything near this size is a mistake, and is cut. */
export const MAX_MESSAGE = 10_000;

export interface WebhookNotifierOptions {
  fetch?: typeof fetch;
}

/** Posts a message to one incoming webhook. It can do nothing else in the chat tool. */
export class WebhookNotifier implements Notifier {
  readonly #config: WebhookNotifierConfig;
  readonly #url: string;
  readonly #fetch: typeof fetch;

  /** `url` is the secret webhook address: see `webhookUrlFromEnv`. It is checked again here. */
  constructor(config: WebhookNotifierConfig, url: string, options: WebhookNotifierOptions = {}) {
    this.#config = config;
    this.#url = checkedUrl(config.urlEnv, url);
    this.#fetch = options.fetch ?? fetch;
  }

  static fromEnv(
    config: WebhookNotifierConfig,
    env: Record<string, string | undefined>,
    options: WebhookNotifierOptions = {},
  ): WebhookNotifier {
    return new WebhookNotifier(config, webhookUrlFromEnv(config, env), options);
  }

  async send(message: NotifierMessage): Promise<void> {
    let response: Response;
    try {
      // Exactly one attempt, never a retry. A webhook can accept a message and still fail to tell us
      // so (a timeout, a dropped connection), and then a retry posts it twice. A duplicate morning
      // message is worse than a missed one: the team can ask for a missed one, but cannot unsee two.
      response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookPayload(this.#config.format, message)),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The message goes to the configured webhook and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'notifier',
        new Error(`the webhook could not be reached: ${describe(error)}`),
      );
    }
    // The body is never read: it is not needed, and an error page can repeat the address it was sent to.
    void response.body?.cancel().catch(() => {});
    if (!response.ok) {
      throw new PortUnavailableError('notifier', new Error(`the webhook answered ${response.status}`));
    }
  }
}

/**
 * The request body for each kind of webhook.
 *
 * These shapes are written from memory and have NOT been checked against a live webhook or
 * against current documentation:
 *
 * - slack: `{ "text": ... }`, the plain text. Slack's own markup is not Markdown, so the Markdown
 *   version is not sent.
 * - teams: a message holding one Adaptive Card with a single wrapping TextBlock, the shape the
 *   Workflows webhooks are understood to accept. The older connector webhooks took `{ "text": ... }`;
 *   if a team still has one of those, `plain-json` sends that. How a TextBlock treats single line
 *   breaks and which Markdown it renders are both unverified.
 * - plain-json: `{ "text", "markdown" }`, for anything that reads JSON. This one is ours, not a guess.
 */
export function webhookPayload(format: WebhookFormat, message: NotifierMessage): unknown {
  const text = bounded(message.text);
  const markdown = message.markdown === undefined ? undefined : bounded(message.markdown);
  switch (format) {
    case 'slack':
      return { text };
    case 'teams':
      return {
        type: 'message',
        attachments: [
          {
            contentType: 'application/vnd.microsoft.card.adaptive',
            contentUrl: null,
            content: {
              $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
              type: 'AdaptiveCard',
              version: '1.4',
              body: [{ type: 'TextBlock', text: markdown ?? text, wrap: true }],
            },
          },
        ],
      };
    case 'plain-json':
      return markdown === undefined ? { text } : { text, markdown };
  }
}

function bounded(text: string): string {
  return text.length <= MAX_MESSAGE ? text : `${text.slice(0, MAX_MESSAGE - 1)}…`;
}

/**
 * A short reason with no request detail in it: a timeout, or the network's own error code.
 * The error's message is never used, because fetch errors can quote the address they failed to reach.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : safeName(error.name);
}

/** An error's name is normally a class name. One that is not could carry anything, so it is not shown. */
const safeName = (name: string): string => (/^[A-Za-z]{1,40}$/.test(name) ? name : 'unknown error');
