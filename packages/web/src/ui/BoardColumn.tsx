import type { HTMLAttributes, ReactNode } from 'react';
import { useId } from 'react';
import './ui.css';

/**
 * One column of a `Board`: a heading that stays in view, and a body whose cards wrap inside it. A
 * page with a richer heading (a fold button, a note) passes it as `head` and keeps the column.
 */
export function BoardColumn({
  title,
  count,
  head,
  label,
  headingId,
  bodyId,
  limit,
  folded,
  bodyProps,
  children,
}: {
  title: ReactNode;
  /** What the column holds, in words, under its name. */
  count?: ReactNode;
  /** The whole heading, in place of the name and count; it holds the element named by `headingId`. `null` for none. */
  head?: ReactNode;
  /** The column's name where its heading is not an element of this component's, or is not there. */
  label?: string;
  /** The id of the heading's element, which the column is named by. */
  headingId?: string;
  bodyId?: string;
  /** Where the column stands against its limit: "under", "at" or "over". */
  limit?: string;
  folded?: boolean;
  /** Extra attributes for the body, such as a drop zone's. */
  bodyProps?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
}) {
  const ownId = useId();
  const id = headingId ?? ownId;
  return (
    <section
      className="board-column"
      aria-label={label}
      aria-labelledby={label === undefined ? id : undefined}
      data-limit={limit}
      data-folded={folded}
    >
      {head !== undefined ? (
        head
      ) : (
        <div className="board-column-head">
          <h2 id={id}>{title}</h2>
          {count !== undefined && <span className="board-count">{count}</span>}
        </div>
      )}
      <div id={bodyId} className="board-column-body" hidden={folded} {...bodyProps}>
        {children}
      </div>
    </section>
  );
}
