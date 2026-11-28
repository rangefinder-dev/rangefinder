import {
  decisionRecordPrompt,
  type FeatureShapeResponse,
  FeatureShapeResponseSchema,
  isLinkUrl,
  MAX_DECISION_LINE,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { CopyPrompt } from './CopyPrompt';
import { forgetAfterWrite } from './cache';
import { LoadError, Loading, useLoad } from './load';
import { explainRefusal, noteRequest, oneLine } from './note-api';

/*
 * The decision records of a feature, on the feature's page: newest first by the day decided,
 * each with its decision in one line. The links are the feature's shape; the day and the line
 * are kept in a note of their own kind beside it. A link is shown and never read: Rangefinder
 * has no page for a decision record and no editor of one.
 */

type Shown = NonNullable<FeatureShapeResponse['decisionRecords']>[number];

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so nothing can be recorded.',
  bad_request: 'That could not be kept as written: a day as 2026-11-20, and one line of words.',
};

function nameOf(record: Shown): string {
  if (record.label !== null) return record.label;
  try {
    return new URL(record.url).host;
  } catch {
    return 'a link';
  }
}

function Record({
  record,
  path,
  canWrite,
  onWritten,
}: {
  record: Shown;
  path: string;
  canWrite: boolean;
  onWritten: (next: FeatureShapeResponse) => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decidedOn, setDecidedOn] = useState(record.decidedOn ?? '');
  const [decision, setDecision] = useState(record.decision ?? '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const line = oneLine(decision);
    try {
      const next = await noteRequest(path, FeatureShapeResponseSchema, {
        type: 'describe-decision-record',
        url: record.url,
        ...(decidedOn !== '' ? { decidedOn } : {}),
        ...(line !== '' ? { decision: line } : {}),
      });
      forgetAfterWrite();
      onWritten(next);
    } catch (failed) {
      setError(explainRefusal(failed, SAID));
    } finally {
      setBusy(false);
    }
  };
  const name = nameOf(record);
  return (
    <li>
      {isLinkUrl(record.url) ? (
        <a href={record.url} target="_blank" rel="noreferrer noopener">
          {name}
          <span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      ) : (
        name
      )}{' '}
      {record.decidedOn === null && record.decision === null ? (
        <span className="muted">No day and no decision are recorded for this record.</span>
      ) : (
        <span>
          {record.decidedOn !== null ? `Decided ${record.decidedOn}.` : 'No day recorded.'}
          {record.decision !== null && ` ${record.decision}`}
        </span>
      )}
      {canWrite && (
        <form onSubmit={(event) => void submit(event)} className="inline-form">
          <label htmlFor={`${id}-day`}>Day decided</label>{' '}
          <input
            id={`${id}-day`}
            type="text"
            inputMode="numeric"
            placeholder="2026-11-20"
            maxLength={10}
            value={decidedOn}
            onChange={(event) => setDecidedOn(event.target.value)}
          />{' '}
          <label htmlFor={`${id}-line`}>The decision, in one line</label>{' '}
          <input
            id={`${id}-line`}
            type="text"
            maxLength={MAX_DECISION_LINE}
            value={decision}
            onChange={(event) => setDecision(event.target.value)}
          />{' '}
          <button type="submit" className="button" disabled={busy}>
            Record
          </button>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </li>
  );
}

export function FeatureDecisionRecords({ featureKey }: { featureKey: string }) {
  const path = `/api/features/${encodeURIComponent(featureKey)}/shape`;
  const load = useCallback(() => noteRequest(path, FeatureShapeResponseSchema), [path]);
  const { state, retry } = useLoad(load);
  const [written, setWritten] = useState<FeatureShapeResponse | null>(null);
  // Another feature: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the feature
  useEffect(() => setWritten(null), [path]);
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  const records = data?.decisionRecords ?? [];
  return (
    <section>
      <h2>Decision records</h2>
      {data === null &&
        (state.status === 'failed' ? (
          <LoadError error={state.error} onRetry={retry} />
        ) : (
          <Loading>Reading the decision records</Loading>
        ))}
      {data?.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {data !== null && (
        <CopyPrompt
          what="a decision record draft"
          text={decisionRecordPrompt({ feature: data.feature.title })}
        />
      )}
      {data !== null &&
        (records.length === 0 ? (
          <p className="muted">
            No decision record is linked on this feature. One is linked from the Shape section of any of its
            slices.
          </p>
        ) : (
          <>
            <p className="muted">
              A decision record is dated and then left alone. Rangefinder keeps the link, the day and one
              line; the record itself is wherever the link points, and the link is never read.
            </p>
            <ul aria-label="Decision records, newest first" className="spec-list">
              {records.map((record) => (
                <Record
                  key={`${record.url} ${record.decidedOn ?? ''} ${record.decision ?? ''}`}
                  record={record}
                  path={path}
                  canWrite={data.canWrite}
                  onWritten={setWritten}
                />
              ))}
            </ul>
          </>
        ))}
    </section>
  );
}
