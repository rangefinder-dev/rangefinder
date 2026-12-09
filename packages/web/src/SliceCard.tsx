import {
  asLine,
  MAX_DEFERRED,
  MAX_DEFERRED_TO,
  MAX_DEFERRED_WHAT,
  MAX_NEEDED_BY_NAME,
  MAX_TIER_WHY,
  roadmapDay,
  SIZE_WORDS,
  SLICE_SIZES,
  SLICE_TIERS,
  type SliceCardResponse,
  SliceCardResponseSchema,
  type SliceCardShown,
  TIER_WORDS,
  tierWhySaid,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { forgetAfterWrite } from './cache';
import { useLoad } from './load';
import { dayOf, explainRefusal, noteRequest, oneLine } from './note-api';

/*
 * The slice card: the slice's tier and why, its needed-by point, its size and what was deferred.
 * One note on the slice's ticket, written by a person. A must-have is asked for a line of why;
 * without one it says "no reason given", and nothing is stopped.
 */

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so a slice card cannot be kept.',
  bad_request:
    'A slice card is a tier with one line of why, a needed-by point with a real date, a size, and lines of what was deferred.',
};
const TOO_BIG = 'Too big. A slice that is too big is sliced again, and what is deferred is written down.';

type Said = Pick<SliceCardShown, 'tier' | 'tierWhy' | 'neededBy' | 'size' | 'deferred'>;

function tierLine(card: Said): string | null {
  if (!card.tier) return null;
  const why = tierWhySaid(card);
  return `${TIER_WORDS[card.tier]}${why === null ? '' : `: ${why}`}`;
}

/** An earlier version in one line: what it said, as it was written. */
function earlierWords(card: Said): string {
  const parts = [
    ...(card.tier ? [`${tierLine(card)}.`] : []),
    ...(card.neededBy ? [`Needed by ${roadmapDay(card.neededBy.date)}: ${card.neededBy.name}.`] : []),
    ...(card.size ? [`${SIZE_WORDS[card.size]}.`] : []),
    ...(card.deferred && card.deferred.length > 0 ? [`${card.deferred.length} deferred.`] : []),
  ];
  return parts.length === 0 ? 'Nothing said.' : parts.join(' ');
}

