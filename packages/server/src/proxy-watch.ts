/**
 * Notices a deployment that sits behind a reverse proxy but has `signup.trustedProxyHops` at 0.
 * With 0 the server takes the connection's address as the visitor's, which behind a proxy is the
 * proxy's, so every visitor shares one sign-up rate-limit bucket and one visitor can use it up for
 * all. The tell is: every request comes from one connection address and those requests carry an
 * `X-Forwarded-For` header (a direct visitor does not send one, and a deployment with several
 * visitors shows several addresses).
 *
 * It keeps three small facts and no address: whether a first connection address was seen, whether a
 * second, different one was, and how many requests had the header. Nothing is stored about a person.
 */
export interface ProxyWatchOptions {
  /** Requests that must carry the header, all from the one address, before it is said. Default 10. */
  minRequests?: number;
  /** Called once, with fixed words, the first time the condition holds. */
  warn?: (line: string) => void;
}

export const PROXY_WATCH_WARNING =
  'Sign-up sees every request from one address and with an X-Forwarded-For header, so this server is probably behind a reverse proxy while signup.trustedProxyHops is 0. All visitors then share one sign-up rate limit. Set signup.trustedProxyHops to the number of proxies you run (see docs/multi-tenancy.md).';

export class ProxyWatch {
  readonly #min: number;
  readonly #warn: ((line: string) => void) | undefined;
  #first: string | undefined;
  #several = false;
  #forwarded = 0;
  #said = false;

  constructor(options: ProxyWatchOptions = {}) {
    this.#min = options.minRequests ?? 10;
    this.#warn = options.warn;
  }

  /** One request: the connection's address (or '' when unknown) and whether it carried X-Forwarded-For. */
  observe(socketAddress: string, hasForwardedFor: boolean): void {
    if (this.#several) return;
    if (this.#first === undefined) this.#first = socketAddress;
    else if (this.#first !== socketAddress) {
      this.#several = true;
      return;
    }
    if (hasForwardedFor && this.#forwarded < Number.MAX_SAFE_INTEGER) this.#forwarded += 1;
    if (!this.#said && this.active()) {
      this.#said = true;
      this.#warn?.(PROXY_WATCH_WARNING);
    }
  }

  /** Whether the condition holds now: for the platform health panel. */
  active(): boolean {
    return !this.#several && this.#first !== undefined && this.#first !== '' && this.#forwarded >= this.#min;
  }

  /** Lines for the platform health panel: empty when all is well. */
  notes(): string[] {
    return this.active() ? [PROXY_WATCH_WARNING] : [];
  }
}
