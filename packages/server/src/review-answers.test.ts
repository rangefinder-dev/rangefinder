import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

// Every finding gets an answer: a fix, or a decline with a reason a person can see.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/reviews/insurer/claims-service/42';

const one = (risk: string, title: string) => ({
  risk,
  layer: 2,
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line: 3,
  title,
  body: `${title} happens. src/claims/submit.ts:3`,
  action: 'Look at it.',
});
let findings = [one('high', 'A high one'), one('low', 'A low one')];

function setup() {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  const agent: AgentRuntime = {
    run: async ({ prompt }) => ({
      text: JSON.stringify({ marker: prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none', findings }),
    }),
  };
  deps.agent = agent;
  deps.config.review.disprove.enabled = false;
  const app = createApp(deps, { logError: () => undefined });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const page = async (res: Response) => ReviewPageResponseSchema.parse(await res.json());
  return { post, page, get: async () => page(await app.request(BASE)) };
}

test('keeping a finding as a comment needs a reason, as dismissing does, and a reason of nothing that can be seen is no reason', async () => {
  findings = [one('high', 'A high one'), one('low', 'A low one')];
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';
  for (const decision of ['comment', 'dismissed']) {
    for (const note of ['', '   ', '​​', '⁠']) {
      const refused = await post(`${BASE}/decisions`, { fingerprint, decision, note });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: 'reason_needed' });
    }
  }
  // Nothing was written by the refusals.
  expect((await page(await post(`${BASE}/run`, { model: false }))).review?.findings[0]?.decision).toBeNull();
});

test('a decline with a reason is kept with its reason, and a must fix or an undo needs none', async () => {
  findings = [one('high', 'A high one'), one('low', 'A low one')];
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const [high, low] = ran.review?.findings ?? [];
  const kept = await page(
    await post(`${BASE}/decisions`, {
      fingerprint: low?.fingerprint,
      decision: 'comment',
      note: 'A follow-up slice has it.',
    }),
  );
  expect(kept.review?.findings.find((f) => f.id === low?.id)?.decision).toMatchObject({
    decision: 'comment',
    note: 'A follow-up slice has it.',
  });
  const fixed = await page(
    await post(`${BASE}/decisions`, { fingerprint: high?.fingerprint, decision: 'must-fix', note: '' }),
  );
  expect(fixed.review?.findings.find((f) => f.id === high?.id)?.decision?.decision).toBe('must-fix');
  const undone = await page(
    await post(`${BASE}/decisions`, { fingerprint: low?.fingerprint, decision: null, note: '' }),
  );
  expect(undone.review?.findings.find((f) => f.id === low?.id)?.decision).toBeNull();
});

test('a declined finding stays answered and visible, and is still there in the next run; a model never removes it from view', async () => {
  findings = [one('high', 'A high one'), one('low', 'A low one')];
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const low = ran.review?.findings.find((f) => f.risk === 'low');
  await post(`${BASE}/decisions`, {
    fingerprint: low?.fingerprint,
    decision: 'dismissed',
    note: 'Not real.',
  });

  // The model reports it again: it is the same finding, still answered, and still on the page.
  const again = await page(await post(`${BASE}/run`, { model: true }));
  const same = again.review?.findings.find((f) => f.title === 'A low one');
  expect(same?.decision).toMatchObject({ decision: 'dismissed', note: 'Not real.' });

  // The model no longer reports it: the answer is not lost, it is listed as decided on an earlier version.
  findings = [one('high', 'A high one')];
  const gone = await page(await post(`${BASE}/run`, { model: true }));
  expect(gone.review?.findings.map((f) => f.title)).toEqual(['A high one']);
  expect(gone.review?.earlier).toEqual([
    { title: 'A low one', decision: expect.objectContaining({ decision: 'dismissed', note: 'Not real.' }) },
  ]);
  // And the merge conditions count what is still not answered, at every risk level.
  expect(gone.mergeConditions.find((c) => c.id === 'findings-answered')?.answer).toBe('no');
});

test('the merge condition counts a low finding nobody has answered', async () => {
  findings = [one('low', 'Only a low one')];
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  expect(ran.review?.findings).toHaveLength(1);
  expect(ran.mergeConditions.find((c) => c.id === 'findings-answered')?.evidence).toContain('1 of 1');
});