export function SliceCard({
  sliceKey,
  onRecorded,
  given,
}: {
  sliceKey: string;
  /** Told when a card was kept, so that the gate log on the page reads again. */
  onRecorded?: () => void;
  /** The card as another request of the page already read it: given, this section asks for nothing. */
  given?: SliceCardResponse;
}) {
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/card`;
  const load = useCallback(
    () => (given ? Promise.resolve(given) : noteRequest(path, SliceCardResponseSchema)),
    [path, given],
  );
  const { state } = useLoad(load);
  const [written, setWritten] = useState<SliceCardResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [tier, setTier] = useState('');
  const [tierWhy, setTierWhy] = useState('');
  const [point, setPoint] = useState('');
  const [date, setDate] = useState('');
  const [size, setSize] = useState('');
  const [deferred, setDeferred] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  // Another slice: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the slice
  useEffect(() => {
    setWritten(null);
    setOpen(false);
    setFailure(null);
  }, [path]);

  if (state.status !== 'loaded' && written === null) return null;
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  if (data === null) return null;
  const kept = data.card;

  const begin = () => {
    // The form starts from the card as it stands: keeping it is the whole card, as one act.
    setTier(kept?.tier ?? '');
    setTierWhy(kept?.tierWhy ?? '');
    setPoint(kept?.neededBy?.name ?? '');
    setDate(kept?.neededBy?.date ?? '');
    setSize(kept?.size ?? '');
    setDeferred((kept?.deferred ?? []).map((one) => `${one.what} -> ${one.to}`).join('\n'));
    setFailure(null);
    setOpen(true);
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const lines = deferred
      .split('\n')
      .map(oneLine)
      .filter((line) => line !== '');
    const parted = lines.map((line) => {
      const at = line.lastIndexOf('->');
      return at < 0 ? null : { what: line.slice(0, at).trim(), to: line.slice(at + 2).trim() };
    });
    if (parted.some((one) => one === null || one.what === '' || one.to === '')) {
      setFailure('Each line of what was deferred says what, then "->", then the slice it went to.');
      return;
    }
    if ((oneLine(point) === '') !== (date.trim() === '')) {
      setFailure('A needed-by point is a name and a date: give both, or neither.');
      return;
    }
    if (tier === '' && oneLine(tierWhy) !== '') {
      setFailure('A why belongs to a tier: choose the tier first.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const answer = await noteRequest(path, SliceCardResponseSchema, {
        ...(tier === '' ? {} : { tier }),
        ...(oneLine(tierWhy) === '' ? {} : { tierWhy: oneLine(tierWhy) }),
        ...(oneLine(point) === '' ? {} : { neededBy: { name: oneLine(point), date: date.trim() } }),
        ...(size === '' ? {} : { size }),
        ...(parted.length === 0 ? {} : { deferred: parted }),
      });
      forgetAfterWrite();
      setWritten(answer);
      setOpen(false);
      onRecorded?.();
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  const tierSaid = kept ? tierLine(kept) : null;
  return (
    <section>
      <h2>Slice card</h2>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {kept ? (
        <>
          {/* A person's words from a note on the ticket: text, and nothing else. */}
          {tierSaid && <p>{tierSaid}</p>}
          {kept.neededBy && (
            <p>
              Needed by {roadmapDay(kept.neededBy.date)}: {kept.neededBy.name}
            </p>
          )}
          {data.neededByRelease && (
            <p>
              Held to the date of its release, {data.neededByRelease.name}: needed by{' '}
              {roadmapDay(data.neededByRelease.date)}.
            </p>
          )}
          {data.neededByException && <p className="notice">{data.neededByException}</p>}
          {data.neededBySaid && <p className="notice">{asLine(data.neededBySaid)}.</p>}
          {kept.size && <p>{kept.size === 'too-big' ? TOO_BIG : `${SIZE_WORDS[kept.size]}.`}</p>}
          {kept.deferred && kept.deferred.length > 0 && (
            <>
              <h3>Deferred</h3>
              <ul aria-label="What was deferred" className="spec-list">
                {kept.deferred.map((one) => (
                  <li key={`${one.what}:${one.to}`}>
                    {one.what}. Went to: {one.to}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="muted">
            Written by {kept.by} on {dayOf(kept.at)}.
          </p>
          {kept.earlier.length > 0 && (
            <>
              <h3>Earlier</h3>
              {/* Writing another deletes nothing: the ones before it stay, as they were written. */}
              <ul aria-label="Earlier slice cards" className="spec-list">
                {kept.earlier.map((one) => (
                  <li key={one.at}>
                    {earlierWords(one)}{' '}
                    <span className="muted">
                      Written by {one.by} on {dayOf(one.at)}.
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="muted">Nobody has said this slice’s tier, needed-by point or size yet.</p>
      )}
      {!data.canWrite && <p className="muted">{SAID.writes_off}</p>}
      {data.canWrite && !open && (
        <p>
          <button type="button" className="button" onClick={begin}>
            {kept ? 'Write the slice card again' : 'Write the slice card'}
          </button>
        </p>
      )}
      {data.canWrite && open && (
        <form className="decision spec-form" onSubmit={send}>
          <p className="muted">
            In your name, kept as a note on the ticket. What you keep is the whole card; the versions before
            it stay beside it.
          </p>
          <div>
            <label htmlFor={`${id}-tier`}>Tier</label>
            <select id={`${id}-tier`} value={tier} onChange={(event) => setTier(event.target.value)}>
              <option value="">Not said</option>
              {SLICE_TIERS.map((one) => (
                <option key={one} value={one}>
                  {TIER_WORDS[one]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-why`}>Why it is in this tier</label>
            <input
              id={`${id}-why`}
              type="text"
              maxLength={MAX_TIER_WHY}
              value={tierWhy}
              onChange={(event) => setTierWhy(event.target.value)}
            />
            {tier === 'must-have' && oneLine(tierWhy) === '' && (
              <p className="muted">
                A must-have is asked for a line of why. Without one the card says "no reason given".
              </p>
            )}
          </div>
          <div>
            <label htmlFor={`${id}-point`}>Needed-by point</label>
            <input
              id={`${id}-point`}
              type="text"
              maxLength={MAX_NEEDED_BY_NAME}
              value={point}
              onChange={(event) => setPoint(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-date`}>Its date</label>
            <input
              id={`${id}-date`}
              type="text"
              inputMode="numeric"
              placeholder="YYYY-MM-DD"
              maxLength={10}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-size`}>Size</label>
            <select id={`${id}-size`} value={size} onChange={(event) => setSize(event.target.value)}>
              <option value="">Not said</option>
              {SLICE_SIZES.map((one) => (
                <option key={one} value={one}>
                  {SIZE_WORDS[one]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-deferred`}>
              What was deferred, one a line: what, then "-&gt;", then the slice it went to
            </label>
            <textarea
              id={`${id}-deferred`}
              rows={3}
              maxLength={MAX_DEFERRED * (MAX_DEFERRED_WHAT + MAX_DEFERRED_TO + 5)}
              value={deferred}
              onChange={(event) => setDeferred(event.target.value)}
            />
          </div>
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          <p>
            <button type="submit" className="button" aria-disabled={busy}>
              Keep this card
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
