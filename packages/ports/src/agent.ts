export interface AgentRequest {
  /** Everything the agent needs. Untrusted text inside it is already fenced by the caller. */
  prompt: string;
  /**
   * Aborted when whoever asked has gone or has cancelled the run (a job, say). The agent and
   * anything it started are then stopped, and the call rejects with the failure code "cancelled".
   */
  signal?: AbortSignal | undefined;
}

export interface AgentResult {
  /** What the agent wrote. The caller validates it; nothing in it is trusted. */
  text: string;
}

export interface ExploreRequest {
  /** Everything the agent needs. Untrusted text inside it is already fenced by the caller. */
  prompt: string;
  /**
   * The directories the agent is given to read, as absolute paths the caller has already resolved.
   * It is told of no others and may write to none. It does not start in any of them: what a
   * directory holds is not the operator's, and a harness takes settings from where it starts.
   */
  dirs: readonly string[];
  /** How long it may take, when the caller has a limit of its own for work this long. */
  timeoutMs?: number;
  /**
   * Aborted when whoever asked has gone (a closed tab, say). The agent and anything it started are
   * then stopped, and the call rejects with the failure code "cancelled".
   */
  signal?: AbortSignal | undefined;
}

export interface EditRequest {
  /** Everything the agent needs. Untrusted text inside it is already fenced by the caller. */
  prompt: string;
  /**
   * The directory the agent is given to change: a git worktree made for this work, as an absolute
   * path the caller resolved. It does not start in it: what a worktree holds is not the
   * operator's, and a harness takes settings from where it starts.
   */
  worktree: string;
  /** How long it may take. */
  timeoutMs?: number;
  /** Aborted when whoever asked has gone: the agent and anything it started are then stopped. */
  signal?: AbortSignal | undefined;
}

/** The most directories one exploration may be given. */
export const MAX_EXPLORE_DIRS = 20;

/**
 * A headless agent that answers one prompt and can change nothing.
 * Rejects with PortUnavailableError('agent') when it cannot be run or does not answer.
 */
export interface AgentRuntime {
  run(request: AgentRequest): Promise<AgentResult>;
  /**
   * Answers a prompt after reading files under the given directories. Read-only by contract: an
   * adapter with no command meant to read and nothing more does not offer this at all, and a caller
   * that finds it missing says so instead of falling back to `run`. The contract is the adapter's
   * word, not a proof: what comes back is untrusted text all the same.
   */
  explore?(request: ExploreRequest): Promise<AgentResult>;
  /**
   * Does work in a worktree: reads and changes files there, as the agent's own command allows.
   * Offered only by an adapter with a command made for it (a preset's editing mode, or one a
   * person wrote out and so vouches for). What it changes is for a person to read before it goes
   * anywhere: nothing here commits, pushes or opens anything. `text` is what the agent said, with
   * the secrets it was given taken out.
   */
  edit?(request: EditRequest): Promise<AgentResult>;
}
