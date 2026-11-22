import { type Notifier, type NotifierMessage, PortUnavailableError } from '@rangefinder-dev/ports';
import { teamsPayload } from './card.js';
import { checkedUrl, type TeamsNotifierConfig, teamsUrlFromEnv } from './config.js';

export interface TeamsNotifierOptions {
  fetch?: typeof fetch;
}

/**
 * Posts a card to one Teams channel through a Workflows webhook. It can do nothing else in Teams:
 * it cannot read the channel, mention anyone, or post anywhere the workflow does not.
 */
export class TeamsNotifier implements Notifier {
  readonly #config: TeamsNotifierConfig;
  readonly #url: string;
  readonly #fetch: typeof fetch;

  /** `url` is the secret workflow address: see `teamsUrlFromEnv`. It is checked again here. */
  constructor(config: TeamsNotifierConfig, url: string, options: TeamsNotifierOptions = {}) {
    this.#config = config;
    this.#url = checkedUrl(config.urlEnv, url);
    this.#fetch = options.fetch ?? fetch;
  }

  static fromEnv(
    config: TeamsNotifierConfig,
    env: Record<string, string | undefined>,
    options: TeamsNotifierOptions = {},
  ): TeamsNotifier {
    return new TeamsNotifier(config, teamsUrlFromEnv(config, env), options);
  }

  async send(message: NotifierMessage): Promise<void> {
    let body: string;
    try {
      body = JSON.stringify(teamsPayload(message));
    } catch {
      // Nothing of the failure is passed on: it was raised by the message, and could say anything.
      throw new PortUnavailableError('notifier', new Error('the message could not be made into a card'));
    }
    let response: Response;
    try {
      // Exactly one attempt, never a retry. A workflow can accept a message and still fail to tell
      // us so (a timeout, a dropped connection), and then a retry posts it twice. A duplicate
      // morning message is worse than a missed one: the team can ask for a missed one, but cannot
      // unsee two.
      response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The message goes to the configured workflow and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError('notifier', new Error(`Teams could not be reached: ${describe(error)}`));
    }
    // The body is never read: it is not needed, and an error page can repeat the address it was sent to.
    void response.body?.cancel().catch(() => {});
    // A workflow answers 202 when it has taken the message; any 2xx counts as sent. That says the
    // workflow started, not that the card reached the channel: a card Teams refuses shows up only
    // in the workflow's own run history.
    if (!response.ok) {
      throw new PortUnavailableError('notifier', new Error(`Teams answered ${response.status}`));
    }
  }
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
