import type { CloudSummary } from '@rangefinder-dev/core';
import {
  type AgentDispatch,
  type DispatchSent,
  dispatchUnavailable,
  type PortUnavailableError,
  type SpaceReading,
  type SpaceStatus,
} from '@rangefinder-dev/ports';

/**
 * The cloud dispatch of a deployment whose config switches hand-off to the cloud on but whose
 * token is not there: the variable is unset, or holds something that is not an `rf_` token. It
 * never answers, and says why in the way any dispatch outage is said, so everything else carries on
 * and a person who asks to hand work to the cloud is told what to set.
 */
export class UnconfiguredDispatch implements AgentDispatch {
  /** What is wrong, naming the variable and the setting and never a value. */
  readonly problem: string;

  constructor(problem: string) {
    this.problem = problem;
  }

  #refuse(): Promise<never> {
    const error: PortUnavailableError = dispatchUnavailable('token_not_set', this.problem);
    return Promise.reject(error);
  }

  createSession(): Promise<{ sessionId: string }> {
    return this.#refuse();
  }

  sendMessage(): Promise<DispatchSent> {
    return this.#refuse();
  }

  readSummary(): Promise<CloudSummary> {
    return this.#refuse();
  }

  createSpace(): Promise<{ spaceId: string; status: SpaceStatus }> {
    return this.#refuse();
  }

  saveSpacePlanDraft(): Promise<{ version: string }> {
    return this.#refuse();
  }

  readSpace(): Promise<SpaceReading> {
    return this.#refuse();
  }

  readPlannerResult(): Promise<{ text: string | null }> {
    return this.#refuse();
  }

  spaceUrl(): string | null {
    return null;
  }
}
