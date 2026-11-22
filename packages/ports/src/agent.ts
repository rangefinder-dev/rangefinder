export interface AgentRequest {
  /** Everything the agent needs. Untrusted text inside it is already fenced by the caller. */
  prompt: string;
}

export interface AgentResult {
  /** What the agent wrote. The caller validates it; nothing in it is trusted. */
  text: string;
}

/**
 * A headless agent that answers one prompt and can change nothing.
 * Rejects with PortUnavailableError('agent') when it cannot be run or does not answer.
 */
export interface AgentRuntime {
  run(request: AgentRequest): Promise<AgentResult>;
}
