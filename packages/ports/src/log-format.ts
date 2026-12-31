/**
 * How a log line is written. `plain` (the default) is the line as it always was. `text` puts the time and the level
 * in front of it. `json` is one object a line, for a log collector. Set by RANGEFINDER_LOG_FORMAT.
 */
export type LogFormat = 'plain' | 'text' | 'json';
export type LogLevel = 'error' | 'warn' | 'info';

export function logFormatOf(env: Readonly<Record<string, string | undefined>> = process.env): LogFormat {
  const asked = env.RANGEFINDER_LOG_FORMAT?.trim().toLowerCase();
  return asked === 'text' || asked === 'json' ? asked : 'plain';
}

/**
 * One line, in the format asked for. `message` is written as it is (it may hold the tenant prefix already);
 * `tenant` is given only where the line does not hold it, and is a field of its own in `json`.
 */
export function formatLogLine(
  level: LogLevel,
  message: string,
  options: {
    format?: LogFormat;
    now?: () => Date;
    tenant?: string;
  } = {},
): string {
  const format = options.format ?? logFormatOf();
  if (format === 'plain') return message;
  const time = (options.now ?? (() => new Date()))().toISOString();
  if (format === 'text') return `${time} ${level.toUpperCase()} ${message}`;
  return JSON.stringify({
    time,
    level,
    ...(options.tenant ? { tenant: options.tenant } : {}),
    message,
  });
}
