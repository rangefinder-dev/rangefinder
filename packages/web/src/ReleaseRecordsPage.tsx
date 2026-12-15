import {
  facesCustomers,
  type ReleaseDecisionPage,
  type ReleaseFlagResponse,
  type ReleaseRecordShown,
  RUNG_WORDS,
  type Rung,
  roadmapDay,
} from '@rangefinder-dev/core/model';
import { useCallback, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { explainRelease, ReleaseApiError, releaseApi } from './release-api';
import { stageLabel } from './stage-label';
import { PageHeader } from './ui/PageHeader';
import './release-proof.css';

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** One step of the release flag, as the person who made it records it. Advice is pointed out first, never a block. */
function ReleaseFlagForm({
  releaseKey,
  flag,
  onDone,
}: {
  releaseKey: string;
  flag: ReleaseFlagResponse;
  onDone: (flag: ReleaseFlagResponse) => void;
}) {
  const id = useId();
  const [rung, setRung] = useState<Rung>(flag.rungs[0] ?? 'off');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [advice, setAdvice] = useState<string[]>([]);
  const [gates, setGates] = useState<ReleaseApiError['gates']>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const customers = facesCustomers(rung);

  const send = async (withReason: boolean) => {
    const element = formRef.current;
    if (busy || !element) return;
    const form = new FormData(element);
    const rehearsed = form.get('rehearsed');
    if (customers && rehearsed !== 'yes' && rehearsed !== 'no') {
      setError('Say whether turning it off was rehearsed.');
      return;
    }
    const audience = String(form.get('audience') ?? '').trim();
    if (rung === 'group' && audience === '') {
      setError('Say which group, or what percentage.');
      return;
    }
    const reason = String(form.get('reason') ?? '').trim();
    if (withReason && reason === '') {
      setError('Say why you are going ahead.');
      return;
    }
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      onDone(
        await releaseApi.recordReleaseFlagStep(releaseKey, {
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
        setAdvice(caught.advice);
        setGates(caught.code === 'comment_needed' ? caught.gates : []);
      } else setError(explainRelease(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="group proof-form">
      <summary>Record a step of the release flag</summary>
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
        <label htmlFor={`${id}-rung`}>The release flag is now</label>
        <select
          id={`${id}-rung`}
          value={rung}
          onChange={(event) => {
            setRung(event.target.value as Rung);
            setAdvice([]);
            setGates([]);
          }}
        >
          {flag.rungs.map((one) => (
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
            <p>
              This is advice. You may go ahead: what was pointed out and your reason are recorded with the
              step.
            </p>
            <label htmlFor={`${id}-reason`}>Why you are going ahead</label>
            <input id={`${id}-reason`} name="reason" type="text" maxLength={500} />
            <button type="button" className="button" aria-disabled={busy} onClick={() => void send(true)}>
              Record it all the same
            </button>
          </fieldset>
        )}
        <p className="proof-said" role="status">
          {said ?? ''}
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}

/** The owner's decision on the release: kept on the release itself; an earlier one stays, marked replaced. */
function ReleaseDecision({ releaseKey }: { releaseKey: string }) {
  const id = useId();
  const load = useCallback(() => releaseApi.getReleaseDecision(releaseKey), [releaseKey]);
  const { state } = useLoad(load);
  const [fresh, setFresh] = useState<ReleaseDecisionPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<ReleaseApiError['gates']>([]);
  const [busy, setBusy] = useState(false);
  const reason = useRef<HTMLTextAreaElement>(null);
  const comment = useRef<HTMLInputElement>(null);
  if (state.status !== 'loaded') return null;
  const page = fresh ?? state.data;
  const decide = async (decision: 'release' | 'do-not-release') => {
    const why = reason.current?.value.trim() ?? '';
    if (why === '') {
      setError('Say why.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const words = comment.current?.value.trim() ?? '';
      setFresh(
        await releaseApi.decideRelease(releaseKey, {
          decision,
          reason: why,
          shownHash: page.shownHash,
          ...(asked.length > 0 && words !== ''
            ? { comment: words, gates: asked.map((gate) => gate.id) }
            : {}),
        }),
      );
      setAsked([]);
    } catch (caught) {
      if (caught instanceof ReleaseApiError && caught.code === 'comment_needed' && caught.gates.length > 0) {
        setAsked(caught.gates);
      } else setError(explainRelease(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="release-decision">
      <h3>Decision to release</h3>
      {page.decisions.length === 0 && <p className="muted">Nobody has decided on this release yet.</p>}
      <ul aria-label="Decisions on this release">
        {page.decisions.map((one) => (
          <li key={`${one.at}-${one.email}`}>
            {one.decision === 'release' ? 'Release' : 'Do not release'}, by {one.by} on {one.at.slice(0, 10)}:{' '}
            {one.reason}
            {one.replaced
              ? ' (replaced by a later decision)'
              : one.current
                ? ''
                : ' (the release has changed since)'}
          </li>
        ))}
      </ul>
      {page.madeOnDeployment.length > 0 && (
        <>
          <h4>Made on the deployment</h4>
          <ul aria-label="Decisions made on the deployment">
            {page.madeOnDeployment.map((one) => (
              <li key={`${one.deployment}-${one.at}`}>
                {one.decision === 'release' ? 'Release' : 'Do not release'} {one.deployment}, by {one.by} on{' '}
                {one.at.slice(0, 10)}: {one.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {page.gateAnswers.length > 0 && (
        <>
          <h4>Gate comments, kept whole</h4>
          <ul aria-label="Gate comments on this release">
            {page.gateAnswers.map((one) => (
              <li key={`${one.at}-${one.email}`}>
                {one.by} on {one.at.slice(0, 10)}, for{' '}
                {one.act.kind === 'flag-step' ? `the step to ${one.act.rung}` : 'the decision'}: {one.comment}
              </li>
            ))}
          </ul>
        </>
      )}
      {page.flagRemoval && (
        <div className="release-flag-removal">
          <h4>Remove the release flag</h4>
          <p>
            Every slice of this release has a Learn decision. The release flag is removed by a task of its
            own, closed only after the review.
          </p>
          <pre>{page.flagRemoval.text}</pre>
          {page.flagRemoval.task ? (
            <p>Raised as {page.flagRemoval.task}.</p>
          ) : page.flagRemoval.canCreate ? (
            <button
              type="button"
              className="button"
              aria-disabled={busy}
              onClick={() => {
                setBusy(true);
                releaseApi
                  .raiseReleaseFlagRemoval(releaseKey)
                  .then(setFresh)
                  .catch((caught: unknown) => setError(explainRelease(caught)))
                  .finally(() => setBusy(false));
              }}
            >
              Raise the removal task
            </button>
          ) : (
            <p className="muted">{page.flagRemoval.whyNot}</p>
          )}
        </div>
      )}
      {page.notes.map((line) => (
        <p key={line} className="muted">
          {line}
        </p>
      ))}
      {page.canDecide ? (
        <div className="release-decide">
          <label htmlFor={`${id}-why`}>Why</label>
          <textarea id={`${id}-why`} ref={reason} rows={2} maxLength={1000} />
          {asked.length > 0 && (
            <fieldset className="notice notice-warning">
              <legend>Before you confirm</legend>
              <ul>
                {asked.map((gate) => (
                  <li key={gate.id}>{`${gate.name}: ${gate.reason}`}</li>
                ))}
              </ul>
              <p>This asks for a comment and never stops you.</p>
              <label htmlFor={`${id}-comment`}>Your comment</label>
              <input id={`${id}-comment`} ref={comment} type="text" maxLength={2000} />
            </fieldset>
          )}
          <button
            type="button"
            className="button"
            aria-disabled={busy}
            onClick={() => void decide('release')}
          >
            Decide to release
          </button>{' '}
          <button
            type="button"
            className="button"
            aria-disabled={busy}
            onClick={() => void decide('do-not-release')}
          >
            Decide not to release
          </button>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <p className="muted">{page.whyNot}</p>
      )}
    </div>
  );
}

function ReleaseFlag({ releaseKey }: { releaseKey: string }) {
  const load = useCallback(() => releaseApi.getReleaseFlag(releaseKey), [releaseKey]);
  const { state } = useLoad(load);
  const [fresh, setFresh] = useState<ReleaseFlagResponse | null>(null);
  if (state.status !== 'loaded') return null;
  const flag = fresh ?? state.data;
  const now = flag.steps.at(-1) ?? null;
  return (
    <div className="release-flag">
      <h3>Release flag</h3>
      <p>
        {now
          ? `The release flag is recorded as ${RUNG_WORDS[now.rung]} by ${now.by}.`
          : 'No step of the release flag is recorded, so where it stands is not known.'}{' '}
        {flag.out ? 'Customers can see this release.' : ''}
      </p>
      {flag.notes.map((line) => (
        <p key={line} className="muted">
          {line}
        </p>
      ))}
      {flag.recordable && <ReleaseFlagForm releaseKey={releaseKey} flag={flag} onDone={setFresh} />}
    </div>
  );
}

function Release({ release, withFlag }: { release: ReleaseRecordShown; withFlag: boolean }) {
  return (
    <article className="panel release-record">
      <h2>
        {release.url ? <a href={release.url}>{release.name}</a> : release.name}{' '}
        <span className="muted">{release.key}</span>
      </h2>
      <p className="muted">
        {release.owner ? `Owner: ${release.owner}. ` : 'No owner is set. '}
        {release.neededBy ? `Needed by ${roadmapDay(release.neededBy)}. ` : 'No needed-by date is set. '}
        {`${release.proved} of ${release.slices.length} slices proved.`}
      </p>
      {release.outcome !== '' && <p>{release.outcome}</p>}
      {release.forecast && (
        <p>
          {release.forecast.words}
          {release.forecast.against ? ` ${release.forecast.against.words}.` : ''}
          {release.forecast.question ? ` ${release.forecast.question}` : ''}
        </p>
      )}
      <ul aria-label={`Slices of ${release.name}`}>
        {release.slices.map((slice) => (
          <li key={slice.key}>
            <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>{' '}
            {slice.read
              ? `${slice.title}, ${slice.stage ? stageLabel(slice.stage).toLowerCase() : 'stage not known'}`
              : 'not among the slices read'}
          </li>
        ))}
      </ul>
      {withFlag && <ReleaseFlag releaseKey={release.key} />}
      {withFlag && <ReleaseDecision releaseKey={release.key} />}
    </article>
  );
}

const loadReleaseRecords = () => releaseApi.listReleaseRecords();

/** Releases as issues of their own: the business decision behind one flag, with the slices it holds. */
export function ReleaseRecordsPage() {
  const { key } = useParams();
  const modules = useModules();
  usePageTitle('Releases');
  const { state } = useLoad(loadReleaseRecords);
  return (
    <section className="page">
      <PageHeader title="Releases" />
      {modules !== null && modules.release !== true ? (
        <p className="muted">Proof and release are switched off for this deployment (modules.release).</p>
      ) : state.status === 'loading' ? (
        <Loading>Loading the releases</Loading>
      ) : state.status === 'failed' ? (
        <p className="field-error" role="alert">
          The releases could not be read.
        </p>
      ) : (
        <>
          {!state.data.typeSet && (
            <p className="notice">
              No issue type is set for a release (tracker.releases.issueType), so none is read.
            </p>
          )}
          {[...state.data.said, ...state.data.notes].map((line) => (
            <p key={line} className="notice">
              {line}
            </p>
          ))}
          {state.data.releases
            .filter((release) => key === undefined || release.key === key)
            .map((release) => (
              <Release key={release.key} release={release} withFlag={key !== undefined} />
            ))}
          {key === undefined && state.data.releases.length > 0 && (
            <p className="muted">Open a release to see and record its flag.</p>
          )}
        </>
      )}
    </section>
  );
}
