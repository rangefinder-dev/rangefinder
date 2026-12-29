import type { Deps } from '@rangefinder-dev/compose';
import {
  type FlagServiceView,
  FlagServiceViewSchema,
  type FlagStep,
  flagServiceAdvice,
  MAX_SERVICE_ENVIRONMENTS,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';

/*
 * What the flag service says of a slice's flag, to be shown BESIDE what people recorded.
 *
 * It is read only. It never changes a record, never sets a stage, never moves a card, and never
 * switches a flag: where the two disagree it says so as advice, naming both. A service that
 * cannot be asked costs only its own line: the page stands without it.
 */

/** The most flags asked of the service for one page, in one go. */
export const FLAG_SERVICE_READS_AT_ONCE = 4;
/** The most flags whose history Operate asks for in one view. */
export const MAX_FLAG_HISTORIES = 30;

type ServiceDeps = Pick<Partial<Deps>, 'flagService'>;

/**
 * The service's view of one flag, or null where no flag service is configured. `name` is the
 * slice's flag's one name; null says nothing was asked, because there is no name to ask for.
 */
export async function flagServiceView(
  deps: ServiceDeps,
  name: string | null,
  recorded: Pick<FlagStep, 'rung'> | null,
): Promise<FlagServiceView | null> {
  const service = deps.flagService;
  if (!service) return null;
  const empty = {
    service: service.name,
    flagKey: name,
    environment: null,
    existence: null,
    rung: null,
    audience: null,
    environments: [],
    changedAt: null,
    advice: [],
  } as const;
  if (name === null) return FlagServiceViewSchema.parse({ ...empty, status: 'no-name' });
  try {
    const flag = await service.read(name);
    const here = flag.environments.find((one) => one.key === service.environment);
    const advice = flagServiceAdvice({
      service: service.name,
      recorded,
      existence: flag.existence,
      rung: here?.rung ?? null,
      environment: service.environment,
    });
    if (flag.existence === 'there' && here === undefined) {
      advice.push(
        `${service.name} has this flag but no environment ${service.environment}, so where it stands there is not known.`,
      );
    }
    return FlagServiceViewSchema.parse({
      service: service.name,
      flagKey: name,
      status: 'read',
      existence: flag.existence,
      environment: service.environment,
      rung: here?.rung ?? null,
      audience: here?.audience ?? null,
      environments: flag.environments
        .slice(0, MAX_SERVICE_ENVIRONMENTS)
        .map((one) => ({ name: one.key, on: one.on })),
      changedAt: flag.removedAt ?? here?.changedAt ?? null,
      advice: advice.slice(0, 5),
    });
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return FlagServiceViewSchema.parse({ ...empty, status: 'unavailable', environment: service.environment });
  }
}

/** The one note to add where the service could not be asked, so a page is never silent about it. */
export const flagServiceUnavailableNote = (view: FlagServiceView): string =>
  `${view.service} could not be asked, so what it says of the flag${view.flagKey ? ` ${view.flagKey}` : ''} is not shown. The records on the slice are unchanged.`;
