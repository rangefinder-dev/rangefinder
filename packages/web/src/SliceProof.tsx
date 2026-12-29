import {
  type Evidence,
  evidenceKinds,
  evidenceKindsSaid,
  type FlagGateAnswer,
  type FlagStep,
  facesCustomers,
  type ProofCell,
  RUNG_WORDS,
  type Rung,
  type SliceProofResponse,
  STOOD_AGAINST_WORDS,
  type StoodAgainst,
  standInOnlyAdvice,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { FlagServiceLines } from './FlagServiceLines';
import { LinkedText } from './LinkedText';
import { TableRegion, useLoad } from './load';
import { useModules } from './modules';
import { OfferReleased } from './OfferReleased';
import { explainRelease, ReleaseApiError, releaseApi } from './release-api';
import { ExploratoryTime } from './SliceProofExploratory';
import { TesterQuestions } from './SliceProofTester';
import './release-proof.css';

const day = (at: string): string => at.slice(0, 10);
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What an environment talks to, beside its name at the head of its column. */
const COLUMN_STOOD: Record<StoodAgainst, string> = {
  'stand-in': 'a stand-in',
  real: 'the real system',
  'not-known': STOOD_AGAINST_WORDS['not-known'],
};

const STATE_WORDS: Record<ProofCell['state'], string> = {
  passed: 'Passed',
  overridden: 'Overridden',
  failed: 'Failed',
  'failed-since-passed': 'Failed since it passed',
  disagree: 'Run and person disagree',
  unconfirmed: 'Unconfirmed wording',
  'flag-unknown': 'Flag not said',
  'not-run': 'Not run',
  none: 'None',
  void: 'Void',
};

const who = (evidence: Pick<Evidence, 'kind' | 'by' | 'commit'>): string =>
  evidence.kind === 'person'
    ? (evidence.by ?? 'a person')
    : evidence.commit
      ? `run ${evidence.commit.slice(0, 7)}`
      : 'a run';

const RESULT_WORDS: Record<Evidence['result'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  'not-run': 'Not run',
};

/** One result in full: what, who or which run, when, with which flag state. All of it text. */
function resultLine(evidence: Evidence, hash: string, stood?: StoodAgainst): string {
  const what = `${RESULT_WORDS[evidence.result]}${evidence.override ? ', as an override of the failing run' : ''}`;
  // Stand-in or real, by the environment map: said of every result, only where there is a map.
  const flag = `${evidence.flag === 'n/a' ? ', no flag state' : `, flag ${evidence.flag}`}${stood ? `, ${STOOD_AGAINST_WORDS[stood]}` : ''}`;
  const extra = [
    evidence.passedAt ? ` (it passed on ${day(evidence.passedAt)})` : '',
    evidence.exampleHash !== hash ? ' (for earlier wording)' : '',
    evidence.tagged ? ' (the tag names this wording)' : '',
    evidence.unconfirmed && !evidence.confirmedBy
      ? ' (the test is not shown to have changed with the wording)'
      : '',
    evidence.confirmedBy
      ? ` (${evidence.confirmedBy} confirmed the test still fits${evidence.confirmedAt ? `, ${day(evidence.confirmedAt)}` : ''})`
      : '',
  ].join('');
  return `${what}: ${who(evidence)}, ${day(evidence.at)}${flag}${extra}`;
}

function Cell({
  cell,
  row,
  onConfirm,
  stood,
}: {
  cell: ProofCell;
  row: { exampleId: string; hash: string };
  onConfirm: ((exampleId: string, environment: string) => void) | null;
  stood?: StoodAgainst | undefined;
}) {
  return (
    <td className={`proof-cell proof-${cell.state}`}>
      <span className="proof-state">{STATE_WORDS[cell.state]}</span>
      {/* Every result the cell holds is drawn: a pass never hides a failure behind it. */}
      {cell.results.map((one) => (
        <span key={`${one.kind}:${one.flag}:${one.exampleHash}:${one.at}`} className="proof-by">
          {resultLine(one, row.hash, stood)}
          {/* A person's note is on the page as text: a phone has no hover. */}
          {one.note && <span className="proof-note">“{one.note}”</span>}
        </span>
      ))}
      {cell.state === 'void' && (
        <span className="visually-hidden">: the example changed after it was proved</span>
      )}
      {cell.state === 'unconfirmed' && onConfirm && (
        <button
          type="button"
          className="button proof-confirm"
          aria-label={`Confirm the test still fits ${row.exampleId} in ${cell.environment}`}
          onClick={() => onConfirm(row.exampleId, cell.environment)}
        >
          Confirm the test still fits
        </button>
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
    const override = form.get('override') === 'yes';
    const note = String(form.get('note') ?? '');
    if (override && (result !== 'passed' || note.trim() === '')) {
      setSaid(null);
      setError(
        result !== 'passed'
          ? 'Only a pass can override a failing run.'
          : 'An override needs its reason in the note.',
      );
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
          note,
          override,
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
        <label className="proof-override">
          <input type="checkbox" name="override" value="yes" /> This overrides a failing run: I have proved it
          by hand, and the note says why. It is shown as an override wherever the result is shown.
        </label>
        <label htmlFor={`${id}-note`}>Note</label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={300} />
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
    const override = form.get('override') === 'yes';
    const note = String(form.get('note') ?? '');
    if (override && (result !== 'passed' || note.trim() === '')) {
      setSaid(null);
      setError(
        result !== 'passed'
          ? 'Only a pass can override a failing run.'
          : 'An override needs its reason in the note.',
      );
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
          note,
          override,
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
        <label className="proof-override">
          <input type="checkbox" name="override" value="yes" /> This overrides a failing run of the whole
          suite with the flag off: the note says why.
        </label>
        <label htmlFor={`${id}-note`}>Note on the system with the flag off</label>
        <textarea id={`${id}-note`} name="note" rows={2} maxLength={300} />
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
  /** The gates the step breaks, as the server named them: answered by the same words as the advice. */
  const [gates, setGates] = useState<ReleaseApiError['gates']>([]);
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
          reason: withReason && advice.length > 0 ? reason : null,
          ...(withReason && gates.length > 0 ? { comment: reason, gates: gates.map((gate) => gate.id) } : {}),
        }),
      );
      setAdvice([]);
      setGates([]);
      setSaid('Recorded.');
    } catch (caught) {
      if (
        caught instanceof ReleaseApiError &&
        (caught.code === 'flag_advice' || (caught.code === 'comment_needed' && caught.gates.length > 0))
      ) {
        // One confirmation: what was pointed out and the gates to answer come together.
        setAdvice(caught.advice);
        setGates(caught.code === 'comment_needed' ? caught.gates : []);
      } else setError(explainRelease(caught));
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
            setGates([]);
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
        {advice.length === 0 && gates.length === 0 ? (
          <button type="submit" className="button" aria-disabled={busy}>
            Record this step
          </button>
        ) : (
          <fieldset className="notice notice-warning proof-advice">
            <legend>Before you confirm</legend>
            <ul>
              {gates.map((gate) => (
                <li key={gate.id}>{`${gate.name}: ${gate.reason}`}</li>
              ))}
              {advice.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {gates.length > 0 && (
              <p>
                This asks for a comment and never stops you: with your comment the step is recorded, and the
                comment is kept in the gate log.
              </p>
            )}
            {advice.length > 0 && (
              <p>
                This is advice. You may go ahead: what was pointed out and your reason are recorded with the
                step.
              </p>
            )}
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

function stepDetail(step: FlagStep, answers: readonly FlagGateAnswer[] = []): string {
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
  // The gate comment given with this step, whole: kept in a note of its own beside the flag's record.
  for (const answer of answers) {
    if (answer.unrecorded === undefined && answer.rung === step.rung && answer.at === step.at) {
      parts.push(
        `Gate comment (${answer.gates.join(', ')})${
          answer.givenAt
            ? `, given on ${day(answer.givenAt)} with a try at this step that was not recorded`
            : ''
        }: ${answer.comment}`,
      );
    }
  }
  return parts.join(' ');
}

/**
 * The flag's one name: from the approved plan where it gives one, else as a person recorded it.
 * Two different names are pointed out. Where the approved plan names it, the name is the plan's
 * to change, and nothing here records over it.
 */
function FlagName({
  sliceKey,
  flag,
  canRecord,
  onDone,
}: {
  sliceKey: string;
  flag: SliceProofResponse['flag'];
  canRecord: boolean;
  onDone(next: SliceProofResponse): void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const held = flag.name;
  if (held === undefined || flag.level === 'none') return null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await releaseApi.recordFlagName(sliceKey, name.trim()));
      setName('');
    } catch (failed) {
      setError(
        failed instanceof ReleaseApiError || failed instanceof ApiError
          ? explainRelease(failed)
          : 'That could not be recorded just now.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>
        {held.name === null
          ? 'No name is known for this slice’s flag.'
          : `Flag name: ${held.name}, ${held.from === 'approved-plan' ? 'from the approved plan' : 'as a person recorded it'}.`}
      </p>
      {held.pointedOut.map((line) => (
        <p key={line} className="notice">
          {line}
        </p>
      ))}
      {canRecord && held.from !== 'approved-plan' && (
        <form onSubmit={(event) => void submit(event)} className="inline-form">
          <label htmlFor={`${id}-name`}>The flag’s name, as it is in the code</label>{' '}
          <input
            id={`${id}-name`}
            type="text"
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />{' '}
          <button type="submit" className="button" disabled={busy || name.trim() === ''}>
            Record the flag’s name
          </button>
          <span className="muted"> One slice, one flag, one name: the same in every repository.</span>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </>
  );
}

function Flag({ flag }: { flag: SliceProofResponse['flag'] }) {
  const now = flag.steps.at(-1) ?? null;
  // Newest first, as the gate log is; a row is told apart by its place, since two steps can read alike.
  const rows = flag.steps.map((step, place) => ({ step, place })).reverse();
  if (flag.level === 'none') {
    return (
      <>
        <h3>Flag</h3>
        <p className="muted">
          Slices here are released behind no flag (release.flagLevel is none), so there is no ladder and no
          flag state to record.
        </p>
      </>
    );
  }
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
      {flag.service && <FlagServiceLines service={flag.service} />}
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
                    <LinkedText text={stepDetail(step, flag.gateAnswers)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableRegion>
      )}
      {(flag.gateAnswers ?? []).some((answer) => answer.unrecorded !== undefined) && (
        <ul aria-label="Gate answers with no step recorded">
          {(flag.gateAnswers ?? [])
            .filter((answer) => answer.unrecorded !== undefined)
            .map((answer) => (
              <li key={`${answer.rung} ${answer.at}`}>
                <LinkedText
                  text={`Gate answer (${answer.gates.join(', ')}) for a step to ${RUNG_WORDS[answer.rung]}, given on ${day(answer.at)}: ${answer.unrecorded} The comment: ${answer.comment}`}
                />
              </li>
            ))}
        </ul>
      )}
      {flag.dropped > 0 && (
        <p className="muted">
          {flag.dropped === 1
            ? '1 older step is no longer kept'
            : `${flag.dropped.toLocaleString('en')} older steps are no longer kept`}
          : the ticket's note has room for the newest only.
        </p>
      )}
    </>
  );
}

const LEVEL_RULE: Record<SliceProofResponse['flag']['level'], string> = {
  'all-or-nothing':
    'Every example must pass there with the flag on, and the whole suite with the flag off. A failure newer than a pass undoes it.',
  targeted: 'Every example must pass there with the flag on. A failure newer than a pass undoes it.',
  gradual: 'Every example must pass there with the flag on. A failure newer than a pass undoes it.',
  none: 'Every example must pass there. A failure newer than a pass undoes it.',
};

function Proof({
  sliceKey,
  proof,
  onDone,
}: {
  sliceKey: string;
  proof: SliceProofResponse;
  onDone(next: SliceProofResponse): void;
}) {
  const { proved, dark, runs } = proof;
  const darkTasks = dark.tasks.join(', ');
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // A slice the tracker shows from several stories is recorded for like any other: what is kept
  // goes on the story it is shown under, and the server says so when it cannot be.
  const canRecord = proof.canWrite;
  const confirm = async (exampleId: string, environment: string) => {
    if (confirming) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      onDone(await releaseApi.confirmWording(sliceKey, { exampleId, environment }));
    } catch (caught) {
      setConfirmError(explainRelease(caught));
    } finally {
      setConfirming(false);
    }
  };
  return (
    <>
      <p>
        {proved.state === 'proved' && `Evidence complete in ${proved.environment}.`}
        {proved.state === 'not-proved' && `Evidence not complete in ${proved.environment}.`}
        {proved.state === 'n/a' && `Whether the evidence is complete in ${proved.environment}: n/a.`}{' '}
        <span className="muted">{LEVEL_RULE[proof.flag.level]}</span>
      </p>
      {proved.reasons.length > 0 && (
        <ul className="plain-list proof-reasons">
          {proved.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {proved.pointedOut.length > 0 && (
        <ul className="plain-list proof-pointed">
          {proved.pointedOut.map((line) => (
            <li key={line}>Worth a look: {line}</li>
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
        <>
          <TableRegion label="Examples against environments">
            <table className="proof-grid">
              <thead>
                <tr>
                  <th scope="col">Example</th>
                  {proof.environments.map((name) => (
                    <th key={name} scope="col">
                      {name}
                      {proof.stoodAgainst && ` (${COLUMN_STOOD[proof.stoodAgainst[name] ?? 'not-known']})`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {proof.grid.map((row) => (
                  <tr key={row.exampleId}>
                    <th scope="row" className="key">
                      {row.exampleId}
                      <span className="proof-hash">@{row.hash.slice(0, 6)}</span>
                    </th>
                    {row.cells.map((cell) => (
                      <Cell
                        key={cell.environment}
                        cell={cell}
                        row={row}
                        stood={
                          proof.stoodAgainst
                            ? (proof.stoodAgainst[cell.environment] ?? 'not-known')
                            : undefined
                        }
                        onConfirm={
                          canRecord ? (example, environment) => void confirm(example, environment) : null
                        }
                      />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
          <ul className="plain-list" aria-label="What the evidence rests on">
            {evidenceKindsSaid(evidenceKinds(proof.grid, proved.environment), proved.environment).map(
              (line) => (
                <li key={line}>{line}</li>
              ),
            )}
          </ul>
          {standInOnlyAdvice(proof.standInOnly ?? []) !== null && (
            <p className="notice">{standInOnlyAdvice(proof.standInOnly ?? [])}</p>
          )}
          <p className="muted">
            The letters after each example are the short hash of its wording now. A test may carry them in its
            tag, as in [{proof.grid[0]?.exampleId}@{proof.grid[0]?.hash.slice(0, 6)}], to say which wording it
            proves.
          </p>
          {confirmError && (
            <p className="field-error" role="alert">
              {confirmError}
            </p>
          )}
        </>
      )}
      {proof.system.length > 0 && (
        <ul className="plain-list">
          {proof.system.map((system) => (
            <li key={`${system.environment}:${system.flag}:${system.kind}`}>
              The system with the flag {system.flag} in {system.environment}: {system.result}
              {system.override ? ', as an override of the failing run' : ''}, {who(system)}, {day(system.at)}
              {system.kind === 'automated' &&
                system.tests !== undefined &&
                ` (${system.tests.toLocaleString('en')} tests, ${(system.failed ?? 0).toLocaleString('en')} failed outside the slice's examples, ${(system.skipped ?? 0).toLocaleString('en')} skipped)`}
              .{system.note && <span className="proof-note"> “{system.note}”</span>}
            </li>
          ))}
        </ul>
      )}
      {runs.length > 0 && (
        <ul className="plain-list muted" aria-label="Runs reported">
          {runs.map((run) => (
            <li key={`${run.at}:${run.environment}:${run.flag}`}>
              {day(run.at)} in {run.environment}, {run.flag === 'n/a' ? 'no flag state' : `flag ${run.flag}`}
              {run.commit ? `, run ${run.commit.slice(0, 7)}` : ''}: {run.tests.toLocaleString('en')} tests,{' '}
              {run.tagged.toLocaleString('en')} naming an example of this slice,{' '}
              {run.untagged.toLocaleString('en')} naming none ({run.failedUntagged.toLocaleString('en')} of
              those failed), {run.skipped.toLocaleString('en')} skipped
              {run.wholeSuite ? ', declared the whole suite' : ''}.
              {run.unknown.length > 0 &&
                ` Tests named examples this slice does not have: ${run.unknown.join(', ')}.`}
              {run.oldWording.length > 0 && ` A test names the old wording of: ${run.oldWording.join(', ')}.`}
            </li>
          ))}
        </ul>
      )}
      {proof.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {/* The tester's two questions: a person's recorded answers. Advice; nothing is held back by them. */}
      <TesterQuestions
        sliceKey={sliceKey}
        tester={proof.tester ?? { automatedBuild: null, leftByHand: null }}
        canWrite={canRecord}
        onDone={(next) => onDone({ ...proof, ...next })}
      />
      {/* How long the tester explored by hand: a person's own word, recorded in their name. Advice. */}
      <ExploratoryTime
        sliceKey={sliceKey}
        exploratory={proof.exploratory}
        canWrite={canRecord}
        onDone={(next) => onDone({ ...proof, ...next })}
      />
      {canRecord && proof.grid.length > 0 && <ProofForm sliceKey={sliceKey} proof={proof} onDone={onDone} />}
      {canRecord && proof.flag.level === 'all-or-nothing' && (
        <SystemForm sliceKey={sliceKey} proof={proof} onDone={onDone} />
      )}
      <Flag flag={proof.flag} />
      {proof.offerReleased === true && <OfferReleased sliceKey={sliceKey} />}
      <FlagName sliceKey={sliceKey} flag={proof.flag} canRecord={canRecord} onDone={onDone} />
      {canRecord && proof.flag.recordable && proof.flag.rungs.length > 0 && (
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
