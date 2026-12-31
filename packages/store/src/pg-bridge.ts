import { createRequire } from 'node:module';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { StoreError } from './store.js';

/**
 * Postgres, from code that cannot wait.
 *
 * The `Store` and `PlatformStore` ports are synchronous: dozens of callers read a setting or reveal
 * a secret in the middle of building a response, and the stores' rules (for example "checked and
 * counted in one step") are written as straight-line code. Postgres's client is asynchronous. The
 * bridge keeps the ports as they are: one worker thread per process owns the connection pool and
 * talks to Postgres; the calling thread posts a request, sleeps on an atomic until the worker
 * answers, and carries on. That blocks the event loop for the round trip of each store call, which
 * is the price (docs/design/clustering.md says what it is and how it ends: an asynchronous port).
 *
 * One hub (one worker, one pool) serves every store in the process that uses the same server:
 * the platform schema and each tenant's schema share its connections.
 *
 * What crosses the thread boundary: statement text, parameters and result rows. The connection
 * string goes to the worker once and is never sent back. A failure is sent back as a class and a
 * five-character SQLSTATE and nothing else: the server's own words can name hosts and users, and
 * are not repeated anywhere.
 */

export type PgFailure = 'unreachable' | 'auth' | 'busy' | 'denied' | 'refused' | 'other';

export class PgError extends Error {
  constructor(
    readonly failure: PgFailure,
    readonly sqlstate: string | null,
  ) {
    super(`The Postgres server failed a request (${failure}${sqlstate ? `, ${sqlstate}` : ''}).`);
    this.name = 'PgError';
  }
}

/** The settings of one hub. Never logged. */
export interface PgHubOptions {
  /** The connection string, read from the environment by the caller. */
  url: string;
  /** The most connections this process holds open. */
  poolMax: number;
  /** How long to wait for any one request, in milliseconds. */
  timeoutMs?: number;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { signal, port, pgPath } = workerData;
const pg = require(pgPath);
// COUNT, SUM of integers and bigint columns come back as text by default; none is beyond 2^53 here.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
let pool = null;
const txs = new Map();
let nextTx = 1;

const classify = (e) => {
  const code = typeof e?.code === 'string' ? e.code : '';
  const sqlstate = /^[0-9A-Z]{5}$/.test(code) ? code : null;
  const text = String(e?.message ?? '');
  let failure = 'other';
  if (sqlstate && sqlstate.startsWith('28')) failure = 'auth';
  else if (sqlstate === '57014' || sqlstate === '55P03' || sqlstate === '40001' || sqlstate === '40P01') failure = 'busy';
  else if (sqlstate === '42501') failure = 'denied';
  else if (sqlstate === 'P0001') failure = 'refused';
  else if (sqlstate === '3D000' || sqlstate === '57P01' || sqlstate === '57P03' || (sqlstate && sqlstate.startsWith('08'))) failure = 'unreachable';
  else if (!sqlstate && (/ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN/.test(code) || /Connection terminated|timeout exceeded when trying to connect|connect/i.test(text))) failure = 'unreachable';
  return { failure, sqlstate };
};
const convert = (v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v) : typeof v === 'bigint' ? v.toString() : v);
const reply = (id, payload) => {
  port.postMessage({ id, ...payload });
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
};
const setPath = (client, schema) => client.query('SET search_path TO "' + schema + '"');

async function handle(m) {
  switch (m.op) {
    case 'init': {
      pool = new pg.Pool({
        connectionString: m.url,
        max: m.max,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 10000,
        statement_timeout: 15000,
        lock_timeout: 5000,
        idle_in_transaction_session_timeout: 60000,
        application_name: 'rangefinder',
      });
      pool.on('error', () => {});
      await pool.query('SELECT 1');
      return {};
    }
    case 'q': {
      const tx = m.tx ? txs.get(m.tx) : null;
      if (m.tx && !tx) throw Object.assign(new Error('no such transaction'), { code: '25P01' });
      const client = tx ?? (await pool.connect());
      let broken = false;
      try {
        if (!tx && client.rfSchema !== m.schema) {
          await setPath(client, m.schema);
          client.rfSchema = m.schema;
        }
        const res = m.values === null ? await client.query(m.text) : await client.query({ text: m.text, values: m.values.map(convert) });
        const last = Array.isArray(res) ? res[res.length - 1] : res;
        return { rows: last?.rows ?? [], count: last?.rowCount ?? 0 };
      } catch (e) {
        broken = !tx;
        client.rfSchema = undefined;
        throw e;
      } finally {
        if (!tx) client.release(broken ? true : undefined);
      }
    }
    case 'begin': {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL search_path TO "' + m.schema + '"');
        if (m.lock) await client.query('SELECT pg_advisory_xact_lock(7283, hashtext($1))', [m.schema]);
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch {}
        client.rfSchema = undefined;
        client.release(true);
        throw e;
      }
      const id = nextTx++;
      txs.set(id, client);
      return { tx: id };
    }
    case 'end': {
      const client = txs.get(m.tx);
      if (!client) return {};
      txs.delete(m.tx);
      let broken = false;
      try {
        await client.query(m.commit ? 'COMMIT' : 'ROLLBACK');
      } catch (e) {
        broken = true;
        throw e;
      } finally {
        client.rfSchema = undefined;
        client.release(broken ? true : undefined);
      }
      return {};
    }
    case 'close': {
      for (const [id, client] of txs) {
        txs.delete(id);
        try { await client.query('ROLLBACK'); } catch {}
        client.release(true);
      }
      if (pool) await pool.end();
      pool = null;
      return {};
    }
    default:
      throw new Error('unknown op');
  }
}

