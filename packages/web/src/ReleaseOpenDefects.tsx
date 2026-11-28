import {
  type OpenReleaseDefect,
  type OpenReleaseDefects,
  type ReleaseOpenDefects,
  ReleaseOpenDefectsSchema,
} from '@rangefinder-dev/core/model';
import { useEffect, useId, useState } from 'react';
import { TrackerLink } from './TrackerLink';

/**
 * The Release board's "Open release defects" column, and the line a release's page says of its
 * own. A defect raised against a release that is not yet ready for release: listed by priority,
 * urgent first, and counted. Advice: nothing here prevents anything, and it names nobody.
 */

const n = (count: number, noun: string): string =>
  `${count.toLocaleString('en')} ${noun}${count === 1 ? '' : 's'}`;

function Card({ defect }: { defect: OpenReleaseDefect }) {
  return (
    <li>
      {defect.url === null ? (
        <strong>{defect.key}</strong>
      ) : (
        <TrackerLink url={defect.url} name={`Open ${defect.key}`}>
          {defect.key}
        </TrackerLink>
      )}{' '}
      {defect.title}{' '}
      <span className="muted">
        {defect.priority === null ? 'No priority' : `Priority: ${defect.priority}`}. Raised against{' '}
        {defect.releases.join(', ')}.
      </span>
    </li>
  );
}

const byPriority = (open: OpenReleaseDefects): string =>
  open.byPriority.map((one) => `${one.priority ?? 'No priority'} ${one.count}`).join(', ');

export function OpenReleaseDefectsColumn({ open }: { open: OpenReleaseDefects | undefined }) {
  const headingId = useId();
  // A tracker that reads no defects: there is no column to draw.
  if (open === undefined) return null;
  return (
    <section className="board-note" aria-labelledby={headingId}>
      <h2 id={headingId}>Open release defects</h2>
      {open.unreadable ? (
        <p className="muted">The defects could not be read, so it is not known whether any is open.</p>
      ) : open.count === 0 ? (
        <p className="muted">No defect raised against a release is open.</p>
      ) : (
        <>
          <p>
            {n(open.count, 'defect')} raised against a release {open.count === 1 ? 'is' : 'are'} still open
            {open.urgent > 0 ? `, ${open.urgent} urgent` : ''}. By priority: {byPriority(open)}.
          </p>
          <ul className="plain-list" aria-label="Open release defects, by priority">
            {open.defects.map((defect) => (
              <Card key={defect.key} defect={defect} />
            ))}
          </ul>
          {open.notListed > 0 && (
            <p className="muted">
              {open.notListed.toLocaleString('en')} more {open.notListed === 1 ? 'is' : 'are'} counted and not
              listed.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * On a release's page: that defects raised against this release are still open. Asked once, beside
 * the pack and no part of it. Nothing is said when there are none, or when it cannot be read.
 */
export function ReleaseOpenDefectsNote({ versionId }: { versionId: string }) {
  const [found, setFound] = useState<ReleaseOpenDefects | null>(null);
  useEffect(() => {
    let live = true;
    setFound(null);
    if (versionId === '') return;
    void (async () => {
      try {
        const response = await fetch(`/api/releases/${encodeURIComponent(versionId)}/open-defects`, {
          headers: { accept: 'application/json' },
        });
        if (!response.ok) return;
        const parsed = ReleaseOpenDefectsSchema.safeParse(await response.json().catch(() => undefined));
        if (live && parsed.success) setFound(parsed.data);
      } catch {
        // Advice only: said when it can be read, and otherwise not at all.
      }
    })();
    return () => {
      live = false;
    };
  }, [versionId]);
  if (found === null || found.words === null) return null;
  return (
    <div className="board-flagged">
      <p>{found.words}</p>
      <ul className="plain-list" aria-label={`Open defects raised against ${found.release}`}>
        {found.defects.map((defect) => (
          <Card key={defect.key} defect={defect} />
        ))}
      </ul>
      {found.notListed > 0 && (
        <p className="muted">
          {found.notListed.toLocaleString('en')} more {found.notListed === 1 ? 'is' : 'are'} counted and not
          listed.
        </p>
      )}
    </div>
  );
}
