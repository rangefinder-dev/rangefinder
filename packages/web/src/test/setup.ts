import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { forgetEverything } from '../cache';

afterEach(() => {
  cleanup();
  // What one test loaded must never answer the next.
  forgetEverything();
  vi.restoreAllMocks();
});

// A folded group of the slice page hides what is in it from the visibility checks. Most tests are
// about what a section shows, not about whether it was folded, so groups open as they appear;
// a test about the folding sets `keepGroupsFolded` first.
const unfold = (root: ParentNode) => {
  for (const group of root.querySelectorAll('details.slice-group')) group.setAttribute('open', '');
};
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver((records) => {
    if ((globalThis as { keepGroupsFolded?: boolean }).keepGroupsFolded) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) {
          if (node.matches('details.slice-group')) node.setAttribute('open', '');
          unfold(node);
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });
}
