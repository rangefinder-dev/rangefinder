import { isLinkUrl } from '@rangefinder-dev/core/model';
import type { ReactNode } from 'react';

/**
 * A link out to the tracker, where the ticket itself is kept. It opens in a new tab, so the page
 * being read is not lost, and says so in its name, so nobody is surprised by it.
 *
 * With nowhere to go it is the plain words. The address has already been held to https where it
 * was read; it is checked again here because an href is the one place it must never be wrong.
 */
export function TrackerLink({
  url,
  name,
  children,
}: {
  url: string | null;
  /** What is being opened, as shown: the name starts with the words on the page. */
  name: string;
  children: ReactNode;
}) {
  if (url === null || !isLinkUrl(url)) return <>{children}</>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`${name} in the tracker (opens in a new tab)`}
    >
      {children}
    </a>
  );
}
