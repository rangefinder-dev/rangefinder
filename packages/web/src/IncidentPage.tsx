import {
  type IncidentPage as IncidentPageData,
  IncidentPageSchema,
  LEFT_BEHIND_KINDS,
  type LeftBehindKind,
  leftBehindSaid,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { useParams } from 'react-router';
import { utcTime } from './BoardTopRow';
import { forgetAfterWrite, remembered } from './cache';
import { FirstDiagnosis } from './FirstDiagnosis';
import { IncidentMove } from './IncidentMove';
import { LinkedText } from './LinkedText';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { dayOf, explainRefusal, noteRequest } from './note-api';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * One production incident: what the tracker says of it, and what it left behind. Read-only apart
 * from that note: an incident is not a slice, and has no specification, plan or proof.
 */

const pathOf = (key: string): string => `/api/incidents/${encodeURIComponent(key)}`;

/** What the value of each kind is asked for as. */
const VALUE_LABEL: Record<LeftBehindKind, string> = {
  test: 'Link to the test (https)',
  alert: 'Name of the alert',
  instruction: 'Link to the changed instruction (https)',
  toil: 'Key of the toil item',
  slice: 'Key of the slice',
  nothing: 'Nothing, because',
};
const KIND_OPTION: Record<LeftBehindKind, string> = {
  test: 'A test',
  alert: 'An alert',
  instruction: 'A changed instruction',
  toil: 'A toil item',
  slice: 'A slice',
  nothing: 'Nothing, because ...',
};

function Record({ incidentKey, onDone }: { incidentKey: string; onDone: (page: IncidentPageData) => void }) {
  const kindId = useId();
  const valueId = useId();
  const [kind, setKind] = useState<LeftBehindKind>('test');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefused(null);
    noteRequest(`${pathOf(incidentKey)}/left-behind`, IncidentPageSchema, { kind, value }).then(
      (page) => {
        forgetAfterWrite();
        setValue('');
        setBusy(false);
        onDone(page);
      },
      (error: unknown) => {
        setBusy(false);
        setRefused(
          explainRefusal(error, {
            writes_off: 'Writing to the tracker is not switched on here, so nothing was recorded.',
            incident_not_found: 'This incident is no longer there, so nothing was recorded.',
          }),
        );
      },
    );
  };
  return (
    <form onSubmit={submit} className="stack">
      <p>
        <label htmlFor={kindId}>What kind of thing</label>{' '}
        <select id={kindId} value={kind} onChange={(event) => setKind(event.target.value as LeftBehindKind)}>
          {LEFT_BEHIND_KINDS.map((one) => (
            <option key={one} value={one}>
              {KIND_OPTION[one]}
            </option>
          ))}
        </select>
      </p>
      <p>
        <label htmlFor={valueId}>{VALUE_LABEL[kind]}</label>{' '}
        <input
          id={valueId}
          type="text"
          value={value}
          maxLength={2000}
          onChange={(event) => setValue(event.target.value)}
        />
      </p>
      <p>
        <button type="submit" className="button" disabled={busy}>
          Record
        </button>{' '}
        <span className="muted">
          It is added to a note on the incident{'’'}s ticket, under your name. Nothing recorded is ever
          changed or removed from here.
        </span>
      </p>
      {refused !== null && (
        <p role="alert" className="notice notice-warning">
          {refused}
        </p>
      )}
    </form>
  );
}

function View({
  page,
  onDone,
  onMoved,
}: {
  page: IncidentPageData;
  onDone: (page: IncidentPageData) => void;
  onMoved: (said: string) => void;
}) {
  const { incident, leftBehind } = page;
  usePageTitle(`${incident.key} ${incident.title}`);
  return (
    <>
      <PageHeader title={`${incident.key} ${incident.title}`} />
      <p>
        A production incident. {incident.open ? 'Open' : 'Closed'}.
        {incident.stage !== null && ` Stage: ${stageLabel(incident.stage)}.`}
      </p>
      <p>
        {incident.openedAt === null
          ? 'When it was opened is not known.'
          : `Opened ${utcTime(incident.openedAt)}.`}
        {incident.closedAt !== null && ` Closed ${utcTime(incident.closedAt)}.`}
        {!incident.open && incident.closedAt === null && ' When it closed is not known.'}
      </p>
      {incident.url !== null && (
        <p>
          <TrackerLink url={incident.url} name={`Open ${incident.key}`}>
            Open {incident.key} in the tracker
          </TrackerLink>
        </p>
      )}
      <IncidentMove incidentKey={incident.key} stage={incident.stage} onMoved={onMoved} />
      {page.notes.map((note) => (
        <p key={note} className="board-note">
          {note}
        </p>
      ))}
      <Panel title="What it left behind">
        <p className="muted">
          A test, an alert, a changed instruction, a toil item or a slice: something that makes it less
          likely, or quicker to see, next time. Or nothing, with the reason.
        </p>
        {leftBehind.state === 'none' && <p>Nothing is recorded yet.</p>}
        {leftBehind.entries.length > 0 && (
          <ul className="plain-list">
            {leftBehind.entries.map((entry) => (
              <li key={`${entry.kind} ${entry.value}`}>
                {leftBehindSaid(entry.kind)}: <LinkedText text={entry.value} /> (recorded by {entry.by} on{' '}
                {dayOf(entry.at)})
              </li>
            ))}
          </ul>
        )}
        {page.canRecord && leftBehind.state !== 'unreadable' && (
          <Record incidentKey={incident.key} onDone={onDone} />
        )}
      </Panel>
      <FirstDiagnosis incident={incident.key} />
      <p className="muted">Read {utcTime(page.asOf)}.</p>
    </>
  );
}

export function IncidentPage() {
  const { key = '' } = useParams();
  const load = useCallback(
    () => remembered(pathOf(key), () => noteRequest(pathOf(key), IncidentPageSchema)),
    [key],
  );
  const { state, retry } = useLoad(load);
  // What a write answered with is what the ticket now holds: shown in place of what was loaded.
  const [written, setWritten] = useState<IncidentPageData | null>(null);
  // What a move said of itself: kept while the page is read again.
  const [moved, setMoved] = useState<string | null>(null);
  useEffect(() => {
    void key;
    setWritten(null);
    setMoved(null);
  }, [key]);
  return (
    <section className="page">
      {state.status === 'loading' && <Loading>Loading the incident</Loading>}
      {state.status === 'failed' &&
        (state.error.status === 404 ? (
          <>
            <PageHeader title="No such incident" />
            <p>
              {key} is not an incident that Rangefinder recognises here. Incidents are recognised by
              tracker.incidents in the config file.
            </p>
          </>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {state.status === 'loaded' && (
        <View
          page={written ?? state.data}
          onDone={setWritten}
          onMoved={(said) => {
            // What the tracker now holds is read again: the stage is never shown as moved until it says so.
            setWritten(null);
            setMoved(said);
            retry();
          }}
        />
      )}
      {moved !== null && (
        <p role="status" className="muted">
          {moved}
        </p>
      )}
    </section>
  );
}
