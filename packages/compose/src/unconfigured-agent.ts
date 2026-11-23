import {
  AgentFailure,
  type AgentResult,
  type AgentRuntime,
  PortUnavailableError,
} from '@rangefinder-dev/ports';

/**
 * The agent of a deployment whose config names one that cannot be built: its key is missing, say.
 * It never answers, and says why in the way any agent outage is said, so everything that needs no
 * model (the slices, the board, the rules half of every check) carries on, and whatever asks the
 * model is told what to set.
 */
export class UnconfiguredAgent implements AgentRuntime {
  /** What is wrong, naming the variable and the setting and never a value. */
  readonly problem: string;

  constructor(problem: string) {
    this.problem = problem;
  }

  run(): Promise<AgentResult> {
    return Promise.reject(
      new PortUnavailableError('agent', new AgentFailure('not_configured', this.problem)),
    );
  }
}
