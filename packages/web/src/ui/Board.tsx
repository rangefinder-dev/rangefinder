import type { CSSProperties, ReactNode } from 'react';
import './ui.css';

/**
 * The columns of a board side by side, with a line between each and the same gutter everywhere. It
 * holds `BoardColumn`s and nothing else; a phone stacks them.
 */
export function Board({
  children,
  className,
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div className={className ? `board ${className}` : 'board'} style={style}>
      {children}
    </div>
  );
}
