import { type FlagServiceView, flagServiceLine } from '@rangefinder-dev/core/model';

/**
 * What a flag service says of a flag, beside what people recorded: where it was read from, what it
 * says, and (as advice, never a block) where it differs from the record. The record is never
 * replaced, and nothing here switches a flag.
 */
export function FlagServiceLines({ service, plain = false }: { service: FlagServiceView; plain?: boolean }) {
  const others = service.environments.filter((one) => one.name !== service.environment);
  return (
    <>
      <p className={plain ? 'release-item-reason' : 'muted'}>
        {flagServiceLine(service)}
        {service.status === 'read' && service.existence === 'there' && others.length > 0
          ? ` Other environments: ${others.map((one) => `${one.name} ${one.on ? 'on' : 'off'}`).join(', ')}.`
          : ''}
      </p>
      {service.advice.map((line) => (
        <p key={line} className={plain ? 'release-item-reason' : 'notice notice-warning'}>
          {line}
        </p>
      ))}
    </>
  );
}
