import net from 'node:net';
import { afterAll, afterEach } from 'vitest';

/**
 * No test may reach the network. The suite's fakes stand in for every outside system (docs/testing.md);
 * this makes that a rule that fails, not a habit. It wraps the two doors a real connection goes through:
 * the global `fetch` and `net.Socket.prototype.connect` (which http, https, tls and undici all use). A
 * connection to a loopback address (a test server on this machine) is allowed. Anything else is not made:
 * it is recorded, the call fails at once, and the test that made it fails when it ends, whatever it did
 * with the error (a test that swallows one still fails).
 *
 * A test file that really must connect out is listed in OUT_OF_BOUNDS with the reason. It is empty on purpose.
 */

/** Test files (a path fragment) that may reach the network, each with why. */
export const OUT_OF_BOUNDS: readonly { file: string; why: string }[] = [];

export interface NetworkAttempt {
  /** "fetch" or "connect". */
  via: string;
  host: string;
  /** Where the attempt was made (a stack line, not the whole stack). */
  at: string;
}

const attempts: NetworkAttempt[] = [];
export const networkAttempts = (): readonly NetworkAttempt[] => attempts;
export const forgetNetworkAttempts = (): void => {
  attempts.length = 0;
};

/** True for a name or address that is this machine: localhost, 127.0.0.0/8, ::1, ::, 0.0.0.0, and the IPv4-mapped forms of those. */
export function isLoopbackHost(host: string): boolean {
  let name = host.trim().toLowerCase();
  if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1);
  if (name === '' || name === 'localhost' || name.endsWith('.localhost')) return true;
  if (name === '::1' || name === '::' || name === '0:0:0:0:0:0:0:1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(name);
  const v4 = mapped?.[1] ?? name;
  return /^127\.\d+\.\d+\.\d+$/.test(v4) || v4 === '0.0.0.0';
}

const where = (): string => {
  const line = (new Error().stack ?? '')
    .split('\n')
    .slice(1)
    .find((one) => !/no-network|node:internal|node:net|node:tls|node:http/.test(one));
  return (line ?? '').trim().replace(/^at /, '').slice(0, 200);
};

function record(via: string, host: string): never {
  attempts.push({ via, host, at: where() });
  throw new Error(
    `A test tried to reach ${host || '(no host)'} through ${via}. Tests use fakes and never the network.`,
  );
}

/** The host a `connect` call is for, from any of its call shapes: (options), (port, host), (path). Null for a unix socket. */
function hostOfConnect(args: unknown[]): string | null {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first !== null && typeof first === 'object') {
    const options = first as { path?: unknown; host?: unknown; hostname?: unknown };
    if (typeof options.path === 'string') return null;
    return String(options.host ?? options.hostname ?? 'localhost');
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null; // a path
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

let installed = false;
export function installNoNetwork(file: string): void {
  if (installed) return;
  installed = true;
  if (OUT_OF_BOUNDS.some((one) => file.includes(one.file))) return;

  const realFetch = globalThis.fetch;
  const guardedFetch = function fetch(input: unknown, init?: unknown) {
    let host = '';
    try {
      const url = typeof input === 'string' || input instanceof URL ? input : (input as { url: string }).url;
      host = new URL(String(url), 'http://localhost').hostname;
    } catch {
      host = '';
    }
    if (!isLoopbackHost(host)) {
      try {
        record('fetch', host);
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return (realFetch as (a: unknown, b?: unknown) => Promise<Response>)(input, init);
  } as typeof fetch;
  globalThis.fetch = guardedFetch;

  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connect(this: net.Socket, ...args: unknown[]) {
    const refuse = (host: string) => {
      attempts.push({ via: 'connect', host, at: where() });
      const error = new Error(
        `A test tried to reach ${host} through a socket. Tests use fakes and never the network.`,
      );
      // Fail as a refused connection would: asynchronously, on the socket's own error path.
      process.nextTick(() => this.destroy(error));
      return this;
    };
    const host = hostOfConnect(args);
    if (host === null || isLoopbackHost(host))
      return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    // A name looked up by the caller's own resolver (the pinned fetch connects to the address it checked) is
    // judged by the address it resolves to: that is where the connection goes.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const own = (first as { lookup?: unknown } | null)?.lookup;
    if (first !== null && typeof first === 'object' && typeof own === 'function') {
      const judged = (name: string, options: unknown, callback?: unknown) => {
        const done = (typeof options === 'function' ? options : callback) as (...a: unknown[]) => void;
        const given = typeof options === 'function' ? {} : options;
        (own as (...a: unknown[]) => void)(
          name,
          given,
          (error: unknown, address: unknown, family: unknown) => {
            const resolved = Array.isArray(address)
              ? address.map((one: { address: string }) => one.address)
              : [String(address)];
            const outside = error ? undefined : resolved.find((one) => !isLoopbackHost(one));
            if (outside === undefined) return done(error, address, family);
            attempts.push({ via: 'connect', host: `${name} (${outside})`, at: where() });
            done(
              new Error(
                `A test tried to reach ${outside} through a socket. Tests use fakes and never the network.`,
              ),
            );
          },
        );
      };
      const rest = args.slice(1);
      return (realConnect as (...a: unknown[]) => net.Socket).apply(this, [
        { ...(first as object), lookup: judged },
        ...rest,
      ]);
    }
    return refuse(host);
  } as typeof net.Socket.prototype.connect;

  const report = () => {
    if (attempts.length === 0) return;
    const said = attempts.map((one) => `${one.via} ${one.host} at ${one.at}`).join('; ');
    forgetNetworkAttempts();
    throw new Error(`The test reached for the network (${said}). Inject a fake fetch or resolver.`);
  };
  afterEach(report);
  afterAll(report);
}
