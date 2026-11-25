import {
  type Evidence,
  type FlagStep,
  facesCustomers,
  type ProofCell,
  RUNG_WORDS,
  type Rung,
  type SliceProofResponse,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { LinkedText } from './LinkedText';
import { TableRegion, useLoad } from './load';
import { useModules } from './modules';
import { explainRelease, ReleaseApiError, releaseApi } from './release-api';
import './release-proof.css';

const day = (at: string): string => at.slice(0, 10);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const STATE_WORDS: Record<ProofCell['state'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  'not-run': 'Not run',
  none: 'None',
  void: 'Void',
};

/** Who, or which run, and when: all of it text. */
function from(evidence: Evidence): string {
  const who =
    evidence.kind === 'person'
      ? (evidence.by ?? 'a person')
      : evidence.commit
        ? `run ${evidence.commit.slice(0, 7)}`
        : 'a run';
  return `${who}, ${day(evidence.at)}${evidence.flag === 'n/a' ? '' : `, flag ${evidence.flag}`}`;
}

function Cell({ cell }: { cell: ProofCell }) {
  return (
    <td className={`proof-cell proof-${cell.state}`}>
      <span className="proof-state">{STATE_WORDS[cell.state]}</span>
      {cell.shown && (
        <span className="proof-by" title={cell.shown.note}>
          {from(cell.shown)}
        </span>
      )}
      {cell.state === 'void' && (
        <span className="visually-hidden">: the example changed after it was proved</span>
      )}
    </td>
  );
}

/** A dark ticket is merged, and inactive. The word is the marker; the colour only repeats it. */
export function DarkMark() {
  return <span className="dark-mark">Dark</span>;
}

function Recorded({ said, error }: { said: string | null; error: string | null }) {
  return (
    <>
      <p className="proof-said" role="status">
        {said ?? ''}
      </p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

interface FormProps {
  sliceKey: string;
  proof: SliceProofResponse;
  onDone(next: SliceProofResponse): void;
}

/** One person's proof of one example. Nothing is sent until the button is pressed. */
function ProofForm({ sliceKey, proof, onDone }: FormProps) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const result = form.get('result');
    const flag = form.get('flag');
    if ((result !== 'passed' && result !== 'failed') || (flag !== 'on' && flag !== 'off')) {
      setSaid(null);
      setError('Say whether it passed or failed, and whether the flag was on or off.');
      return;
    }
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      onDone(
        await releaseApi.recordProof(sliceKey, {
          exampleId: String(form.get('example') ?? ''),
          environment: String(form.get('environment') ?? ''),
          result,
          flag,
          note: String(form.get('note') ?? ''),
        }),
      );
      setSaid('Recorded.');
    } catch (caught) {
      setError(explainRelease(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="group proof-form">
      <summary>Record a proof of your own</summary>
      <form onSubmit={submit}>
        <p className="muted">It is recorded in your name, as a person's proof, on the slice's ticket.</p>
        <label htmlFor={`${id}-example`}>Example</label>
        <select id={`${id}-example`} name="example">
          {proof.grid.map((row) => (
            <option key={row.exampleId} value={row.exampleId}>
              {row.exampleId}
            </option>
          ))}
        </select>
        <label htmlFor={`${id}-environment`}>Environment</label>
        <select id={`${id}-environment`} name="environment" defaultValue={proof.proveIn}>
          {proof.environments.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <fieldset className="proof-choice">
          <legend>What you saw</legend>
          <label>
            <input type="radio" name="result" value="passed" /> Passed
          </label>
          <label>
            <input type="radio" name="result" value="failed" /> Failed
          </label>
        </fieldset>
        <fieldset className="proof-choice">
          <legend>The slice's flag at the time</legend>
          <label>
            <input type="radio" name="flag" value="on" /> Flag on
          </label>
          <label>
            <input type="radio" name="flag" value="off" /> Flag off
          </label>
        </fieldset>
        <label htmlFor={`${id}-note`}>Note</label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={500} />
        <button type="submit" className="button" aria-disabled={busy}>
          Record my proof
        </button>
        <Recorded said={said} error={error} />
      </form>
    </details>
  );
}

/** With an all-or-nothing flag: that the system as a whole passed, or did not, with the flag off. */
function SystemForm({ sliceKey, proof, onDone }: FormProps) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const result = form.get('system-result');
    if (result !== 'passed' && result !== 'failed') {
      setSaid(null);
      setError('Say whether the system passed or failed.');
      return;
    }
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      onDone(
        await releaseApi.recordSystem(sliceKey, {
          environment: String(form.get('environment') ?? ''),
          result,
          note: String(form.get('note') ?? ''),
        }),
      );
      setSaid('Recorded.');
    } catch (caught) {
      setError(explainRelease(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="group proof-form">
      <summary>Record how the system did with the flag off</summary>
      <form onSubmit={submit}>
        <p className="muted">
          The rest of the system, with this slice's flag off: the proof that shipping it dark breaks nothing.
        </p>
        <label htmlFor={`${id}-environment`}>Environment tested with the flag off</label>
        <select id={`${id}-environment`} name="environment" defaultValue={proof.proveIn}>
          {proof.environments.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <fieldset className="proof-choice">
          <legend>The system with the flag off</legend>
          <label>
            <input type="radio" name="system-result" value="passed" /> The system passed
          </label>
          <label>
            <input type="radio" name="system-result" value="failed" /> The system failed
          </label>
        </fieldset>
        <label htmlFor={`${id}-note`}>Note on the system with the flag off</label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={500} />
        <button type="submit" className="button" aria-disabled={busy}>
          Record it
        </button>
        <Recorded said={said} error={error} />
      </form>
    </details>
  );
}

/**
 * A step of the flag, as the person who made it records it. What the step draws is pointed out
 * before it is recorded; the person may go ahead, with a reason, and both are then kept.
 */
function FlagForm({ sliceKey, proof, onDone }: FormProps) {
  const id = useId();
  const [rung, setRung] = useState<Rung>(proof.flag.rungs[0] ?? 'off');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [advice, setAdvice] = useState<string[]>([]);
  const [reasonNeeded, setReasonNeeded] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const customers = facesCustomers(rung);

  const send = async (withReason: boolean) => {
    const element = formRef.current;
    if (busy || !element) return;
    const form = new FormData(element);
    const rehearsed = form.get('rehearsed');
    if (customers && rehearsed !== 'yes' && rehearsed !== 'no') {
      setSaid(null);
      setError('Say whether turning it off was rehearsed.');
      return;
    }
    const audience = String(form.get('audience') ?? '').trim();
    if (rung === 'group' && audience === '') {
      setSaid(null);
      setError('Say which group, or what percentage.');
      return;
    }
    const reason = String(form.get('reason') ?? '').trim();
    if (withReason && reason === '') {
      setReasonNeeded(true);
      return;
    }
    setBusy(true);
    setError(null);
    setSaid(null);
    setReasonNeeded(false);
    try {
      onDone(
        await releaseApi.recordFlagStep(sliceKey, {
          rung,
          audience: rung === 'group' ? audience : null,
          note: String(form.get('note') ?? ''),
          rehearsed: customers ? rehearsed === 'yes' : null,
          rehearsalNote: customers ? String(form.get('rehearsal') ?? '') : '',
          reason: withReason ? reason : null,
        }),
      );
      setAdvice([]);
      setSaid('Recorded.');
    } catch (caught) {
      if (caught instanceof ReleaseApiError && caught.code === 'flag_advice') setAdvice(caught.advice);
      else setError(explainRelease(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="group proof-form">
      <summary>Record a step of the flag</summary>
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          void send(false);
        }}
      >
        <p className="muted">
          Rangefinder switches no flag: this records, in your name, a step you have made yourself.
        </p>
        <label htmlFor={`${id}-rung`}>The flag is now</label>
        <select
          id={`${id}-rung`}
          value={rung}
          onChange={(event) => {
            // Choosing only changes which questions are asked: nothing is sent.
            setRung(event.target.value as Rung);
            setAdvice([]);
          }}
        >
          {proof.flag.rungs.map((one) => (
            <option key={one} value={one}>
              {capital(RUNG_WORDS[one])}
            </option>
          ))}
        </select>
        {rung === 'group' && (
          <>
            <label htmlFor={`${id}-audience`}>Which group, or what percentage</label>
            <input id={`${id}-audience`} name="audience" type="text" maxLength={100} />
          </>
        )}
        {customers && (
          <>
            <fieldset className="proof-choice">
              <legend>Turning it off is the rollback. Was it rehearsed?</legend>
              <label>
                <input type="radio" name="rehearsed" value="yes" /> Yes, turning it off was rehearsed
              </label>
              <label>
                <input type="radio" name="rehearsed" value="no" /> No, turning it off was not rehearsed
              </label>
            </fieldset>
            <label htmlFor={`${id}-rehearsal`}>About the rehearsal</label>
            <input id={`${id}-rehearsal`} name="rehearsal" type="text" maxLength={500} />
          </>
        )}
        <label htmlFor={`${id}-note`}>Note on this step</label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={500} />
        {advice.length === 0 ? (
          <button type="submit" className="button" aria-disabled={busy}>
            Record this step
          </button>
        ) : (
          <fieldset className="notice notice-warning proof-advice">
            <legend>Before you confirm</legend>
            <ul>
              {advice.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>
              This is advice. You may go ahead: what was pointed out and your reason are recorded with the
              step.
            </p>
            <label htmlFor={`${id}-reason`}>Why you are going ahead</label>
            <input id={`${id}-reason`} name="reason" type="text" maxLength={500} />
            {reasonNeeded && (
              <p className="field-error" role="alert">
                Say why you are going ahead.
              </p>
            )}
            <button type="button" className="button" aria-disabled={busy} onClick={() => void send(true)}>
              Record it all the same
            </button>
          </fieldset>
        )}
        <Recorded said={said} error={error} />
      </form>
    </details>
  );
}

function stepDetail(step: FlagStep): string {
  const parts: string[] = [];
  if (step.note) parts.push(step.note);
  if (step.rehearsed === true)
    parts.push(`Turning it off was rehearsed${step.rehearsalNote ? `: ${step.rehearsalNote}` : '.'}`);
  if (step.rehearsed === false)
    parts.push(`Turning it off was not rehearsed${step.rehearsalNote ? `: ${step.rehearsalNote}` : '.'}`);
  if (step.advice.length > 0)
    parts.push(
      `Pointed out first: ${step.advice.join(' ')} Went ahead because: ${step.reason ?? 'no reason given'}`,
    );
  return parts.join(' ');
}

function Flag({ flag }: { flag: SliceProofResponse['flag'] }) {
  const now = flag.steps.at(-1) ?? null;
  // Newest first, as the gate log is; a row is told apart by its place, since two steps can read alike.
  const rows = flag.steps.map((step, place) => ({ step, place })).reverse();
  return (
    <>
      <h3>Flag</h3>
      <ol className="flag-ladder" aria-label="Flag ladder">
        {flag.rungs.map((rung) => (
          <li key={rung} aria-current={now?.rung === rung ? 'step' : undefined}>
            {capital(RUNG_WORDS[rung])}
          </li>
        ))}
      </ol>
      <p>
        {now
          ? `${capital(RUNG_WORDS[now.rung])}${now.audience ? ` (${now.audience})` : ''} since ${day(now.at)}, recorded by ${now.by}.`
          : 'No step of the flag is recorded, so where it stands is not known.'}{' '}
        <span className="muted">
          {flag.source === 'recorded'
            ? 'As people have recorded it here: no flag service is asked.'
            : `According to ${flag.source}.`}
        </span>
      </p>
      {flag.mismatch && (
        <p className="notice notice-warning">
          {flag.mismatch}{' '}
          <span className="muted">Whichever is behind is for its owner to put right: nothing is moved.</span>
        </p>
      )}
      {rows.length > 0 && (
        <TableRegion label="Flag history">
          <table>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Step</th>
                <th scope="col">Who</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ step, place }) => (
                <tr key={`${place}:${step.at}`}>
                  <td className="key">
                    <time dateTime={step.at}>{day(step.at)}</time>
                  </td>
                  <td>
                    {capital(RUNG_WORDS[step.rung])}
                    {step.audience ? ` (${step.audience})` : ''}
                  </td>
                  <td>{step.by}</td>
                  <td>
                    <LinkedText text={stepDetail(step)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableRegion>
      )}
    </>
  );
}

function Proof({
  sliceKey,
  proof,
  onDone,
}: {
  sliceKey: string;
  proof: SliceProofResponse;
  onDone(next: SliceProofResponse): void;
}) {
  const { proved, dark, lastRun } = proof;
  const darkTasks = dark.tasks.join(', ');
  return (
    <>
      <p>
        {proved.state === 'proved' && `Proved in ${proved.environment}.`}
        {proved.state === 'not-proved' && `Not proved in ${proved.environment}.`}
        {proved.state === 'n/a' && `Whether it is proved in ${proved.environment}: n/a.`}{' '}
        <span className="muted">
          {proof.flag.level === 'all-or-nothing'
            ? 'Every example must pass there with the flag on, and the system with the flag off.'
            : 'Every example must pass there with the flag on.'}
        </span>
      </p>
      {proved.reasons.length > 0 && (
        <ul className="plain-list proof-reasons">
          {proved.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {(dark.slice || dark.tasks.length > 0) && (
        <p>
          <DarkMark />{' '}
          {dark.slice
            ? `This slice carries the "${dark.label}" label: merged, and inactive.`
            : `Merged and inactive, by the "${dark.label}" label:`}{' '}
          {dark.tasks.length > 0 &&
            (dark.slice ? `So do its tasks ${darkTasks}.` : `its tasks ${darkTasks}.`)}
        </p>
      )}
      {proof.grid.length > 0 && (
        <TableRegion label="Examples against environments">
          <table className="proof-grid">
            <thead>
              <tr>
                <th scope="col">Example</th>
                {proof.environments.map((name) => (
                  <th key={name} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {proof.grid.map((row) => (
                <tr key={row.exampleId}>
                  <th scope="row" className="key">
                    {row.exampleId}
                  </th>
                  {row.cells.map((cell) => (
                    <Cell key={cell.environment} cell={cell} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableRegion>
      )}
      {proof.system.length > 0 && (
        <ul className="plain-list">
          {proof.system.map((system) => (
            <li key={`${system.environment}:${system.flag}`}>
              The system with the flag {system.flag} in {system.environment}: {system.result},{' '}
              {system.kind === 'person'
                ? (system.by ?? 'a person')
                : system.commit
                  ? `run ${system.commit.slice(0, 7)}`
                  : 'a run'}
              , {day(system.at)}.
            </li>
          ))}
        </ul>
      )}
      {lastRun && (
        <p className="muted">
          Last run reported, {day(lastRun.at)} in {lastRun.environment}: {lastRun.tests.toLocaleString('en')}{' '}
          tests, {lastRun.tagged.toLocaleString('en')} naming an example of this slice,{' '}
          {lastRun.untagged.toLocaleString('en')} naming none ({lastRun.failedUntagged.toLocaleString('en')}{' '}
          of those failed).
          {lastRun.unknown.length > 0 &&
            ` Tests named examples this slice does not have: ${lastRun.unknown.join(', ')}.`}
        </p>
      )}
      {proof.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {proof.canWrite && proof.grid.length > 0 && (
        <ProofForm sliceKey={sliceKey} proof={proof} onDone={onDone} />
      )}
      {proof.canWrite && proof.flag.level === 'all-or-nothing' && (
        <SystemForm sliceKey={sliceKey} proof={proof} onDone={onDone} />
      )}
      <Flag flag={proof.flag} />
      {proof.canWrite && proof.flag.recordable && (
        <FlagForm sliceKey={sliceKey} proof={proof} onDone={onDone} />
      )}
      {!proof.canWrite && (
        <p className="muted">
          Writing to the tracker is switched off for this deployment, so nothing can be recorded here.
        </p>
      )}
    </>
  );
}

/**
 * The proof of a slice, its flag and its dark marker. Only there with the release module on. It
 * loads apart from the slice, so a failure here leaves only its own message. Everything in it is
 * shown as plain text: it is read back from notes on the ticket.
 */
export function SliceProof({ sliceKey, onRecorded }: { sliceKey: string; onRecorded?: () => void }) {
  const on = useModules()?.release === true;
  if (!on) return null;
  return <Loaded sliceKey={sliceKey} onRecorded={onRecorded} />;
}

function Loaded({ sliceKey, onRecorded }: { sliceKey: string; onRecorded?: (() => void) | undefined }) {
  const load = useCallback(() => releaseApi.getSliceProof(sliceKey), [sliceKey]);
  const { state, retry } = useLoad(load);
  /** What the last thing recorded here answered with: newer than what was loaded. */
  const [recorded, setRecorded] = useState<{ sliceKey: string; proof: SliceProofResponse } | null>(null);
  // Nothing until the answer is in, so the section does not flash a state it is about to leave.
  if (state.status === 'loading') return null;
  const proof =
    recorded?.sliceKey === sliceKey ? recorded.proof : state.status === 'loaded' ? state.data : null;
  return (
    <section className="slice-proof">
      <h2>Proof</h2>
      {proof === null && state.status === 'failed' && (
        <p className="muted">
          {state.error instanceof ApiError ? explainRelease(state.error) : 'Something went wrong'}{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {proof !== null && (
        <Proof
          sliceKey={sliceKey}
          proof={proof}
          onDone={(next) => {
            setRecorded({ sliceKey, proof: next });
            onRecorded?.();
          }}
        />
      )}
    </section>
  );
}
