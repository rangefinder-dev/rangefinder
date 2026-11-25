import type { ReleaseVersion } from '@rangefinder-dev/core/model';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';
import { Link } from 'react-router';
import { useLoad } from './load';
import { useModules } from './modules';
import { type ReleaseMarks, releaseApi } from './release-api';
import { DarkMark } from './SliceProof';
import './release-proof.css';

/**
 * What the release module adds to the Release board: the dark marker on its cards, the releases
 * to open, and where a slice's status and flag disagree. With the module off none of it is there
 * and nothing is asked for. It loads apart from the board, and a failure costs only itself.
 */
interface Marks {
  dark: ReadonlySet<string>;
  mismatches: ReleaseMarks['mismatches'];
  notes: string[];
  failed: boolean;
}
const NONE: Marks = { dark: new Set(), mismatches: [], notes: [], failed: false };
const MarksContext = createContext<Marks | null>(null);

function Loaded({ teamQuery, children }: { teamQuery: string; children: ReactNode }) {
  const load = useCallback(() => releaseApi.getMarks(teamQuery), [teamQuery]);
  const { state } = useLoad(load);
  const marks = useMemo<Marks>(() => {
    if (state.status === 'failed') return { ...NONE, failed: true };
    if (state.status !== 'loaded') return NONE;
    return {
      dark: new Set(state.data.dark),
      mismatches: state.data.mismatches,
      notes: state.data.notes,
      failed: false,
    };
  }, [state]);
  return <MarksContext.Provider value={marks}>{children}</MarksContext.Provider>;
}

export function ReleaseMarksProvider({ teamQuery, children }: { teamQuery: string; children: ReactNode }) {
  const on = useModules()?.release === true;
  return on ? <Loaded teamQuery={teamQuery}>{children}</Loaded> : children;
}

/** The dark marker, on a ticket that carries the label. Nothing otherwise. */
export function DarkOn({ ticket }: { ticket: string }) {
  const marks = useContext(MarksContext);
  return marks?.dark.has(ticket) ? <DarkMark /> : null;
}

const when = (version: ReleaseVersion): string =>
  version.releaseDate === null
    ? ''
    : version.released
      ? `released ${version.releaseDate}`
      : `for ${version.releaseDate}`;

/** The releases to choose between, as links: the unreleased first, then those released lately. */
export function ReleaseList({ versions }: { versions: readonly ReleaseVersion[] }) {
  return (
    <ul className="release-picker" aria-label="Releases">
      {versions.map((version) => (
        <li key={version.id}>
          <Link to={`/releases/${encodeURIComponent(version.id)}`}>{version.name}</Link>
          {when(version) !== '' && <span className="muted"> {when(version)}</span>}
        </li>
      ))}
    </ul>
  );
}

function Versions() {
  const load = useCallback(() => releaseApi.listReleases(), []);
  const { state } = useLoad(load);
  if (state.status !== 'loaded' || state.data.versions.length === 0) return null;
  return (
    <div className="board-note">
      Releases, each with its three groups and its documents:
      <ReleaseList versions={state.data.versions} />
    </div>
  );
}

/** Above the board: the releases, and what is pointed out about status and flag. */
export function ReleaseModuleNotes() {
  const marks = useContext(MarksContext);
  if (marks === null) return null;
  return (
    <>
      <Versions />
      {marks.failed && (
        <p className="board-note">The dark labels and flags could not be read, so no card shows them.</p>
      )}
      {marks.notes.map((note) => (
        <p key={note} className="board-note">
          {note}
        </p>
      ))}
      {marks.mismatches.length > 0 && (
        <ul className="board-flagged plain-list" aria-label="Status against flag">
          {marks.mismatches.map((mismatch) => (
            <li key={mismatch.key}>
              <Link to={`/slices/${encodeURIComponent(mismatch.key)}`}>{mismatch.key}</Link>:{' '}
              {mismatch.message}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
