import {
  candidateSlicesPrompt,
  type FeatureSlicingResponse,
  FeatureSlicingResponseSchema,
  MAX_FUND_LINE,
  MAX_FUND_LINES,
  MAX_FUND_RANGE,
  MAX_OFFER_PASTE,
  MAX_ROUGH_COUNT,
  roughCountSaid,
  type SliceCandidatesResponse,
  SliceCandidatesResponseSchema,
  type SliceSummary,
  type Stage,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { type AddedSlice, AddSlice } from './AddSlice';
import { api } from './api';
import { CopyPrompt } from './CopyPrompt';
import { forgetAfterWrite } from './cache';
import { FeatureDecisionRecords } from './FeatureDecisionRecords';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { dayOf, explainRefusal, noteRequest, oneLine } from './note-api';
import { stageLabel } from './stage-label';
import { DataTable } from './ui/DataTable';
import { Panel } from './ui/Panel';

/*
 * A feature's page: its slices in the tracker's order, read-only, and the notes kept on the
 * feature's own ticket: a rough count of slices from a rough slicing, and how it was funded (a
 * range, with assumptions and stop conditions). Each note is written by a person; nothing here
 * moves or creates a ticket.
 */

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so nothing can be kept on the feature.',
  bad_request: 'That could not be kept as written: check the count, or the lines, and try again.',
  gather_not_configured:
    'No agent is configured, so nothing can be drafted here. Set "agent" in the config file.',
};
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map(oneLine)
    .filter((line) => line !== '');

