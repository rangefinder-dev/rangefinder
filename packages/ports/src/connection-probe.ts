/**
 * What a read-only probe of a connection reports, one finding per feature, so that "the token can
 * read but not comment" is said as that and not as a single pass or fail.
 *
 * A probe only ever reads. It is an optional extra on an adapter (`canProbe`), found by looking, so
 * that no port has to change for it. Its words quote nothing from the service's answer.
 */

/** `allowed` and `denied` are what the service said; `unknown` is that it did not say, or said it in a form not understood. */
export type ProbeVerdict = 'allowed' | 'denied' | 'unknown';

export interface ProbeFinding {
  /** What would not work, in the person's words: "Comment on pull requests". */
  feature: string;
  verdict: ProbeVerdict;
  /** What was found, in plain words. */
  words: string;
  /** Whether the current settings use this feature. A denial of one that is not used is told, not made a problem. */
  needed: boolean;
  /** What to do about a denial or an unknown, naming the setting or the permission. */
  fix?: string;
}

export interface Probeable {
  /** Reads only. Throws what the adapter's other calls throw (PortUnavailableError) when the service cannot be asked at all. */
  probe(): Promise<ProbeFinding[]>;
}

export function canProbe(candidate: unknown): candidate is Probeable {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { probe?: unknown }).probe === 'function'
  );
}
