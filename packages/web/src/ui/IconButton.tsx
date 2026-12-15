/** A square button with a drawn icon and a name: the name is what a screen reader and a hover say. */
export function IconButton({
  name,
  direction,
  onClick,
}: {
  name: string;
  direction: 'collapse' | 'expand';
  onClick: () => void;
}) {
  return (
    <button type="button" className="button icon-button" title={name} aria-label={name} onClick={onClick}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        {direction === 'collapse' ? (
          <path d="M3 6l5-4 5 4M3 10l5 4 5-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        ) : (
          <path d="M3 2l5 4 5-4M3 14l5-4 5 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        )}
      </svg>
    </button>
  );
}