function Lines({ lines, none, label }: { lines: string[]; none: string; label: string }) {
  if (lines.length === 0) return <p className="muted">{none}</p>;
  return (
    <ul className="spec-list" aria-label={label}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function RoughCount({
  data,
  path,
  onWritten,
}: {
  data: FeatureSlicingResponse;
  path: string;
  onWritten: (answer: FeatureSlicingResponse) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const kept = data.roughCount;
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const least = Number(low.trim());
    const most = high.trim() === '' ? least : Number(high.trim());
    if (!Number.isInteger(least) || !Number.isInteger(most) || least < 1 || most < least) {
      setFailure(
        `A rough count is a whole number of slices, or a range: at least 1, at most ${MAX_ROUGH_COUNT}.`,
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const answer = await noteRequest(`${path}/rough-count`, FeatureSlicingResponseSchema, {
        low: least,
        high: most,
      });
      forgetAfterWrite();
      onWritten(answer);
      setOpen(false);
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h2>Rough count of slices</h2>
      {kept ? (
        <>
          <p>{capital(roughCountSaid(kept))}, from a rough slicing.</p>
          <p className="muted">
            Written by {kept.by} on {dayOf(kept.at)}.
          </p>
          {kept.earlier.length > 0 && (
            <ul aria-label="Earlier rough counts" className="spec-list">
              {kept.earlier.map((one) => (
                <li key={one.at}>
                  {capital(roughCountSaid(one))}.{' '}
                  <span className="muted">
                    Written by {one.by} on {dayOf(one.at)}.
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="muted">Nobody has written a rough count of slices for this feature.</p>
      )}
      {data.canWrite && !open && (
        <p>
          <button type="button" className="button" onClick={() => setOpen(true)}>
            {kept ? 'Write another rough count' : 'Write a rough count'}
          </button>
        </p>
      )}
      {data.canWrite && open && (
        <form className="decision spec-form" onSubmit={send}>
          <p className="muted">
            From a rough slicing: about how many slices this feature is, as a number or a range. In your name,
            kept on the feature's ticket. The roadmap sizes the feature from it.
          </p>
          <div>
            <label htmlFor={`${id}-low`}>At least</label>
            <input
              id={`${id}-low`}
              type="text"
              inputMode="numeric"
              maxLength={3}
              value={low}
              onChange={(event) => setLow(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-high`}>At most</label>
            <input
              id={`${id}-high`}
              type="text"
              inputMode="numeric"
              maxLength={3}
              value={high}
              onChange={(event) => setHigh(event.target.value)}
            />
          </div>
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          <p>
            <button type="submit" className="button" aria-disabled={busy}>
              Keep this count
            </button>{' '}
            <button type="button" className="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </p>
        </form>
      )}
    </section>
  );
}

function Fund({
  data,
  path,
  onWritten,
}: {
  data: FeatureSlicingResponse;
  path: string;
  onWritten: (answer: FeatureSlicingResponse) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState('');
  const [assumptions, setAssumptions] = useState('');
  const [stops, setStops] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const kept = data.fund;
  const begin = () => {
    setRange(kept?.range ?? '');
    setAssumptions((kept?.assumptions ?? []).join('\n'));
    setStops((kept?.stopConditions ?? []).join('\n'));
    setFailure(null);
    setOpen(true);
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (oneLine(range) === '') {
      setFailure('Say the funded range first, in words: "8 to 14 weeks of one team".');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const answer = await noteRequest(`${path}/fund`, FeatureSlicingResponseSchema, {
        range: oneLine(range),
        assumptions: linesOf(assumptions),
        stopConditions: linesOf(stops),
      });
      forgetAfterWrite();
      onWritten(answer);
      setOpen(false);
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h2>How it was funded</h2>
      {kept ? (
        <>
          <p>Funded as a range: {/[.!?]$/.test(kept.range) ? kept.range : `${kept.range}.`}</p>
          <h3>Assumptions</h3>
          <Lines lines={kept.assumptions} none="No assumptions were written down." label="Assumptions" />
          <h3>Stop conditions</h3>
          <Lines
            lines={kept.stopConditions}
            none="No stop conditions were written down."
            label="Stop conditions"
          />
          <p>Read these again at each Learn checkpoint.</p>
          <p className="muted">
            Written by {kept.by} on {dayOf(kept.at)}.
          </p>
          {kept.earlier.length > 0 && (
            <ul aria-label="Earlier fund notes" className="spec-list">
              {kept.earlier.map((one) => (
                <li key={one.at}>
                  {one.range}{' '}
                  <span className="muted">
                    Written by {one.by} on {dayOf(one.at)}.
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="muted">Nobody has written how this feature was funded.</p>
      )}
      {data.canWrite && !open && (
        <p>
          <button type="button" className="button" onClick={begin}>
            {kept ? 'Write it again' : 'Write how it was funded'}
          </button>
        </p>
      )}
      {data.canWrite && open && (
        <form className="decision spec-form" onSubmit={send}>
          <p className="muted">
            A feature is funded as a range, with what it assumes and when to stop. In your name, kept on the
            feature's ticket; the versions before it stay beside it.
          </p>
          <div>
            <label htmlFor={`${id}-range`}>The funded range, in words</label>
            <input
              id={`${id}-range`}
              type="text"
              maxLength={MAX_FUND_RANGE}
              value={range}
              onChange={(event) => setRange(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-assumptions`}>Assumptions, one a line</label>
            <textarea
              id={`${id}-assumptions`}
              rows={3}
              maxLength={MAX_FUND_LINES * (MAX_FUND_LINE + 1)}
              value={assumptions}
              onChange={(event) => setAssumptions(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-stops`}>Stop conditions, one a line</label>
            <textarea
              id={`${id}-stops`}
              rows={3}
              maxLength={MAX_FUND_LINES * (MAX_FUND_LINE + 1)}
              value={stops}
              onChange={(event) => setStops(event.target.value)}
            />
          </div>
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          <p>
            <button type="submit" className="button" aria-disabled={busy}>
              Keep this
            </button>{' '}
            <button type="button" className="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </p>
        </form>
      )}
    </section>
  );
}

/** Candidate slices, drafted by a model when a person asks: text to copy, and nothing is created. */
function Candidates({ path, given }: { path: string; given: number }) {
  const id = useId();
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [answer, setAnswer] = useState<SliceCandidatesResponse | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const ask = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      setAnswer(
        await noteRequest(
          `${path}/slice-candidates`,
          SliceCandidatesResponseSchema,
          description.trim() === '' ? {} : { description },
        ),
      );
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (one: SliceCandidatesResponse['candidates'][number]) => {
    const text = [one.title, one.outcome, ...(one.why ? [one.why] : [])].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(one.id);
    } catch {
      setCopied(null);
      setFailure('That could not be copied here: select the words and copy them.');
    }
  };
  return (
    <section>
      <h2>Candidate slices</h2>
      <p className="muted">
        Ask the agent to suggest slices this feature does not have yet. It is given this feature's title, the
        titles and intents of its {given} {given === 1 ? 'slice' : 'slices'}, and what you paste below.
      </p>
      <div className="spec-form">
        <label htmlFor={`${id}-about`}>What is known about the feature, pasted (optional)</label>
        <textarea
          id={`${id}-about`}
          rows={3}
          maxLength={MAX_OFFER_PASTE}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={ask}>
          Suggest candidate slices
        </button>
        {busy && (
          <span className="muted" role="status">
            {' '}
            Asking the agent
          </span>
        )}
      </p>
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      {answer && (
        <>
          <p className="muted">
            Drafted by {answer.draftedBy} from this feature’s title, its {answer.given.slices}{' '}
            {answer.given.slices === 1 ? 'slice' : 'slices'} and what you pasted. Rangefinder creates nothing:
            copy a candidate into the tracker if you want it.
          </p>
          {answer.notices.map((notice) => (
            <p key={notice} className="notice">
              {notice}
            </p>
          ))}
          {answer.candidates.length === 0 ? (
            <p>The agent suggested no slice that the feature does not already have.</p>
          ) : (
            <ul className="spec-list" aria-label="Candidate slices">
              {answer.candidates.map((one) => (
                <li key={one.id}>
                  {/* A model's words: text, and nothing else. */}
                  <strong>{one.title}</strong>
                  <br />
                  <span>{one.outcome}</span>
                  {one.why && (
                    <>
                      <br />
                      <span className="muted">{one.why}</span>
                    </>
                  )}{' '}
                  <button
                    type="button"
                    className="button"
                    aria-label={`Copy: ${one.title}`}
                    onClick={() => copy(one)}
                  >
                    Copy
                  </button>
                  {copied === one.id && (
                    <span className="muted" role="status">
                      {' '}
                      Copied
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

type ListedSlice = FeatureSlicingResponse['slices'][number];

/**
 * What the list of slices says of each slice of this feature, by key: its outcome and Owning team.
 * Read beside the feature's own list, which is whole; a slice this list lacks says "Not known".
 */
function useSliceDetails(featureKey: string, again: number) {
  const load = useCallback(() => {
    void again;
    return api.listSlices('?team=*');
  }, [again]);
  const { state } = useLoad(load);
  const last = useRef<Map<string, SliceSummary> | null>(null);
  if (state.status === 'loaded') {
    last.current = new Map(
      state.data.slices.filter((slice) => slice.featureKey === featureKey).map((slice) => [slice.key, slice]),
    );
  }
  return { details: last.current, failed: state.status === 'failed' };
}

function FeatureSlices({
  data,
  added,
  details,
  failed,
}: {
  data: FeatureSlicingResponse;
  added: AddedSlice[];
  details: Map<string, SliceSummary> | null;
  failed: boolean;
}) {
  const listed = new Set(data.slices.map((slice) => slice.key));
  const rows: Array<ListedSlice & { newOutcome?: string }> = [
    ...data.slices,
    // Made a moment ago and not yet in the tracker's search: shown from what was sent.
    ...added
      .filter((one) => !listed.has(one.key))
      .map((one) => ({
        key: one.key,
        title: one.title,
        stage: '',
        ranked: true,
        newOutcome: one.outcome,
      })),
  ];
  const unknown = <span className="muted">Not known</span>;
  return (
    <div className="feature-slices">
      {rows.length > 0 && (
        <p className="muted">
          In the tracker's order. To change the order or a slice's stage, use the boards or the tracker.
        </p>
      )}
      {failed && (
        <p className="muted">
          The outcomes and owning teams could not be read just now; the slices are all here.
        </p>
      )}
      <DataTable
        caption="Slices of this feature"
        empty="This feature has no slices yet."
        rows={rows}
        rowKey={(slice) => slice.key}
        columns={[
          {
            key: 'key',
            header: 'Slice',
            render: (slice) => <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>,
          },
          {
            key: 'name',
            header: 'Name',
            render: (slice) => (
              <>
                {slice.title}
                {slice.kind && <> {workKindSaid(slice)}</>}
              </>
            ),
          },
          {
            key: 'outcome',
            header: 'Outcome',
            render: (slice) => {
              if (slice.newOutcome !== undefined) return slice.newOutcome;
              const found = details?.get(slice.key);
              if (!found) return unknown;
              return found.intent.trim() === '' ? <span className="muted">Not written</span> : found.intent;
            },
          },
          {
            key: 'stage',
            header: 'Stage',
            render: (slice) =>
              slice.stage === '' ? (
                <span className="muted">Not read yet</span>
              ) : (
                <>
                  <span className="pill">{stageLabel(slice.stage as Stage)}</span>
                  {!slice.ranked && <span className="muted"> No place in the order</span>}
                </>
              ),
          },
          {
            key: 'team',
            header: 'Owning team',
            render: (slice) => {
              if (slice.newOutcome !== undefined) return unknown;
              const found = details?.get(slice.key);
              if (!found) return unknown;
              return found.owningTeam ?? <strong>No owning team</strong>;
            },
          },
        ]}
      />
    </div>
  );
}

export function FeaturePage() {
  const { key = '' } = useParams();
  const path = `/api/features/${encodeURIComponent(key)}`;
  const load = useCallback(() => noteRequest(`${path}/slicing`, FeatureSlicingResponseSchema), [path]);
  const { state, retry } = useLoad(load);
  const [written, setWritten] = useState<FeatureSlicingResponse | null>(null);
  // Another feature: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the feature
  useEffect(() => setWritten(null), [path]);
  const [added, setAdded] = useState<AddedSlice[]>([]);
  const [again, setAgain] = useState(0);
  const details = useSliceDetails(key, again);
  // Another feature: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the feature
  useEffect(() => setAdded([]), [path]);
  const specifyOn = useModules()?.specify === true;
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  usePageTitle(data ? `${data.feature.title} (${data.feature.key})` : 'Feature');

  // A slice was made: show it now, then read the feature and the list of slices again.
  const onAdded = (slice: AddedSlice) => {
    setAdded((list) => [...list, slice]);
    setAgain((n) => n + 1);
    noteRequest(`${path}/slicing`, FeatureSlicingResponseSchema).then(setWritten, () => {});
  };

  if (data === null) {
    return state.status === 'failed' ? (
      <LoadError error={state.error} onRetry={retry} />
    ) : (
      <Loading>Reading the feature</Loading>
    );
  }
  return (
    <section>
      <p className="back">
        <Link to="/upstream">Upstream board</Link>
      </p>
      <h1>
        {data.feature.title} <span className="heading-key">{data.feature.key}</span>
      </h1>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {!data.canWrite && <p className="muted">{SAID.writes_off}</p>}
      <Panel title="Slices">
        <FeatureSlices data={data} added={added} details={details.details} failed={details.failed} />
        {data.slicesNotShown > 0 && (
          <p className="muted">
            {data.slicesNotShown} more {data.slicesNotShown === 1 ? 'slice' : 'slices'} of this feature{' '}
            {data.slicesNotShown === 1 ? 'is' : 'are'} not listed.
          </p>
        )}
        <AddSlice featureKey={data.feature.key} onAdded={onAdded} />
      </Panel>
      <RoughCount data={data} path={path} onWritten={setWritten} />
      <Fund data={data} path={path} onWritten={setWritten} />
      {/* Shape is part of Specify: with it off nothing is asked for and nothing is shown. */}
      {specifyOn && <FeatureDecisionRecords featureKey={data.feature.key} />}
      {/* For a slicing session: a prompt for the person's own agent, to copy. No model is called by it. */}
      {specifyOn && (
        <CopyPrompt
          what="drafting candidate slices"
          text={candidateSlicesPrompt({
            feature: data.feature.title,
            slices: data.slices.filter((slice) => !slice.kind).map((slice) => slice.title),
          })}
        />
      )}
      {specifyOn && <Candidates path={path} given={data.slices.filter((slice) => !slice.kind).length} />}
    </section>
  );
}
