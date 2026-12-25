import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditPage } from './AuditPage';
import { forgetEverything } from './cache';
import { jsonResponse } from './test/fixtures';

const evil = '<img src=x onerror=alert(1)>';
const answer = {
  report: {
    asOf: '2026-11-25T09:00:00.000Z',
    warning: null,
    searched: {
      team: null,
      slices: 3,
      tasks: 7,
      features: 1,
      sourceControl: 'off',
      slicesSearched: 0,
      slicesNotSearched: 3,
      repos: [],
      reposNotSearched: [],
      notes: [],
      thresholds: { mergedButOpenDays: 14, noActivityDays: 90, startedNoCodeDays: 30 },
    },
    counts: {
      merged_but_open: 0,
      no_activity: 1,
      started_no_code: 0,
      tasks_done_slice_open: 0,
      no_feature: 0,
      same_title: 0,
      feature_all_idle: 0,
    },
    findings: [
      {
        kind: 'no_activity',
        key: 'CLAIM-9',
        title: `Old thing ${evil}`,
        url: null,
        stage: 'in-build',
        updatedAt: '2026-01-01T00:00:00.000Z',
        feature: null,
        evidence: 'Not updated for 328 days.',
        suggestion: 'Worth a look: is it still wanted?',
      },
    ],
  },
  csv: 'kind,key\r\nno_activity,CLAIM-9\r\n',
  markdown: '# Rangefinder audit, 2026-11-25 UTC\n',
};

function serve() {
  const asked: string[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    asked.push(String(input));
    return jsonResponse(200, answer);
  });
  return asked;
}
const show = () =>
  render(
    <MemoryRouter>
      <AuditPage />
    </MemoryRouter>,
  );

afterEach(() => {
  forgetEverything();
  vi.restoreAllMocks();
});

describe('the audit page', () => {
  it('reads nothing until asked, then lists the findings as plain text', async () => {
    const asked = serve();
    const user = userEvent.setup();
    show();
    expect(asked).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Run the audit' }));
    expect(await screen.findByText(/Not updated for 328 days\./)).toBeVisible();
    // The title is words, never markup.
    expect(screen.getByText(/Old thing/).textContent).toContain(evil);
    expect(document.querySelector('img')).toBeNull();
    expect(asked).toEqual(['/api/ticket-audit']);
  });

  it('leaves source control out when the box is cleared', async () => {
    const asked = serve();
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('checkbox', { name: 'Look in source control too' }));
    await user.click(screen.getByRole('button', { name: 'Run the audit' }));
    await screen.findByText(/Not updated for 328 days\./);
    expect(asked).toEqual(['/api/ticket-audit?sourceControl=0']);
  });

  it('hands over the CSV and the Markdown from the same reading, as files', async () => {
    const asked = serve();
    const user = userEvent.setup();
    const made: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      made.push(blob);
      return 'blob:audit';
    });
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    show();
    await user.click(screen.getByRole('button', { name: 'Run the audit' }));
    await user.click(await screen.findByRole('button', { name: 'Download as CSV' }));
    await user.click(screen.getByRole('button', { name: 'Download as Markdown' }));
    expect(names).toEqual(['audit-2026-11-25.csv', 'audit-2026-11-25.md']);
    expect(await made[0]?.text()).toBe(answer.csv);
    expect(await made[1]?.text()).toBe(answer.markdown);
    expect(asked).toHaveLength(1);
  });

  it('says so when the audit could not be run', async () => {
    globalThis.fetch = vi.fn<typeof fetch>(async () => jsonResponse(502, { error: 'unavailable' }));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: 'Run the audit' }));
    expect(await screen.findByText(/The audit could not be run\./)).toBeVisible();
  });
});
