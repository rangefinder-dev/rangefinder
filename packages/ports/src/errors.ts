export type PortName =
  | 'tracker'
  | 'agent'
  | 'notifier'
  | 'source-control'
  | 'documents'
  | 'deployments'
  | 'observability'
  | 'agent-dispatch'
  | 'flag-service';

/** A system behind a port could not be reached or answered with a failure. */
export class PortUnavailableError extends Error {
  readonly port: PortName;
  constructor(port: PortName, cause?: unknown) {
    super(`${port} is unavailable`, { cause });
    this.name = 'PortUnavailableError';
    this.port = port;
  }
}
