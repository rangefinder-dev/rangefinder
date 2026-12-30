import type { CloudSummary, User } from '@rangefinder-dev/core';
import {
  type AgentDispatch,
  type DispatchSent,
  type DispatchSessionRequest,
  type DispatchSpaceRequest,
  dispatchUnavailable,
  type PortUnavailableError,
  type SpaceReading,
  type SpaceStatus,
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

type CallName =
  | 'createSession'
  | 'sendMessage'
  | 'readSummary'
  | 'createSpace'
  | 'saveSpacePlanDraft'
  | 'readSpace'
  | 'readPlannerResult';

interface HeldSpace {
  request: DispatchSpaceRequest;
  status: SpaceStatus;
  plans: Array<{ version: number; body: string; status: 'draft' | 'approved' | 'superseded' }>;
}

interface Held {
  request: DispatchSessionRequest;
  planner?: string | null;
  messages: string[];
  /** What the next readings answer: a summary, or the outage to raise instead. */
  answer: CloudSummary | PortUnavailableError | null;
}

/**
 * Cloud hand-off held in memory: sessions that are made, sent text and read back, with what a
 * reading says set by the test. It reaches nothing, and it is what the dispatch contract and the
 * server's tests stand on in place of cloud-agents.
 *
 * Spaces follow the rules read from cloud-agents' source (never run against a live server): a space
 * is made `planning`; while it is, only the area `planner` takes a session and any other is refused
 * (the code `plan_not_approved`); a plan draft is saved as the next version; only the cloud owner,
 * played here by `approvePlanAsCloudOwner`, approves one, and that is the only way out of `planning`.
 */
export class InMemoryAgentDispatch implements AgentDispatch {
  readonly #sessions = new Map<string, Held>();
  #next = 1;
  readonly #spaces = new Map<string, HeldSpace>();
  #nextSpace = 1;
  /** Every call, in order, with what it was given. Never a token: there is none here. `actor` is who the write was for. */
  readonly calls: Array<{ call: CallName; sessionId?: string; spaceId?: string; actor?: string }> = [];
  /** Set to make the next call of that kind fail with this outage, once. */
  failNext: { call: CallName; error: PortUnavailableError } | null = null;
  /** False makes `sendMessage` answer that no start was confirmed. */
  confirm = true;

  #fail(call: CallName): void {
    if (this.failNext?.call === call) {
      const { error } = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  async createSession(request: DispatchSessionRequest, actor: User): Promise<{ sessionId: string }> {
    this.calls.push({
      call: 'createSession',
      actor: actor.id,
      ...(request.space ? { spaceId: request.space.spaceId } : {}),
    });
    this.#fail('createSession');
    if (request.space) {
      const space = this.#space(request.space.spaceId);
      if (space.status === 'planning' && request.space.area !== 'planner') {
        throw dispatchUnavailable('plan_not_approved', 'space plan not approved', { status: 409 });
      }
      if (space.status !== 'active' && space.status !== 'planning') {
        throw dispatchUnavailable('space_closed', 'space is not accepting new sessions', { status: 409 });
      }
    }
    const sessionId = `sess-${this.#next++}`;
    this.#sessions.set(sessionId, { request, messages: [], answer: null });
    return { sessionId };
  }

  async sendMessage(sessionId: string, text: string, actor: User): Promise<DispatchSent> {
    this.calls.push({ call: 'sendMessage', sessionId, actor: actor.id });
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

  async createSpace(
    request: DispatchSpaceRequest,
    actor: User,
  ): Promise<{ spaceId: string; status: SpaceStatus }> {
    this.calls.push({ call: 'createSpace', actor: actor.id });
    this.#fail('createSpace');
    const spaceId = `space-${this.#nextSpace++}`;
    this.#spaces.set(spaceId, { request, status: 'planning', plans: [] });
    return { spaceId, status: 'planning' };
  }

  async saveSpacePlanDraft(spaceId: string, body: string, actor: User): Promise<{ version: string }> {
    this.calls.push({ call: 'saveSpacePlanDraft', spaceId, actor: actor.id });
    this.#fail('saveSpacePlanDraft');
    const space = this.#space(spaceId);
    if (body.trim() === '' || body.length > 100_000) {
      throw dispatchUnavailable('refused', 'body is required, and at most 100000 characters', {
        status: 400,
      });
    }
    const version = (space.plans.at(-1)?.version ?? 0) + 1;
    space.plans.push({ version, body, status: 'draft' });
    return { version: String(version) };
  }

  async readSpace(spaceId: string): Promise<SpaceReading> {
    this.calls.push({ call: 'readSpace', spaceId });
    this.#fail('readSpace');
    const space = this.#space(spaceId);
    const approved = space.plans.find((one) => one.status === 'approved');
    const latest = space.plans.at(-1);
    return {
      status: space.status,
      plan: {
        approvedVersion: approved ? String(approved.version) : null,
        latestVersion: latest ? String(latest.version) : null,
        latestStatus: latest?.status ?? null,
      },
    };
  }

  async readPlannerResult(sessionId: string, maxChars: number): Promise<{ text: string | null }> {
    this.calls.push({ call: 'readPlannerResult', sessionId });
    this.#fail('readPlannerResult');
    const held = this.#held(sessionId);
    const text = held.planner ?? null;
    return { text: text === null ? null : text.slice(0, maxChars) };
  }

  spaceUrl(spaceId: string): string | null {
    return `https://agents.example/spaces/${spaceId}`;
  }

  #space(spaceId: string): HeldSpace {
    const held = this.#spaces.get(spaceId);
    if (!held) throw dispatchUnavailable('space_not_found', 'no such space', { status: 404 });
    return held;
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

  /** The cloud owner approves the space's newest draft there. The only way a space leaves `planning`. */
  approvePlanAsCloudOwner(spaceId: string): void {
    const space = this.#space(spaceId);
    const draft = space.plans.findLast((one) => one.status === 'draft');
    if (!draft) throw new Error('no draft to approve');
    for (const one of space.plans) if (one.status === 'approved') one.status = 'superseded';
    draft.status = 'approved';
    if (space.status === 'planning') space.status = 'active';
  }

  /** The cloud owner moves the space to done or archived. */
  closeSpaceAsCloudOwner(spaceId: string, status: 'done' | 'archived' = 'done'): void {
    this.#space(spaceId).status = status;
  }

  /** What the space holds: its name, its status and every plan version. */
  spaceOf(spaceId: string): {
    request: DispatchSpaceRequest;
    status: SpaceStatus;
    plans: readonly { version: number; body: string; status: string }[];
  } {
    return this.#space(spaceId);
  }

  /** The ids of the spaces made, in order. */
  get spaceIds(): string[] {
    return [...this.#spaces.keys()];
  }

  /** What the planner session has recorded as its plan, for the next readings. */
  scriptPlannerResult(sessionId: string, text: string | null): void {
    this.#held(sessionId).planner = text;
  }
}

// ── For tests: what the people in cloud-agents do, which Rangefinder never does ───────────
