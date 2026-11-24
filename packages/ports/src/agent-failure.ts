import { PortUnavailableError } from './errors.js';

/**
 * Why an agent did not answer, as a short code. Callers that choose what to say next (the check
 * command's advice, say) read the code; the words beside it are for people and may hold text that
 * came from outside, which must never decide anything.
 */
export const AGENT_FAILURE_CODES = [
  /** The program to run is not on the PATH. */
  'program_not_found',
  /** The program is there but could not be started. */
  'not_started',
  /** The prompt cannot be passed the way the command asks for it. */
  'prompt_too_long',
  'timeout',
  /** The program ended with a failure of its own. */
  'exit',
  /** The harness said, in its own envelope, that it failed. `said` holds its words. */
  'reported',
  'http_401',
  'http_403',
  'http_404',
  'http_429',
  'http_4xx',
  'http_5xx',
  /** The answer stopped at a limit, so it cannot be validated. */
  'cut_off',
  /** The model or a filter in front of it refused. */
  'declined',
  'unreachable',
  /** The address answered with a redirect, which is never followed. */
  'redirect',
  /** Something came back, but not an answer this adapter can read. */
  'bad_answer',
  /** A secret the config names is missing or malformed. */
  'not_configured',
  /** Whoever asked went away before the agent answered, and it was stopped. */
  'cancelled',
  /** A bound on one piece of work was reached: turns, tool calls, or how much was sent. */
  'limits',
] as const;
export type AgentFailureCode = (typeof AGENT_FAILURE_CODES)[number];

export interface AgentFailureDetail {
  /** The API's own name for the kind of error: a short token it chose, never a sentence. */
  kind?: string;
  /** What the outside system said of its failure: one bounded line, secrets already removed. */
  said?: string;
}

/** The cause inside a PortUnavailableError('agent'). */
export class AgentFailure extends Error {
  readonly code: AgentFailureCode;
  readonly kind: string | undefined;
  readonly said: string | undefined;

  constructor(code: AgentFailureCode, message: string, detail: AgentFailureDetail = {}) {
    super(message);
    this.name = 'AgentFailure';
    this.code = code;
    this.kind = detail.kind;
    this.said = detail.said;
  }
}

/** The failure an agent outage carries, or null for anything else. */
export function agentFailureOf(error: unknown): AgentFailure | null {
  if (!(error instanceof PortUnavailableError) || error.port !== 'agent') return null;
  return error.cause instanceof AgentFailure ? error.cause : null;
}

const PHRASES: Record<AgentFailureCode, string> = {
  program_not_found: 'the agent command was not found',
  not_started: 'the agent could not be started',
  prompt_too_long: 'the prompt is too long to pass to the agent',
  timeout: 'the agent did not answer within the time limit',
  exit: 'the agent exited with an error',
  reported: 'the agent reported an error of its own',
  http_401: 'the model API answered 401',
  http_403: 'the model API answered 403',
  http_404: 'the model API answered 404',
  http_429: 'the model API answered 429',
  http_4xx: 'the model API refused the request',
  http_5xx: 'the model API is failing or busy',
  cut_off: 'the answer was cut off',
  declined: 'the model declined to answer',
  unreachable: 'the model API could not be reached',
  redirect: 'the model API answered with a redirect, which is never followed',
  bad_answer: 'the agent wrote something that could not be read as an answer',
  not_configured: 'the agent is not configured',
  cancelled: 'the request was withdrawn before the agent answered, and the agent was stopped',
  limits: 'the model was still reading when the limits on one draft were reached',
};

/**
 * Why an agent did not answer, in words fixed here and chosen by the failure's code alone. For a
 * page that many people read: nothing a harness or an API said of itself is in them.
 */
export function agentFailurePhrase(error: unknown): string {
  const failure = agentFailureOf(error);
  return failure === null ? 'the agent could not be run' : PHRASES[failure.code];
}

/**
 * Text from outside, made fit to show: one line, with no control character that could redraw a
 * terminal and no format character (right-to-left override, zero-width, line separator) that could
 * reorder or hide what is read.
 */
export function shownLine(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The text with each given value replaced by "[removed]". This must happen before text is cut: a
 * cut made first can leave part of a secret behind, where no later search for the whole finds it.
 * Values shorter than `minLength` are left: replacing a short common string would garble the text
 * and protect nothing.
 */
export function withoutValues(text: string, values: readonly (string | undefined)[], minLength = 8): string {
  const real = [...new Set(values.filter((v): v is string => v !== undefined && v.length >= minLength))];
  // Longest first, so a value that contains another is removed whole.
  real.sort((a, b) => b.length - a.length);
  return real.reduce((t, value) => t.split(value).join('[removed]'), text);
}
