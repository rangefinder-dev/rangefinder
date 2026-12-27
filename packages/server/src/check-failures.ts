import { canProbe, type ProbeFinding } from '@rangefinder-dev/ports';
import type { CheckProblem } from './check.js';

/**
 * Plain words for the failures any real service can cause, whichever system it is: a rate limit, a
 * fault at its end, a web page where data should be (a sign-in or single sign-on page), an empty or
 * cut-off answer, a field that was not as expected. They read only the short cause an adapter wrote,
 * which holds no secret, and name the setting to fix.
 */

export interface FailureNames {
  /** "Jira", "GitHub" ... */
  system: string;
  /** The setting that holds the address, e.g. "tracker.baseUrl". */
  urlSetting: string;
  /** The environment variable, or the words, that name the credential. */
  credential: string;
  /** The setting that holds the time allowed, e.g. "tracker.timeoutMs". */
  timeoutSetting: string;
}

/** The problem for one of these failures, or null when the cause is something else and the caller's own words apply. */
export function commonFailure(names: FailureNames, cause: string, doing: string): CheckProblem | null {
  const { system, urlSetting, credential } = names;
  const said = cause ? ` (${cause})` : '';
  if (/limiting how often/.test(cause)) {
    return {
      message: `${doing}: rate limited${said}.`,
      fix: 'Wait until the time given and run the check again later; nothing is wrong with the setup itself.',
    };
  }
  if (/single sign-on, and this token has not been authorised/.test(cause)) {
    return {
      message: `${doing}: the organisation requires single sign-on, and this token has not been authorised for it${said}.`,
      fix: `In ${system}, open the token's settings and use "Configure SSO" (or "Authorize") for the organisation, then run the check again. The token is in ${credential}.`,
    };
  }
  if (/wants a CAPTCHA solved/.test(cause)) {
    return {
      message: `${doing}: ${system} wants a CAPTCHA solved after repeated failed sign-ins${said}.`,
      fix: `Sign in to ${system} once in a browser as the account behind ${credential}, solve the CAPTCHA, then run the check again. Check the credential too: repeated failures are usually a wrong one.`,
    };
  }
  if (/web page instead of data|a web page, not data/.test(cause)) {
    return {
      message: `${doing}: ${system} answered with a web page, not data${said}.`,
      fix: `A sign-in or single sign-on page, or a proxy, is in front of ${system}, or ${urlSetting} points at the wrong address. Check ${urlSetting} is the address of the ${system} API itself and not a login or portal address. Where single sign-on guards the site, the account in ${credential} needs a token that bypasses it (an API token, not a password).`,
    };
  }
  if (/empty body/.test(cause)) {
    return {
      message: `${doing}: ${system} answered with nothing where data was expected${said}.`,
      fix: `Run the check again. If it repeats, a proxy or firewall between this machine and ${system} may be stripping the answer; check ${urlSetting} and what sits in front of it.`,
    };
  }
  if (/cut off part way/.test(cause)) {
    return {
      message: `${doing}: ${system}'s answer was cut off part way${said}.`,
      fix: `Run the check again. If it repeats, a proxy or the network is dropping long answers; check what sits between this machine and ${system}, and raise ${names.timeoutSetting} if the service is slow.`,
    };
  }
  const shape = /answered in a shape this adapter does not understand: (.*?) was (.*)$/.exec(cause);
  if (shape) {
    return {
      message: `${doing}: ${system} answered, but ${shape[1]} was not as expected, so this feature is unavailable${said}.`,
      fix: `This usually means ${system} is a different product or version from the one Rangefinder was written against (check ${urlSetting} points at the right one), or that it changed. Download the diagnostics (the Setup check page, or "rangefinder diagnostics") and send them, so the reading can be taught this shape.`,
    };
  }
  if (/answered 5\d\d\b/.test(cause)) {
    return {
      message: `${doing}: ${system} had a fault of its own${said}.`,
      fix: `Nothing here is wrong. Try again in a few minutes and check ${system}'s status page; if it keeps happening, check that ${urlSetting} is the address people use.`,
    };
  }
  if (/\bthe (token or app|token|credential) needs: /.test(cause)) {
    const needs = /needs: ([\w=,;: -]+)/.exec(cause)?.[1] ?? '';
    return {
      message: `${doing}: ${system} would not allow this${said}.`,
      fix: `${system} says it needs: ${needs}. Give the credential in ${credential} that permission, then run the check again.`,
    };
  }
  return null;
}

/**
 * What a probe found, as lines and problems. A denial of something the settings use is a problem;
 * a denial of something they do not use is only told, so nobody fixes what is not broken.
 */
export function probeReport(
  title: string,
  findings: readonly ProbeFinding[],
): { lines: string[]; problems: CheckProblem[] } {
  const lines: string[] = [];
  const problems: CheckProblem[] = [];
  for (const one of findings) {
    if (one.verdict === 'allowed') {
      lines.push(`${title}: ${one.feature}: ${one.words}`);
    } else if (one.verdict === 'denied' && one.needed) {
      problems.push({
        message: `${title}: ${one.feature} will not work: ${one.words}`,
        fix: one.fix ?? 'Check the credential’s permissions.',
      });
    } else if (one.verdict === 'denied') {
      lines.push(`${title}: ${one.feature}: ${one.words} Not used by the current settings.`);
    } else {
      lines.push(`${title}: ${one.feature}: not known. ${one.words}${one.fix ? ` ${one.fix}` : ''}`);
    }
  }
  return { lines, problems };
}

export { canProbe };
