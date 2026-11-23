import {
  type BoardCard,
  type BoardColumnsResponse,
  type Feature,
  STAGES,
  type Stage,
} from '@rangefinder-dev/core/model';
import { type CSSProperties, useCallback } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { BoardLoadError, compareKeys, plural, ScrollRegion, stageInWords } from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';

/** Released slices are not in the tracker's list of work in flight, so they have no column. */
const SHOWN_STAGES: readonly Stage[] = STAGES.filter((stage) => stage !== 'released');

interface Row {
  key: string;
  name: string;
  feature: Feature | null;
  cards: BoardCard[];
}

/** One row per feature, in key order; slices with no feature share a last row. */
function rowsOf(cards: readonly BoardCard[]): Row[] {
  const rows = new Map<string, Row>();
  const none: Row = { key: '', name: 'No feature', feature: null, cards: [] };
  for (const card of cards) {
    if (card.featureKey === null) {
      none.cards.push(card);
      continue;
    }
    const row = rows.get(card.featureKey) ?? {
      key: card.featureKey,
      // A feature that could not be read is still a row: its key is all there is to call it.
      name: card.feature?.title ?? card.featureKey,
      feature: card.feature,
      cards: [],
    };
    row.cards.push(card);
    rows.set(card.featureKey, row);
  }
  const ordered = [...rows.values()].sort((a, b) => compareKeys(a.key, b.key));
  return none.cards.length > 0 ? [...ordered, none] : ordered;
}

/** "5 slices: 1 in testing, 2 in build, 2 ready": the feature's shape in words, nearest to done first. */
function summary(cards: readonly BoardCard[]): string {
  const parts = [...SHOWN_STAGES].reverse().flatMap((stage) => {
    const count = cards.filter((card) => card.stage === stage).length;
    return count === 0 ? [] : [`${count} ${stageInWords(stage)}`];
  });
  return `${plural(cards.length, 'slice')}: ${parts.join(', ')}`;
}

function Chip({ card }: { card: BoardCard }) {
  return (
    <li>
      <Link className="feature-chip" to={`/slices/${encodeURIComponent(card.key)}`}>
        <span className="board-key">{card.key}</span> <span className="feature-chip-title">{card.title}</span>
        {card.blockerCount > 0 && (
          <>
            {' '}
            <span className="feature-chip-note">blocked</span>
          </>
        )}
      </Link>
    </li>
  );
}

function FeatureRow({ row }: { row: Row }) {
  return (
    <li className="feature-row">
      <div className="feature-head">
        <h2>
          <TrackerLink url={row.feature?.url ?? null} name={row.name}>
            {row.name}
          </TrackerLink>
        </h2>
        <p className="feature-summary">{summary(row.cards)}</p>
      </div>
      {SHOWN_STAGES.map((stage) => {
        const cards = row.cards
          .filter((card) => card.stage === stage)
          .sort((a, b) => compareKeys(a.key, b.key));
        // An empty cell still holds its place under the stage's heading; there is nothing in it to read.
        if (cards.length === 0) return <div key={stage} className="feature-cell feature-cell-empty" />;
        return (
          <div key={stage} className="feature-cell">
            <span className="feature-cell-label" aria-hidden="true">
              {stageLabel(stage)}
            </span>
            <ul className="feature-chips" aria-label={stageLabel(stage)}>
              {cards.map((card) => (
                <Chip key={card.key} card={card} />
              ))}
            </ul>
          </div>
        );
      })}
    </li>
  );
}

function Features({ board }: { board: BoardColumnsResponse }) {
  const rows = rowsOf(board.cards);
  return (
    <>
      <p className="board-lede">
        {plural(rows.length, 'feature')} with {plural(board.cards.length, 'slice')} in flight, each laid out
        by stage.
      </p>
      <Problems problems={board.problems} />
      <ScrollRegion label="Features by stage">
        {/* The stylesheet lays out as many stage columns as it is told of here. */}
        <div className="feature-board" style={{ '--feature-stages': SHOWN_STAGES.length } as CSSProperties}>
          {/* Each row's lists carry their stage as a name, so these headings are for the eye only. */}
          <div className="feature-stages" aria-hidden="true">
            <span>Feature</span>
            {SHOWN_STAGES.map((stage) => (
              <span key={stage}>{stageLabel(stage)}</span>
            ))}
          </div>
          <ul className="feature-rows">
            {rows.map((row) => (
              <FeatureRow key={row.key} row={row} />
            ))}
          </ul>
        </div>
      </ScrollRegion>
      <p className="board-note">
        Released slices are not shown: the tracker lists only work in flight, so a feature with nothing on the
        right may still have released slices. Read-only: a chip opens the slice here.
      </p>
    </>
  );
}

export function FeatureBoardPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getBoardColumns(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Features');
  return (
    <section className="board-page">
      <h1>Features</h1>
      {state.status === 'loading' && <Loading>Loading features</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        (state.data.cards.length === 0 ? (
          <>
            <Problems problems={state.data.problems} />
            <p className="notice">No slices in flight</p>
          </>
        ) : (
          <Features board={state.data} />
        ))}
    </section>
  );
}
