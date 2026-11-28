import { useState } from 'react';
import { ItemMove } from './IncidentMove';

/**
 * The move to Released, offered: the flag is recorded as on for everyone and the slice is not
 * in Released. It is the person's own act through the ordinary move, with every gate asked as
 * usual. Nothing is sent until the button is pressed, and nothing is ever moved for anyone.
 * Where moves are off, or the person has not connected, the words stand and the move is made in
 * the tracker.
 */
export function OfferReleased({ sliceKey }: { sliceKey: string }) {
  const [said, setSaid] = useState<string | null>(null);
  return (
    <div className="notice">
      <p>
        The flag is recorded as on for everyone, and this slice is not in Released. If it is released, move it
        there: it is your own move, and every gate is asked as usual. Rangefinder never moves it for you.
      </p>
      {said === null ? (
        <ItemMove
          path={`/api/issues/${encodeURIComponent(sliceKey)}/move`}
          noun="slice"
          stage={null}
          only="released"
          onMoved={setSaid}
        />
      ) : (
        <p role="status">{said}</p>
      )}
    </div>
  );
}
