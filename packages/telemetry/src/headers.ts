import { checkHeaders } from './exporter.js';

/** A setting that cannot be used. The words never hold a value that was read. */
export class TelemetryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelemetryConfigError';
  }
}

/**
 * Header lines for the collector, from the text of one secret: either lines "Name: value", or a
 * single token with no colon in it, which is sent as "Authorization: Bearer <token>". At most 10
 * headers. What is wrong is said without quoting any of the text.
 */
export function parseHeaderText(text: string): Record<string, string> {
  const trimmed = text.trim();
  if (trimmed === '') throw new TelemetryConfigError('The headers secret is empty.');
  const headers: Record<string, string> = {};
  if (!trimmed.includes(':')) {
    if (/[\s]/.test(trimmed)) throw new TelemetryConfigError('A single token must have no spaces in it.');
    headers.Authorization = `Bearer ${trimmed}`;
  } else {
    const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() !== '');
    if (lines.length > 10) throw new TelemetryConfigError('At most 10 header lines are used.');
    for (const line of lines) {
      const at = line.indexOf(':');
      if (at < 1) throw new TelemetryConfigError('Each header line must be "Name: value".');
      headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
  }
  const problem = checkHeaders(headers);
  if (problem) throw new TelemetryConfigError(`The headers secret cannot be used: ${problem}.`);
  return headers;
}

/**
 * The address of a collector, host and path only. https; http only for a loopback host (a collector
 * on the same machine). Returns the address as it will be used, or throws without quoting it.
 */
export function checkEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new TelemetryConfigError('The endpoint is not an address.');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new TelemetryConfigError('The endpoint must be an address with no login, query or fragment.');
  }
  const loopback = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TelemetryConfigError('The endpoint must be https (http only for a loopback host).');
  }
  return url;
}

/** The host of an address and nothing else, for the record: never the path, a query or a login. */
export function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host.slice(0, 253);
  } catch {
    return 'unknown';
  }
}