parentPort.on('message', (m) => {
  handle(m).then(
    (payload) => reply(m.id, payload),
    (e) => reply(m.id, { error: classify(e) }),
  );
});
`;

type Reply = {
  id: number;
  rows?: Record<string, unknown>[];
  count?: number;
  tx?: number;
  error?: { failure: PgFailure; sqlstate: string | null };
};

const DEFAULT_TIMEOUT_MS = 20_000;
const hubs = new Map<string, PgHub>();

export class PgHub {
  readonly #worker: Worker;
  readonly #signal: Int32Array;
  readonly #port: MessagePort;
  readonly #timeoutMs: number;
  readonly #key: string;
  #next = 1;
  #users = 0;
  #closed = false;

  private constructor(key: string, options: PgHubOptions) {
    this.#key = key;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#signal = new Int32Array(new SharedArrayBuffer(4));
    const channel = new MessageChannel();
    this.#port = channel.port1 as unknown as MessagePort;
    let pgPath: string;
    try {
      pgPath = createRequire(import.meta.url).resolve('pg');
    } catch {
      throw new StoreError(
        'unreadable',
        'The "pg" package is not installed, and the Postgres store needs it.',
      );
    }
    this.#worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { signal: this.#signal, port: channel.port2, pgPath },
      transferList: [channel.port2 as never],
    });
    // The worker must not keep a finished process alive.
    this.#worker.unref();
    this.#worker.on('error', () => {
      this.#closed = true;
    });
    try {
      this.request({ op: 'init', url: options.url, max: options.poolMax });
    } catch (error) {
      void this.#worker.terminate();
      throw error;
    }
  }

  /** The hub for this connection string, made on first use and shared after. Call `release()` when done with it. */
  static acquire(options: PgHubOptions): PgHub {
    const key = `${options.url}\u0000${options.poolMax}`;
    let hub = hubs.get(key);
    if (!hub || hub.#closed) {
      hub = new PgHub(key, options);
      hubs.set(key, hub);
    }
    hub.#users += 1;
    return hub;
  }

  release(): void {
    this.#users -= 1;
    if (this.#users > 0 || this.#closed) return;
    this.#closed = true;
    if (hubs.get(this.#key) === this) hubs.delete(this.#key);
    try {
      this.request({ op: 'close' });
    } catch {
      // Closing is best effort: the worker is ended either way.
    }
    void this.#worker.terminate();
  }

  /** Sends one request and sleeps until it is answered. Throws PgError for a failure the server or the network gave. */
  request(message: Record<string, unknown>): Reply {
    if (this.#closed) throw new PgError('unreachable', null);
    const id = this.#next++;
    this.#worker.postMessage({ ...message, id });
    const deadline = Date.now() + this.#timeoutMs;
    for (;;) {
      // Reset first, then look: an answer that lands after the reset wakes the wait below, and one
      // that landed before it is already in the queue.
      Atomics.store(this.#signal, 0, 0);
      for (;;) {
        const got = receiveMessageOnPort(this.#port as never) as { message: Reply } | undefined;
        if (!got) break;
        if (got.message.id !== id) continue; // a late answer to a request that timed out
        if (got.message.error) throw new PgError(got.message.error.failure, got.message.error.sqlstate);
        return got.message;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new PgError('busy', null);
      Atomics.wait(this.#signal, 0, 0, left);
    }
  }
}
