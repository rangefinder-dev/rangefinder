import { isLinkUrl } from '@rangefinder-dev/core/model';
import type { ReactNode } from 'react';

const squash = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The name of the link: what is being opened, and that it leaves the page, and always the words shown. */
export function trackerLinkName(name: string, shown: ReactNode): string {
  const plain = `${name} in the tracker (opens in a new tab)`;
  if (typeof shown !== 'string' || squash(shown) === '' || squash(plain).includes(squash(shown))) {
    return plain;
  }
  return `${shown} for ${name.replace(/^Open /, '')} (opens in a new tab)`;
}

/**
 * A link out to the tracker, where the ticket itself is kept. It opens in a new tab, so the page
 * being read is not lost, and says so in its name, so nobody is surprised by it.
 *
 * The name always contains the words shown (WCAG 2.5.3, Label in Name): where the shown words are
 * not already part of "Open KEY in the tracker", as with "open in tracker" or "(ticket)", the name
 * is those words followed by the key, so a voice command that says what is on screen finds it.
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
    <a href={url} target="_blank" rel="noreferrer noopener" aria-label={trackerLinkName(name, children)}>
      {children}
    </a>
  );
}
