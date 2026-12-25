import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TrackerLink, trackerLinkName } from './TrackerLink';

/** WCAG 2.5.3, Label in Name: what a link shows must be part of what it is called. */
describe('TrackerLink names', () => {
  it('keeps the usual name where the words shown are already in it', () => {
    expect(trackerLinkName('Open CLAIM-1', 'CLAIM-1')).toBe(
      'Open CLAIM-1 in the tracker (opens in a new tab)',
    );
    expect(trackerLinkName('CLAIM-42', 'CLAIM-42')).toBe('CLAIM-42 in the tracker (opens in a new tab)');
  });

  it('starts with the words shown where they are not in the usual name', () => {
    expect(trackerLinkName('Open CLAIM-1', 'open in tracker')).toBe(
      'open in tracker for CLAIM-1 (opens in a new tab)',
    );
    expect(trackerLinkName('Open OPS-2', '(ticket)')).toBe('(ticket) for OPS-2 (opens in a new tab)');
  });

  it('is found by the words shown on the page, whatever they are', () => {
    render(
      <TrackerLink url="https://tracker.example/browse/CLAIM-1" name="Open CLAIM-1">
        open in tracker
      </TrackerLink>,
    );
    const link = screen.getByRole('link', { name: /open in tracker/i });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('aria-label')?.toLowerCase()).toContain('open in tracker');
  });

  it('is plain words with nowhere to go', () => {
    render(
      <TrackerLink url={null} name="Open CLAIM-1">
        open in tracker
      </TrackerLink>,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});
