import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ReviewPage } from './ReviewPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const finding = (over: Record<string, unknown> = {}) => ({
  fingerprint: 'aaaaaaaaaaaaaaaa',
  id: 'H1',
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  lines: { start: 3, end: 5 },
  title: 'A claim can be saved and never queued',
  body: 'If the queue is down after the insert, the claim is saved but nobody sees it.',
  action: 'Decide what happens when the queue refuses.',
  decision: null,
  ...over,
});
const page = (reviewOver: Record<string, unknown> = {}) => ({
  pullRequest: {
    repo: 'insurer/claims-service',
    number: 42,
    title: 'CLAIM-12 Backend change',
    url: null,
    state: 'open',
    draft: false,
  },
  canRunModel: true,
  review: {
    upToDate: true,
    sliceKey: 'CLAIM-1',
    modelPass: 'ran',
    findings: [finding()],
    earlier: [],
    ...reviewOver,
  },
});

function start(body: unknown) {
  mockFetch().mockImplementation(async () => jsonResponse(200, body));
  render(
    <MemoryRouter initialEntries={['/reviews/insurer/claims-service/42']}>
      <Routes>
        <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('the review screen and the second check', () => {
  it('says of each finding what the second check made of it', async () => {
    start(
      page({
        findings: [
          finding({ check: 'stands', checkNote: 'src/claims/submit.ts:3 shows it.' }),
          finding({ fingerprint: 'bbbbbbbbbbbbbbbb', id: 'H2', title: 'Unsure', check: 'not-confirmed' }),
          finding({ fingerprint: 'cccccccccccccccc', id: 'H3', title: 'Past the cap', check: 'not-checked' }),
        ],
      }),
    );
    expect(await screen.findByText(/Checked by a second pass: it stands\./)).toBeVisible();
    expect(screen.getByText(/src\/claims\/submit\.ts:3 shows it\./)).toBeVisible();
    expect(
      screen.getByText(/Not confirmed: a second pass could not tell whether this is so\./),
    ).toBeVisible();
    expect(screen.getByText(/Not checked: no second pass was made of this finding\./)).toBeVisible();
  });

  it('lists what was raised and disproved in a folded section, with why, and with nothing to decide', async () => {
    start(
      page({
        disproved: [
          {
            title: 'Wrong',
            risk: 'high',
            lens: 'correctness',
            file: 'src/claims/submit.ts',
            line: 2,
            reason: 'Line 2 is guarded above.',
          },
        ],
      }),
    );
    const summary = await screen.findByText('Raised and disproved (1)');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    const inside = within(details as HTMLElement);
    expect(inside.getByText(/Wrong/)).toBeInTheDocument();
    expect(inside.getByText(/Line 2 is guarded above\./)).toBeInTheDocument();
    expect(inside.queryByRole('button')).toBeNull();
    // Not counted among what is to decide.
    expect(screen.getByText('1 finding to decide')).toBeVisible();
  });

  it('shows nothing of the second check for a review made without it', async () => {
    start(page());
    expect(await screen.findByText('1 finding to decide')).toBeVisible();
    expect(screen.queryByText(/second pass/)).toBeNull();
    expect(screen.queryByText(/Raised and disproved/)).toBeNull();
  });

  it('lists what was already there before the change in a folded section of its own, with nothing to decide and not counted', async () => {
    start(
      page({
        alreadyThere: [
          {
            title: 'An old fault',
            file: 'src/claims/submit.ts',
            line: 9,
            body: 'It was so before.',
            saidBy: 'the second check',
          },
        ],
      }),
    );
    const summary = await screen.findByText('Already there before this change (1)');
    const details = summary.closest('details') as HTMLElement;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText(/An old fault/)).toBeInTheDocument();
    expect(within(details).getByText(/said by the second check/)).toBeInTheDocument();
    expect(within(details).queryByRole('button')).toBeNull();
    expect(screen.getByText('1 finding to decide')).toBeVisible();
  });

  it('says when the change edits its own rules, and names the files', async () => {
    start(page({ rulesEdited: ['biome.json', '.rangefinder/review.md'] }));
    expect(await screen.findByRole('heading', { name: 'This change edits its own rules' })).toBeVisible();
    expect(screen.getByText('biome.json')).toBeVisible();
    expect(screen.getByText('.rangefinder/review.md')).toBeVisible();
    expect(
      screen.getByText(/The review judged the change by these files as they stood before it\./),
    ).toBeVisible();
  });

  it('says once when there was no specification to check the change against, and quotes the out-of-scope line a finding goes against', async () => {
    start(
      page({
        specification: 'none',
        findings: [finding({ risk: 'low', outOfScope: { id: 'O1', text: 'Refunds are not part of this' } })],
      }),
    );
    expect(
      await screen.findAllByText(
        'This pull request could not be tied to a slice with a specification, so the change was not checked against one.',
      ),
    ).toHaveLength(1);
    expect(
      screen.getByText(
        'The specification says this is out of scope (O1): "Refunds are not part of this". Advice: say if it is meant.',
      ),
    ).toBeVisible();
  });

  it('says nothing of a specification when one was used, or when the review did not say', async () => {
    start(page({ specification: 'used' }));
    expect(await screen.findByText('1 finding to decide')).toBeVisible();
    expect(screen.queryByText(/could not be tied to a slice with a specification/)).toBeNull();
  });

  it('shows tests changed to pass first, under "Tests changed", each with its file and line and asking to be told if it is not so', async () => {
    start({
      ...page({
        testsChanged: [
          {
            kind: 'skipped',
            file: 'src/claims/submit.test.ts',
            line: 4,
            text: 'Looks like a test was switched off because `it.skip` was added here: say if it is not so.',
          },
        ],
      }),
      route: {
        tier: 'low',
        taskKey: 'CLAIM-12',
        reviewer: null,
        reviewerMissing: false,
        lines: ['A person samples changes like this one.'],
      },
    });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Tests changed' });
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings[0]).toBe('Tests changed');
    const section = heading.closest('section') as HTMLElement;
    expect(within(section).getByText('src/claims/submit.test.ts:4')).toBeVisible();
    expect(
      within(section).getByText(/Looks like a test was switched off .*: say if it is not so\./),
    ).toBeVisible();
    expect(within(section).getByText(/Found by rule, with no model\./)).toBeVisible();
  });

  it('has no "Tests changed" section when none were', async () => {
    start(page());
    expect(await screen.findByText('1 finding to decide')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Tests changed' })).toBeNull();
  });

  it('keeps a medium or high finding the second check argued against among the findings, to decide, with the argument shown', async () => {
    start(
      page({
        findings: [finding({ check: 'argued-against', checkNote: 'A guard above covers it.' })],
      }),
    );
    expect(
      await screen.findByText(
        /A second check argued against this: A guard above covers it\. It is still a finding: you decide\./,
      ),
    ).toBeVisible();
    expect(screen.getByText('1 finding to decide')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Must fix' })).toBeVisible();
  });

  it("shows a model's view that a finding may have been so before the change as a note on the finding", async () => {
    start(
      page({
        findings: [finding({ beforeNote: 'The review thinks this may have been so before the change.' })],
      }),
    );
    expect(
      await screen.findByText('The review thinks this may have been so before the change.'),
    ).toBeVisible();
    expect(screen.getByText('1 finding to decide')).toBeVisible();
  });

  it('says the risk of each folded finding, and how many of a cut list are not shown', async () => {
    start(
      page({
        disproved: [
          {
            title: 'Wrong',
            risk: 'low',
            lens: 'correctness',
            file: 'a.ts',
            line: 2,
            reason: 'Guarded above.',
          },
        ],
        alreadyThere: [{ title: 'Old', file: 'a.ts', line: 9, body: 'b', saidBy: 'the review' }],
        testsChanged: [
          { kind: 'skipped', file: 'a.test.ts', line: 4, text: 'Looks like x: say if it is not so.' },
        ],
        rulesEdited: ['biome.json'],
        notShown: { disproved: 10, alreadyThere: 3, testsChanged: 31, rulesEdited: 2 },
      }),
    );
    const folded = (await screen.findByText('Raised and disproved (11)')).closest('details') as HTMLElement;
    expect(within(folded).getByText(/Low/)).toBeInTheDocument();
    expect(within(folded).getByText('And 10 more that are not listed here.')).toBeInTheDocument();
    const old = screen.getByText('Already there before this change (4)').closest('details') as HTMLElement;
    expect(within(old).getByText('And 3 more that are not listed here.')).toBeInTheDocument();
    expect(screen.getByText('And 31 more that are not listed here.')).toBeVisible();
    expect(screen.getByText('And 2 more that are not listed here.')).toBeVisible();
  });

  it('does not say the change was judged by the earlier rules where they could not be read', async () => {
    start(page({ rulesEdited: ['biome.json', '.rangefinder/review.md'], rulesUnread: ['biome.json'] }));
    expect(
      await screen.findByText(
        /The earlier version of biome\.json could not be read, so the change was not judged by it as it stood before the change\./,
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/The review judged the change by these files as they stood before it\./),
    ).toBeNull();
  });

  it('does not say it either where no model read the change', async () => {
    start(page({ modelPass: 'skipped', rulesEdited: ['biome.json'] }));
    expect(
      await screen.findByText(/No model read this change, so nothing was judged by these files:/),
    ).toBeVisible();
    expect(
      screen.queryByText(/The review judged the change by these files as they stood before it\./),
    ).toBeNull();
  });

  it('says which slice the change was checked against, and why, so that a wrong tie can be seen', async () => {
    start(
      page({
        specification: 'used',
        sliceTie:
          'Checked against CLAIM-1: the first slice the pull request names (in its title). If that is the wrong slice, run the review again and name the right one.',
      }),
    );
    expect(
      await screen.findByText(
        /Checked against CLAIM-1: the first slice the pull request names \(in its title\)\./,
      ),
    ).toBeVisible();
  });

  it('says of the edited rules exactly what the review recorded, where it recorded it', async () => {
    start(
      page({
        rulesEdited: ['.rangefinder/review.md'],
        rulesSaid:
          'The guidance files were read as they stand on the base branch now, which may not be how they stood when this change began.',
      }),
    );
    expect(
      await screen.findByText(/The guidance files were read as they stand on the base branch now/),
    ).toBeVisible();
    expect(
      screen.queryByText(/The review judged the change by these files as they stood before it\./),
    ).toBeNull();
  });

  it('says how many decisions on earlier versions are no longer kept', async () => {
    start(
      page({
        earlier: [
          {
            title: 'Gone',
            decision: { decision: 'comment', note: '', by: 'Ana', at: '2026-11-01T00:00:00.000Z' },
          },
        ],
        notShown: { earlier: 5 },
      }),
    );
    expect(await screen.findByText('And 5 more that are not listed here.')).toBeVisible();
  });
});
