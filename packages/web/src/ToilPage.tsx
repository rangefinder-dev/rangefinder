import { type ToilPage as ToilPageData, ToilPageSchema } from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { utcTime } from './BoardTopRow';
import { forgetAfterWrite, remembered } from './cache';
import { LinkedText } from './LinkedText';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { dayOf, explainRefusal, noteRequest } from './note-api';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/**
 * The toil list: work done by hand again and again, and how often each has happened lately. The
 * counts are of what people recorded with "Happened again". No person is on this page: who
 * recorded an occurrence is kept in the note on the toil item's ticket.
 */

type Item = ToilPageData['items'][number];

const counted = (one: { count: number; atLeast: boolean }): string =>
  `${one.atLeast ? 'at least ' : ''}${one.count}`;

function how(item: Item): string {
  if (item.unreadable) {
    return 'its note of occurrences cannot be read, so how often it happened is not known.';
  }
  if (item.last90.count === 0 && !item.last90.atLeast) {
    return 'not recorded as having happened in the last 90 days.';
  }
  const times = item.last30.count === 1 && !item.last30.atLeast ? 'time' : 'times';
  return `${counted(item.last30)} ${times} in the last 30 days, ${counted(item.last90)} in the last 90.${
    item.lastAt === null ? '' : ` Last happened ${dayOf(item.lastAt)}.`
  }`;
}

function Again({ item, query, onDone }: { item: Item; query: string; onDone: (page: ToilPageData) => void }) {
  const noteId = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefused(null);
    noteRequest(
      `/api/toil/${encodeURIComponent(item.key)}/occurrences${query}`,
      ToilPageSchema,
      note.trim() === '' ? {} : { note },
    ).then(
      (page) => {
        forgetAfterWrite();
        setNote('');
        setBusy(false);
        onDone(page);
      },
      (error: unknown) => {
        setBusy(false);
        setRefused(
          explainRefusal(error, {
            writes_off: 'Writing to the tracker is not switched on here, so nothing was recorded.',
            toil_item_not_found: 'This toil item is no longer there, so nothing was recorded.',
          }),
        );
      },
    );
  };
  return (
    <form onSubmit={submit} className="controls toil-again">
      <label htmlFor={noteId}>What happened to {item.key} (optional)</label>{' '}
      <input
        id={noteId}
        type="text"
        value={note}
        maxLength={200}
        onChange={(event) => setNote(event.target.value)}
      />{' '}
      <button type="submit" className="button" disabled={busy}>
        {item.key} happened again
      </button>
      {refused !== null && (
        <span role="alert" className="notice notice-warning">
          {' '}
          {refused}
        </span>
      )}
    </form>
  );
}

function Team({
  name,
  items,
  canRecord,
  query,
  onDone,
}: {
  name: string;
  items: Item[];
  canRecord: boolean;
  query: string;
  onDone: (page: ToilPageData) => void;
}) {
  return (
    <Panel title={name}>
      <ul className="plain-list">
        {items.map((item) => (
          <li key={item.key}>
            <strong>{item.key}</strong> <LinkedText text={item.title} />: {how(item)}
            {item.url !== null && (
              <>
                {' '}
                <TrackerLink url={item.url} name={`Open ${item.key}`}>
                  (ticket)
                </TrackerLink>
              </>
            )}
            {canRecord && !item.unreadable && <Again item={item} query={query} onDone={onDone} />}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Create({ create }: { create: ToilPageData['create'] }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(create.text);
      setSaid('Copied.');
    } catch {
      setSaid('It could not be copied: select the text on the page and copy it by hand.');
    }
  };
  return (
    <Panel title="A new toil item">
      <p>{create.how}</p>
      <pre>{create.text}</pre>
      <p>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy the text for a new toil item
        </button>{' '}
        <span role="status">{said}</span>
      </p>
    </Panel>
  );
}

function View({
  page,
  query,
  onDone,
}: {
  page: ToilPageData;
  query: string;
  onDone: (page: ToilPageData) => void;
}) {
  // By team, in the order the items came in (the most often lately first), a team's first item deciding its place.
  const teams: Array<{ name: string; items: Item[] }> = [];
  for (const item of page.items) {
    const name = item.team ?? 'No team';
    const held = teams.find((one) => one.name === name);
    if (held) held.items.push(item);
    else teams.push({ name, items: [item] });
  }
  return (
    <>
      <p className="muted">
        How often each toil item was recorded as having happened again in the last {page.windows[0]} and the
        last {page.windows[1]} days, up to {utcTime(page.asOf)}, when this was read.
      </p>
      {page.notes.map((note) => (
        <p key={note} className="board-note">
          {note}
        </p>
      ))}
      {page.items.length === 0 && <p>No open toil item is recognised here.</p>}
      {teams.map((team) => (
        <Team
          key={team.name}
          name={team.name}
          items={team.items}
          canRecord={page.canRecord}
          query={query}
          onDone={onDone}
        />
      ))}
      <Create create={page.create} />
      <p className="muted">
        An occurrence is counted by when it was recorded. Who recorded it is kept in the note on the ticket
        and is not shown here.
      </p>
    </>
  );
}

export function ToilPage() {
  usePageTitle('Toil');
  const { query } = useTeam();
  const path = `/api/toil${query}`;
  const load = useCallback(() => remembered(path, () => noteRequest(path, ToilPageSchema)), [path]);
  const { state, retry } = useLoad(load);
  // What a write answered with is what the tracker now holds: shown in place of what was loaded.
  const [written, setWritten] = useState<ToilPageData | null>(null);
  useEffect(() => {
    void path;
    setWritten(null);
  }, [path]);
  return (
    <section className="page">
      <PageHeader title="Toil" />
      <p className="muted">
        Work done by hand, again and again. Each time it happens again, say so here: the list then shows what
        is worth removing first.
      </p>
      {state.status === 'loading' && <Loading>Loading the toil list</Loading>}
      {state.status === 'failed' &&
        (state.error.status === 404 ? (
          <p>Toil items are not recognised here: tracker.toil is not set in the config file.</p>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {state.status === 'loaded' && <View page={written ?? state.data} query={query} onDone={setWritten} />}
    </section>
  );
}
