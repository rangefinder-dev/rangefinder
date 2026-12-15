import {
  asLine,
  ROADMAP_BARE_NOUN,
  ROADMAP_EMPTY,
  ROADMAP_HEADINGS,
  ROADMAP_SHARE_LINE,
  type RoadmapBandName,
  type RoadmapFeature,
  type RoadmapResponse,
  type RoadmapSlice,
  roadmapBandNotes,
  roadmapBandSays,
  roadmapDatesWords,
  roadmapDay,
  roadmapDrawnLine,
  roadmapFeatureSized,
  roadmapMarkdown,
  roadmapOn,
  roadmapProgressWords,
  roadmapSvg,
} from '@rangefinder-dev/core/model';
import { type ReactNode, useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { LoadError, Loading, Problems, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';
import './roadmap.css';

const KEYS_STORAGE = 'rangefinder.roadmap.keys';

/** Whether ticket keys are shown: off until asked for, and remembered in this browser only. */
function useShowKeys(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState<boolean>(() => {
    try {
      return localStorage.getItem(KEYS_STORAGE) === 'yes';
    } catch {
      return false;
    }
  });
  const choose = useCallback((next: boolean) => {
    setShow(next);
    try {
      if (next) localStorage.setItem(KEYS_STORAGE, 'yes');
      else localStorage.removeItem(KEYS_STORAGE);
    } catch {
      // Private browsing, or storage switched off: the choice lasts for this visit only.
    }
  }, []);
  return [show, choose];
}

/** One band: a plain heading, one line that is true of what it holds, what weakens it, and its list. */
function Band({
  name,
  roadmap,
  empty,
  children,
}: {
  name: RoadmapBandName;
  roadmap: RoadmapResponse;
  empty: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={`panel roadmap-band roadmap-band-${name}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{ROADMAP_HEADINGS[name]}</h2>
      <p className="muted roadmap-explains">{roadmapBandSays(roadmap, name)}</p>
      {roadmapBandNotes(roadmap, name).map((note) => (
        <p className="roadmap-note" key={note}>
          {note}
        </p>
      ))}
      {empty ? <p className="roadmap-empty">{ROADMAP_EMPTY[name]}</p> : children}
    </section>
  );
}

/** A slice: what it is, the feature it is a version of, and a date only where there is one to give. */
function SliceItem({ slice, drawnAt, keys }: { slice: RoadmapSlice; drawnAt: string; keys: boolean }) {
  // Its range, or, where others in the band have one and it has none, why.
  const dates = roadmapDatesWords(slice, drawnAt);
  const progress = slice.ofFeature ? roadmapProgressWords(slice.ofFeature) : null;
  return (
    <li className="roadmap-item">
      {keys && (
        <Link className="roadmap-key" to={`/slices/${encodeURIComponent(slice.key)}`}>
          {slice.key}
        </Link>
      )}
      <span className="roadmap-title">{slice.title}</span>
      {slice.feature && <span className="roadmap-feature muted">{slice.feature.title}</span>}
      {dates !== null && (
        <span className={slice.forecast ? 'roadmap-range' : 'roadmap-undated muted'}>{dates}</span>
      )}
      {progress !== null && <span className="roadmap-progress muted">{progress}</span>}
      {slice.neededBy && (
        <span className="roadmap-needed">
          Needed by {roadmapDay(slice.neededBy.date)}: {slice.neededBy.name}
          {slice.neededBy.source === 'release' ? ' (its release)' : ''}
        </span>
      )}
      {slice.neededByException && <span className="roadmap-needed">{slice.neededByException}</span>}
      {slice.neededBySaid && <span className="roadmap-needed">{asLine(slice.neededBySaid)}</span>}
      {slice.why && <span className="roadmap-why">Why here: {slice.why}</span>}
    </li>
  );
}

/**
 * A band's slices. Those with a place in the tracker's order are a numbered list; those with none
 * come after it in a list with no numbers, so that no number claims an order that is not known.
 */
function SliceLists({
  slices,
  drawnAt,
  keys,
  label,
}: {
  slices: readonly RoadmapSlice[];
  drawnAt: string;
  keys: boolean;
  /** What the lists are called to someone who cannot see them: given where a band has more than one list. */
  label?: string;
}) {
  const placed = slices.filter((slice) => slice.ranked);
  const unplaced = slices.filter((slice) => !slice.ranked);
  return (
    <>
      {placed.length > 0 && (
        <ol className="roadmap-list" {...(label === undefined ? {} : { 'aria-label': label })}>
          {placed.map((slice) => (
            <SliceItem key={slice.key} slice={slice} drawnAt={drawnAt} keys={keys} />
          ))}
        </ol>
      )}
      {unplaced.length > 0 && (
        <ul
          className="roadmap-list roadmap-list-unplaced"
          {...(label === undefined ? {} : { 'aria-label': `${label}: no place in the order` })}
        >
          {unplaced.map((slice) => (
            <SliceItem key={slice.key} slice={slice} drawnAt={drawnAt} keys={keys} />
          ))}
        </ul>
      )}
    </>
  );
}

function FeatureItem({ feature, keys }: { feature: RoadmapFeature; keys: boolean }) {
  return (
    <li className="roadmap-item">
      {keys && (
        <Link className="roadmap-key" to={`/features/${encodeURIComponent(feature.key)}`}>
          {feature.key}
        </Link>
      )}
      <span className="roadmap-title">{feature.title}</span>
      <span className="roadmap-feature muted">{roadmapFeatureSized(feature)}</span>
      {feature.firstSlice === null ? (
        <span className="roadmap-bare">{ROADMAP_BARE_NOUN}.</span>
      ) : (
        <span className="roadmap-first">First slice: {feature.firstSlice.title}</span>
      )}
    </li>
  );
}

function Drawn({ roadmap }: { roadmap: RoadmapResponse }) {
  const [keys, setKeys] = useShowKeys();
  const [said, setSaid] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(roadmapMarkdown(roadmap, { keys }));
      setSaid('Copied.');
    } catch {
      setSaid('It could not be copied: select the text on the page and copy it by hand.');
    }
  };
  // A Blob handed to the browser, as the report's download is. The picture is made here, from the
  // same answer the page was drawn from: nothing more is asked of the server or of anywhere else.
  const download = () => {
    const url = URL.createObjectURL(new Blob([roadmapSvg(roadmap, { keys })], { type: 'image/svg+xml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `roadmap-${roadmap.drawnAt.slice(0, 10)}.svg`;
    link.click();
    URL.revokeObjectURL(url);
    setSaid('Downloaded.');
  };
  return (
    <>
      <p className="roadmap-drawn">{roadmapDrawnLine(roadmap)}</p>
      {roadmap.order.note !== null && <p className="roadmap-note">{roadmap.order.note}</p>}
      {roadmap.neededByNote !== null && <p className="roadmap-note muted">{roadmap.neededByNote}</p>}
      <Problems problems={roadmap.problems} />

      <Band name="now" roadmap={roadmap} empty={roadmap.now.slices.length === 0}>
        {roadmap.now.releases && roadmap.now.releases.length > 0 && (
          <ul aria-label="Releases being built" className="roadmap-releases">
            {roadmap.now.releases.map((release) => (
              <li key={release.key}>
                <strong>{release.name}</strong>
                {release.neededBy ? `, needed by ${roadmapDay(release.neededBy)}` : ''}: {release.proved} of{' '}
                {release.total} slices proved.{' '}
                {release.notCounted ? `${release.notCounted} more not counted (not read). ` : ''}
                {release.forecast}
                {release.against ? ` ${asLine(release.against)}.` : ''}
                {release.question ? ` ${release.question}` : ''}
              </li>
            ))}
          </ul>
        )}
        <SliceLists slices={roadmap.now.slices} drawnAt={roadmap.drawnAt} keys={keys} />
      </Band>
      <Band name="next" roadmap={roadmap} empty={roadmap.next.slices.length === 0}>
        <SliceLists slices={roadmap.next.slices} drawnAt={roadmap.drawnAt} keys={keys} />
      </Band>
      <Band
        name="later"
        roadmap={roadmap}
        empty={roadmap.later.slices.length === 0 && roadmap.later.features.length === 0}
      >
        {roadmap.later.slices.length > 0 && (
          <SliceLists
            slices={roadmap.later.slices}
            drawnAt={roadmap.drawnAt}
            keys={keys}
            label="Cut into slices, not yet agreed"
          />
        )}
        <ul className="roadmap-list" aria-label="Features asked for">
          {roadmap.later.features.map((feature) => (
            <FeatureItem key={feature.key} feature={feature} keys={keys} />
          ))}
        </ul>
      </Band>

      <section className="panel roadmap-share" aria-label="Copies to share">
        <p className="roadmap-share-line">{ROADMAP_SHARE_LINE}</p>
        <div className="roadmap-actions">
          <button type="button" className="button" onClick={() => void copy()}>
            Copy as Markdown
          </button>
          <button type="button" className="button" onClick={download}>
            Download as a picture
          </button>
          <label className="roadmap-keys">
            <input type="checkbox" checked={keys} onChange={(event) => setKeys(event.target.checked)} />
            Show ticket keys
          </label>
          <span role="status">{said}</span>
        </div>
      </section>
    </>
  );
}

function Roadmap() {
  const { query } = useTeam();
  const load = useCallback(() => api.getRoadmap(query), [query]);
  const { state, retry } = useLoad(load);
  return (
    <section className="page roadmap">
      <PageHeader title="Roadmap" />
      <p className="muted">
        What is being built, what is next, and what has been cut into slices or asked for. Nothing is kept: it
        is drawn from the tracker each time this page is opened.
      </p>
      {state.status === 'loading' && <Loading>Drawing the roadmap</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Drawn roadmap={state.data} />}
    </section>
  );
}

/** The roadmap: the ordered list and the Upstream board, redrawn for people who do not read boards. */
export function RoadmapPage() {
  usePageTitle('Roadmap');
  const modules = useModules();
  if (modules === null) return null;
  if (!roadmapOn(modules)) {
    return (
      <section className="page">
        <PageHeader title="Roadmap" />
        <p className="muted">The roadmap is switched off for this deployment (modules.roadmap).</p>
      </section>
    );
  }
  return <Roadmap />;
}
