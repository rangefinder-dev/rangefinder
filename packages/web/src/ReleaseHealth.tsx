import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useModules } from './modules';

/** Whether one slice has health signals, as the server says it. */
const HealthSchema = z.object({
  key: z.string(),
  state: z.enum(['written', 'none', 'not-known', 'not-asked']),
  count: z.number().int().min(0),
  kind: z.enum(['spike', 'enabling']).optional(),
});
export type ReleaseHealth = z.infer<typeof HealthSchema>;
const ListSchema = z.object({ slices: z.array(HealthSchema), notLookedAt: z.number().int().min(0) });

/** Whether a slice of a release has health signals, as one plain line beside it. Advice: it places nothing. */
export function ReleaseHealthLine({ health }: { health: ReleaseHealth }) {
  const said =
    health.state === 'written'
      ? `${health.count} written.`
      : health.state === 'none'
        ? 'none written. Nobody has said what healthy looks like once this is released.'
        : health.state === 'not-known'
          ? 'not known. The specification on this slice could not be read.'
          : `not asked of ${health.kind === 'spike' ? 'a spike' : 'enabling work'}.`;
  return <p className="release-item-reason">Health signals: {said}</p>;
}

/** What a release's page is told: each slice looked at, and how many were not. */
export interface ReleaseHealthList {
  slices: Map<string, ReleaseHealth>;
  notLookedAt: number;
}

/**
 * Whether the slices of one release have health signals, asked once, after the release itself
 * has been read: the server answers from that same reading, held for a moment, so nothing more
 * is asked of the tracker. Only where Specify is on: the signals are a part of the
 * specification. Null until they are in, and when they cannot be read: the page then says
 * nothing of them, and is otherwise as it was.
 */
export function useHealthSignals(versionId: string): ReleaseHealthList | null {
  const [found, setFound] = useState<ReleaseHealthList | null>(null);
  const specify = useModules()?.specify === true;
  useEffect(() => {
    let live = true;
    if (!specify || versionId === '') return;
    void (async () => {
      try {
        const response = await fetch(`/api/releases/${encodeURIComponent(versionId)}/health-signals`, {
          headers: { accept: 'application/json' },
        });
        if (!response.ok) return;
        const parsed = ListSchema.safeParse(await response.json().catch(() => undefined));
        if (live && parsed.success) {
          setFound({
            slices: new Map(parsed.data.slices.map((s) => [s.key, s])),
            notLookedAt: parsed.data.notLookedAt,
          });
        }
      } catch {
        // Said nothing of: the page is as it was without them.
      }
    })();
    return () => {
      live = false;
    };
  }, [specify, versionId]);
  return found;
}
