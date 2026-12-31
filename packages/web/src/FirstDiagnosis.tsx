import {
  type DiagnosisAnswer,
  type DiagnosisResponse,
  DiagnosisResponseSchema,
  MAX_FIRST_DIAGNOSIS_CHARS,
  MAX_PASTED_CHARS,
} from '@rangefinder-dev/core/model';
import { useId, useState } from 'react';
import { explainRefusal, noteRequest } from './note-api';

/**
 * "First diagnosis": what changed before it started, when it started, and the errors a person
 * pasted, shown with no model at all. A model is asked only when the person presses its own
 * button, and what it says is shown apart, marked as from a model, as advice only. Nothing here is
 * kept unless the person saves their own words. Everything shown is text.
 */

type Saved = NonNullable<DiagnosisResponse['saved']>;

const kindWords: Record<string, string> = {
  changed: 'Changed',
  started: 'Started',
  errors: 'Errors pasted',
  linked: 'Linked',
  build: 'Build',
  alert: 'Alert',
  measure: 'Measure',
  dashboard: 'Dashboard',
};

const readWhen = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function ModelAnswer({ answer }: { answer: DiagnosisAnswer }) {
  const headingId = useId();
  const dropped = [
    answer.droppedUnknownEvidence > 0 &&
      `${plural(answer.droppedUnknownEvidence, 'hypothesis was', 'hypotheses were')} dropped because ${answer.droppedUnknownEvidence === 1 ? 'it cites' : 'they cite'} evidence that is not in the pack.`,
    answer.droppedMalformed > 0 &&
      `${plural(answer.droppedMalformed, 'hypothesis was', 'hypotheses were')} dropped because ${answer.droppedMalformed === 1 ? 'it was' : 'they were'} not in the shape asked for.`,
    answer.notShown > 0 &&
      `${plural(answer.notShown, 'more hypothesis is', 'more hypotheses are')} not shown: at most five are.`,
  ].filter((line): line is string => typeof line === 'string');
  return (
    <section aria-labelledby={headingId} className="first-diagnosis-model">
      <h3 id={headingId}>From a model</h3>
      <p>{answer.advice}</p>
      {answer.cutOff && <p>The answer stopped before it was whole, so none of it is shown.</p>}
      {answer.notRead && <p>The answer was not in the shape asked for, so none of it is shown.</p>}
      {answer.hypotheses.length > 0 && (
        <ol>
          {answer.hypotheses.map((one) => (
            <li key={one.title}>
              <strong>{one.title}</strong>
              {one.confidence && <div>How sure the model says it is: {one.confidence}</div>}
              <div>Evidence: {one.evidence.join(', ')}</div>
              <div>Would confirm it: {one.confirms}</div>
              <div>Would disprove it: {one.disproves}</div>
              <div>
                First check: {one.firstCheck}
                {one.changesProduction === true && ' (this would change production: look twice)'}
              </div>
            </li>
          ))}
        </ol>
      )}
      {answer.setAside.length > 0 && (
        <>
          <p>Other causes it considered, and why it set them aside:</p>
          <ul>
            {answer.setAside.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {answer.needToSee.length > 0 && (
        <>
          <p>What else it says it would need to see:</p>
          <ul>
            {answer.needToSee.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {dropped.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {answer.ignored > 0 && <p>{plural(answer.ignored, 'extra field was', 'extra fields were')} ignored.</p>}
    </section>
  );
}

export function FirstDiagnosis({ incident, build }: { incident?: string; build?: string }) {
  const pasteId = useId();
  const wordsId = useId();
  const [pasted, setPasted] = useState('');
  const [own, setOwn] = useState('');
  const [response, setResponse] = useState<DiagnosisResponse | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (ask: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const body = {
        ...(incident === undefined ? { build } : { incident }),
        ...(pasted.trim() === '' ? {} : { pasted }),
        ...(ask ? { ask: true } : {}),
      };
      const got = await noteRequest('/api/diagnosis', DiagnosisResponseSchema, body);
      setResponse(got);
      setSaved(got.saved);
    } catch (error) {
      setProblem(explainRefusal(error));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (incident === undefined) return;
    setBusy(true);
    setProblem(null);
    try {
      const got = await noteRequest(
        `/api/incidents/${encodeURIComponent(incident)}/first-diagnosis`,
        DiagnosisResponseSchema.shape.saved.unwrap(),
        { text: own },
      );
      setSaved(got);
      setOwn('');
    } catch (error) {
      setProblem(explainRefusal(error));
    } finally {
      setBusy(false);
    }
  };

  const pack = response?.pack;
  return (
    <section className="first-diagnosis" aria-label="First diagnosis">
      <h2>First diagnosis</h2>
      <p>
        Logs are not read here. The errors are what you paste. What changed and when it started come from the
        tracker and the code host. Alerts and measures appear only if your admin connected a source of them,
        and each says where it was read from and when.
      </p>
      <label htmlFor={pasteId}>Paste the errors</label>
      <textarea
        id={pasteId}
        value={pasted}
        maxLength={MAX_PASTED_CHARS * 4}
        rows={5}
        onChange={(event) => setPasted(event.target.value)}
      />
      <div>
        <button type="button" className="button" disabled={busy} onClick={() => void run(false)}>
          Show the first ten minutes
        </button>{' '}
        {response?.ask.available && (
          <button type="button" className="button" disabled={busy} onClick={() => void run(true)}>
            Ask for a first diagnosis
          </button>
        )}
      </div>
      {problem !== null && <p role="alert">{problem}</p>}
      {response && !response.ask.available && response.ask.reason && <p>{response.ask.reason}</p>}
      {pack && (
        <div className="first-diagnosis-pack">
          <p>
            {pack.subject.title} ({pack.subject.key}). {pack.startedAt.words}
          </p>
          <ul>
            {pack.evidence.map((one) => (
              <li key={one.id}>
                <span>{one.id}</span> <span>{kindWords[one.kind] ?? one.kind}</span>: <span>{one.text}</span>
                {one.source !== undefined && (
                  <span className="muted">
                    {' '}
                    (source: {one.source}
                    {one.readAt ? `, read ${readWhen(one.readAt)}` : ''})
                  </span>
                )}
                {one.kind === 'dashboard' && one.url?.startsWith('https://') && (
                  <>
                    {' '}
                    <a href={one.url} target="_blank" rel="noreferrer noopener">
                      Open it (a link only: Rangefinder does not open it)
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
          {pack.pasted && <pre>{pack.pasted.text}</pre>}
          {pack.pasted?.cut && <p>The pasted text was cut to {MAX_PASTED_CHARS} characters.</p>}
          {pack.notes.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {pack.cannotSee.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      {response?.prompt && (
        <section aria-label="Prompt for your own agent">
          <h3>Prompt for your own agent</h3>
          <pre>{response.prompt}</pre>
        </section>
      )}
      {response?.answer && <ModelAnswer answer={response.answer} />}
      {response?.canSave && (
        <div className="first-diagnosis-own">
          {saved && saved.entries.length > 0 && (
            <ul>
              {saved.entries.map((entry) => (
                <li key={`${entry.at}${entry.text}`}>
                  {entry.text} <time dateTime={entry.at}>{entry.at.slice(0, 16).replace('T', ' ')} UTC</time>
                </li>
              ))}
            </ul>
          )}
          {saved && saved.dropped > 0 && (
            <p>{plural(saved.dropped, 'older entry is', 'older entries are')} not kept.</p>
          )}
          <label htmlFor={wordsId}>Your own words</label>
          <textarea
            id={wordsId}
            value={own}
            maxLength={MAX_FIRST_DIAGNOSIS_CHARS * 2}
            rows={3}
            onChange={(event) => setOwn(event.target.value)}
          />
          <button
            type="button"
            className="button"
            disabled={busy || own.trim() === ''}
            onClick={() => void save()}
          >
            Save these words on the incident
          </button>
        </div>
      )}
    </section>
  );
}
