import { useCallback, useEffect, useId, useState } from 'react';
import { ChangeError, call, whyRefused } from './SettingsPage';
import { SettingsResponseSchema, type TelemetryStatus, TelemetryStatusSchema } from './settings-contract';

const STATE_WORDS: Record<TelemetryStatus['state'], string> = {
  sending: 'Sending.',
  off: 'Not sending: it is switched off or not set.',
  'not-allowed': 'Not sending: the platform admin has not allowed organisations to send their own telemetry.',
  'host-not-allowed':
    'Not sending: the platform admin allows only some hosts, and this one is not among them.',
  suspended: 'Not sending: a platform admin has stopped this exporter.',
  'no-secret': 'Not sending: headers are asked for, and the secret TELEMETRY_HEADERS is not in the vault.',
  'bad-headers': 'Not sending: the secret TELEMETRY_HEADERS is not made of lines such as "Name: value".',
};

const NUMBER = new Intl.NumberFormat('en');

/**
 * Where this organisation's own metrics, traces and logs go (docs/telemetry.md). Shown to an admin of
 * a shared server; the setting is `tenantTelemetry`. Never shows a header or a secret: the headers are
 * the vault secret TELEMETRY_HEADERS, set under Secrets.
 */
export function TelemetrySection({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [status, setStatus] = useState<TelemetryStatus | null | 'absent'>(null);
  const [problem, setProblem] = useState('');
  const [said, setSaid] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [endpoint, setEndpoint] = useState('');
  const [headers, setHeaders] = useState(false);
  const [signals, setSignals] = useState({ metrics: true, traces: true, logs: true });
  const [sampling, setSampling] = useState('10');
  const [errors, setErrors] = useState<string[]>([]);
  const ids = { endpoint: useId(), sampling: useId() };

  const load = useCallback(async () => {
    try {
      const [next, settings] = await Promise.all([
        call('GET', '/api/settings/telemetry', TelemetryStatusSchema),
        call('GET', '/api/settings', SettingsResponseSchema),
      ]);
      setStatus(next);
      const mine = settings.settings.find((one) => one.key === 'tenantTelemetry');
      const value = mine?.value as
        | { enabled: boolean; endpoint: string; headers: boolean; signals: typeof signals; sampling: number }
        | null
        | undefined;
      if (value) {
        setEnabled(value.enabled);
        setEndpoint(value.endpoint);
        setHeaders(value.headers);
        setSignals(value.signals);
        setSampling(String(Math.round(value.sampling * 100)));
      }
    } catch (error) {
      if (error instanceof ChangeError && (error.status === 404 || error.status === 403)) setStatus('absent');
      else setProblem(`The telemetry could not be read. ${whyRefused(error)}`);
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again when a secret or a setting changed
  useEffect(() => {
    void load();
  }, [load, version]);

  if (status === 'absent') return null;

  const save = async () => {
    const percent = Number(sampling);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      setErrors(['Sampling must be a number from 0 to 100.']);
      return;
    }
    setErrors([]);
    setSaid('');
    try {
      await call('PUT', '/api/settings/tenantTelemetry', SettingsResponseSchema, {
        value: { enabled, endpoint: endpoint.trim(), headers, signals, sampling: percent / 100 },
      });
      setSaid('Saved. It can take a few seconds to take effect.');
      onChanged();
      await load();
    } catch (error) {
      if (error instanceof ChangeError && error.issues.length > 0) {
        setErrors(error.issues.map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message}`));
      } else setErrors([whyRefused(error)]);
    }
  };

  const remove = async () => {
    setErrors([]);
    try {
      await call('DELETE', '/api/settings/tenantTelemetry', SettingsResponseSchema);
      setEndpoint('');
      setHeaders(false);
      setSaid('Taken away. Nothing of this organisation is sent to a backend of its own.');
      onChanged();
      await load();
    } catch (error) {
      setErrors([whyRefused(error)]);
    }
  };

  const record = status?.record ?? null;
  return (
    <section id="section-telemetry" className="panel setting" aria-labelledby="telemetry-heading">
      <h2 id="telemetry-heading" className="setting-heading">
        Telemetry to a backend of your own
      </h2>
      <p className="muted">
        Sends this organisation's own metrics, traces and logs to an OpenTelemetry collector you run, over
        https. Only this organisation's, never another's, and never ticket text, names or addresses. The
        platform admin sees where it goes (the host only) and can stop it. If the collector needs a key, set
        the secret TELEMETRY_HEADERS under Secrets first, for "Headers for sending telemetry".
      </p>
      {problem && <p className="notice notice-warning">{problem}</p>}
      {status && (
        <>
          <p>{STATE_WORDS[status.state]}</p>
          {status.allowedHosts.length > 0 && (
            <p className="muted">The platform allows these hosts: {status.allowedHosts.join(', ')}.</p>
          )}
          {record && (
            <p className="muted">
              To {record.host}. {NUMBER.format(record.sent)} sent, {NUMBER.format(record.dropped)} dropped,{' '}
              {NUMBER.format(record.failed)} failed. Last send: {record.lastStatus}
              {record.lastAt ? ` at ${record.lastAt}` : ''}. Set by {record.setBy}.
            </p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <p>
              <label htmlFor={ids.endpoint}>Collector address (https)</label>
              <br />
              <input
                id={ids.endpoint}
                type="text"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                aria-describedby={errors.length > 0 ? `${ids.endpoint}-errors` : undefined}
                aria-invalid={errors.length > 0}
              />
            </p>
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                />{' '}
                Send
              </label>
            </p>
            <fieldset>
              <legend>What is sent</legend>
              {(['metrics', 'traces', 'logs'] as const).map((name) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={signals[name]}
                    onChange={(event) => setSignals({ ...signals, [name]: event.target.checked })}
                  />{' '}
                  {name[0]?.toUpperCase()}
                  {name.slice(1)}{' '}
                </label>
              ))}
            </fieldset>
            <p>
              <label htmlFor={ids.sampling}>Share of traces sent (percent)</label>
              <br />
              <input
                id={ids.sampling}
                type="text"
                inputMode="numeric"
                value={sampling}
                onChange={(event) => setSampling(event.target.value)}
              />
            </p>
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={headers}
                  onChange={(event) => setHeaders(event.target.checked)}
                />{' '}
                Send the headers kept in the secret {status.headersSecret.name}
              </label>
              {headers && !status.headersSecret.set && (
                <span className="field-error"> That secret is not in the vault yet.</span>
              )}
            </p>
            {errors.length > 0 && (
              <ul id={`${ids.endpoint}-errors`} role="alert" className="field-error">
                {errors.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <p>
              <button type="submit" className="button">
                Save
              </button>{' '}
              {(record || endpoint !== '') && (
                <button type="button" className="button" onClick={() => void remove()}>
                  Take it away
                </button>
              )}
              {said && <span role="status"> {said}</span>}
            </p>
          </form>
        </>
      )}
    </section>
  );
}
