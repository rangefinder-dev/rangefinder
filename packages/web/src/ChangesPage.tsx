import {
  CHANGE_KIND_WORDS,
  CHANGE_WINDOWS,
  type ChangeLine,
  type ChangesResponse,
  type ChangeWindow,
  changesMarkdown,
} from '@rangefinder-dev/core/model';
import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { useCacheStatus } from './cache';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

const WINDOW_LABELS: Record<ChangeWindow, string> = { '24h': '24 hours', '3d': '3 days', '7d': '7 days' };
const when = (line: ChangeLine): string =>
  line.dayOnly ? (line.day ?? line.at.slice(0, 10)) : `${line.at.slice(0, 10)} ${line.at.slice(11, 16)} UTC`;

/** Where a line leads: source control and the tracker open in a new tab; a page of Rangefinder's own is a link within it. */
function Out({ line }: { line: ChangeLine }) {
  if (line.url === null) return null;
  if (line.url.startsWith('/')) {
    return (
      <Link to={line.url}>{line.url.startsWith('/releases/') ? 'Open the release' : 'Open the slice'}</Link>
    );
  }
  if (!line.url.startsWith('https://')) return null;
  return (
    <a href={line.url} target="_blank" rel="noreferrer noopener">
      Open the pull request<span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

function Listed({ changes }: { changes: ChangesResponse }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(changesMarkdown(changes));
      setSaid('Copied.');
    } catch {
      setSaid('It could not be copied: select the text on the page and copy it by hand.');
    }
  };
  const at = changes.oldestReadingAt;
  return (
    <>
      <Panel>
        <p className="muted">
          Oldest reading: {at.slice(0, 10)} {at.slice(11, 16)} UTC.{' '}
          {changes.historyHeldMinutes === null
            ? 'Every kind is read each time this page asks.'
            : `Moves to Released come from the tracker's history of status changes, which is held for up to ${changes.historyHeldMinutes} minute${changes.historyHeldMinutes === 1 ? '' : 's'}, so a move may be that much behind. Merges, releases and flag steps are read each time this page asks.`}{' '}
          Refresh reads all of it again, at most once a minute.
        </p>
        {changes.notes.length > 0 && (
          <ul aria-label="About this reading" className="muted">
            {changes.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        {changes.lines.length === 0 ? (
          <p>Nothing was found in this window.</p>
        ) : (
          <ul aria-label="Changes, newest first" className="spec-list">
            {changes.lines.map((line) => (
              <li key={`${line.at}:${line.kind}:${line.what}:${line.about ?? ''}`}>
                <span className="key">{when(line)}</span> <strong>{CHANGE_KIND_WORDS[line.kind]}.</strong>{' '}
                {line.what}
                {line.about !== null && <>. {line.about}</>}. <Out line={line} />
              </li>
            ))}
          </ul>
        )}
        {changes.notShown > 0 && (
          <p>
            {changes.notShown} older change{changes.notShown === 1 ? ' is' : 's are'} not shown.
          </p>
        )}
      </Panel>
      <Panel title="What this page cannot see">
        <ul aria-label="What this page cannot see">
          {changes.cannotSee.map((one) => (
            <li key={one}>{one}</li>
          ))}
        </ul>
      </Panel>
      <p className="controls">
        <button type="button" className="button" onClick={() => void copy()}>
          Copy as Markdown
        </button>{' '}
        <span role="status">{said}</span>
      </p>
    </>
  );
}

function Changes() {
  const { query } = useTeam();
  const [window, setWindow] = useState<ChangeWindow>('24h');
  // After Refresh the server is asked to read afresh too: it holds its history for some minutes.
  const { refreshes } = useCacheStatus();
  // Only the reading a Refresh causes: choosing another window afterwards asks in the usual way.
  const seen = useRef(refreshes);
  const load = useCallback(() => {
    const fresh = refreshes !== seen.current;
    seen.current = refreshes;
    return api.getChanges(window, query, fresh);
  }, [window, query, refreshes]);
  const { state, retry } = useLoad(load);
  return (
    <section className="page">
      <PageHeader title="What changed recently" />
      <p className="muted">
        When something goes wrong, the first question. Merges to the main line, releases, recorded flag steps
        and moves to Released, read from the tracker and source control. It lists changes, never people.
      </p>
      <fieldset className="proof-choice">
        <legend>How far back</legend>
        {CHANGE_WINDOWS.map((one) => (
          <label key={one}>
            <input
              type="radio"
              name="window"
              value={one}
              checked={window === one}
              onChange={() => setWindow(one)}
            />{' '}
            {WINDOW_LABELS[one]}
          </label>
        ))}
      </fieldset>
      {state.status === 'loading' && <Loading>Reading what changed</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Listed changes={state.data} />}
    </section>
  );
}

/** "What changed recently": the Operate module's first page. */
export function ChangesPage() {
  usePageTitle('What changed');
  const modules = useModules();
  if (modules === null) return null;
  if (modules.operate !== true) {
    return (
      <section className="page">
        <PageHeader title="What changed recently" />
        <p className="muted">Operate is switched off for this deployment (modules.operate).</p>
      </section>
    );
  }
  return <Changes />;
}
