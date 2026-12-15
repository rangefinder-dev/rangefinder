import type { CloudSummary } from '@rangefinder-dev/core';
import {
  type AgentDispatch,
  type DispatchSent,
  type DispatchSessionRequest,
  dispatchUnavailable,
  type PortUnavailableError,
} from '@rangefinder-dev/ports';

/** A summary as cloud-agents would send it, with whatever a test wants different. Not pushed, run going. */
export function sampleCloudSummary(over: Partial<CloudSummary> & { sessionId: string }): CloudSummary {
  return {
    repoUrl: 'https://github.com/acme/web',
    run: { status: 'RUNNING', running: true },
    branch: { name: 'rf/CLAIM-12-x', pushed: false, commitsAhead: null, sha: null },
    pullRequest: null,
    push: { recorded: false, state: 'in_progress' },
    ledger: { total: 0, done: 0, blocked: 0, needsHuman: 0, pendingReview: 0, blockingCount: 0 },
    capture: { chain: 'none', eventsChecked: 0, truncated: false },
    ...over,
  };
}

interface Held {
  request: DispatchSessionRequest;
  messages: string[];
  /** What the next readings answer: a summary, or the outage to raise instead. */
  answer: CloudSummary | PortUnavailableError | null;
}

/**
 * Cloud hand-off held in memory: sessions that are made, sent text and read back, with what a
 * reading says set by the test. It reaches nothing, and it is what the dispatch contract and the
 * server's tests stand on in place of cloud-agents.
 */
export class InMemoryAgentDispatch implements AgentDispatch {
  readonly #sessions = new Map<string, Held>();
  #next = 1;
  /** Every call, in order, with what it was given. Never a token: there is none here. */
  readonly calls: Array<{ call: 'createSession' | 'sendMessage' | 'readSummary'; sessionId?: string }> = [];
  /** Set to make the next call of that kind fail with this outage, once. */
  failNext: { call: 'createSession' | 'sendMessage' | 'readSummary'; error: PortUnavailableError } | null =
    null;
  /** False makes `sendMessage` answer that no start was confirmed. */
  confirm = true;

  #fail(call: 'createSession' | 'sendMessage' | 'readSummary'): void {
    if (this.failNext?.call === call) {
      const { error } = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  async createSession(request: DispatchSessionRequest): Promise<{ sessionId: string }> {
    this.calls.push({ call: 'createSession' });
    this.#fail('createSession');
    const sessionId = `sess-${this.#next++}`;
    this.#sessions.set(sessionId, { request, messages: [], answer: null });
    return { sessionId };
  }

  async sendMessage(sessionId: string, text: string): Promise<DispatchSent> {
    this.calls.push({ call: 'sendMessage', sessionId });
    this.#fail('sendMessage');
    const held = this.#held(sessionId);
    held.messages.push(text);
    return { confirmed: this.confirm };
  }

  async readSummary(sessionId: string): Promise<CloudSummary> {
    this.calls.push({ call: 'readSummary', sessionId });
    this.#fail('readSummary');
    const held = this.#held(sessionId);
    if (held.answer instanceof Error) throw held.answer;
    return (
      held.answer ??
      sampleCloudSummary({
        sessionId,
        repoUrl: held.request.repoUrl,
        branch: { name: held.request.branch, pushed: false, commitsAhead: null, sha: null },
        // Created, nothing sent yet: the run is not going and nothing is recorded.
        run:
          held.messages.length === 0
            ? { status: 'IDLE', running: false }
            : { status: 'RUNNING', running: true },
        push: { recorded: false, state: held.messages.length === 0 ? 'not_recorded' : 'in_progress' },
      })
    );
  }

  #held(sessionId: string): Held {
    const held = this.#sessions.get(sessionId);
    if (!held) throw dispatchUnavailable('not_found', 'no such session', { status: 404 });
    return held;
  }

  // ── For tests ────────────────────────────────────────────────────────────────────────────

  /** What a session was made with, and the text it was sent. */
  sessionOf(sessionId: string): { request: DispatchSessionRequest; messages: readonly string[] } {
    const held = this.#held(sessionId);
    return { request: held.request, messages: held.messages };
  }

  /** The ids of the sessions made, in order. */
  get sessionIds(): string[] {
    return [...this.#sessions.keys()];
  }

  /** Sets what the session's next readings say: a summary, or an outage. Only the session's id is kept from a summary's own. */
  script(sessionId: string, answer: Omit<CloudSummary, 'sessionId'> | PortUnavailableError): void {
    const held = this.#held(sessionId);
    held.answer = answer instanceof Error ? answer : { ...answer, sessionId };
  }
}
