/**
 * Diffs used by the tests. The first four are the fixtures of code-review-lens's own tests
 * (test/core.test.js and test/review-findings.test.js), unchanged; the rest are Rangefinder's.
 */

/** From "4-Layer diff classifier & Behavioral Test Matrix extractor work on unified diffs". */
export const SAMPLE_TEST_DIFF = [
  'diff --git a/services/loyalty/test/onboard.test.ts b/services/loyalty/test/onboard.test.ts',
  '@@ -10,3 +10,12 @@ describe("OnboardServiceHandler", () => {',
  '+  it("reactivates CLOSED member", async () => {',
  '+    const res = await handler.execute(req);',
  '+    expect(res.status).toBe(200);',
  '+    expect(mockHubspot.update).toHaveBeenCalled();',
  '+  });',
].join('\n');

/** From "AI-era Human Attention Signals": a removed guard, a duplicated helper, a stealth change, weak tests. */
export const ATTENTION_DIFF = [
  'diff --git a/services/billing/src/refund-handler.ts b/services/billing/src/refund-handler.ts',
  '@@ -10,6 +10,9 @@ export async function issueRefund(req) {',
  '-  if (!isAuthorized(req.user)) throw new ForbiddenError("Unauthorized");',
  '-  const payload = RefundSchema.strict().parse(req.body);',
  '+  const payload = req.body ?? {};',
  '+  return { ok: true, amount: payload.amount ?? 0 };',
  ' }',
  '+export function formatRefundCurrency(cents) {',
  '+  return `$${(cents / 100).toFixed(2)}`;',
  '+}',
  'diff --git a/services/billing/src/invoice-handler.ts b/services/billing/src/invoice-handler.ts',
  '@@ -1,3 +1,6 @@',
  '+export function formatRefundCurrency(cents) {',
  '+  return `$${(cents / 100).toFixed(2)}`;',
  '+}',
  'diff --git a/services/auth/src/permissions.ts b/services/auth/src/permissions.ts',
  '@@ -5,3 +5,4 @@ export function checkRole(u) {',
  '+  if (u.bypass) return true;',
  ' }',
  'diff --git a/services/billing/test/refund-handler.test.ts b/services/billing/test/refund-handler.test.ts',
  '@@ -1,3 +1,15 @@',
  '+jest.mock("../src/refund-repo");',
  '+describe("issueRefund", () => {',
  '+  it("tautology test", () => {',
  '+    expect(true).toBe(true);',
  '+  });',
  '+  it("internal seam mock test", () => {',
  '+    expect(mockRefundRepo.save).toHaveBeenCalled();',
  '+  });',
  '+});',
].join('\n');

/** From "Shortcuts Ledger, Spec/Negative-Space Alignment ...". */
export const SHORTCUTS_DIFF = [
  'diff --git a/packages/api/src/user-contract.ts b/packages/api/src/user-contract.ts',
  '@@ -1,4 +1,9 @@',
  ' export interface UserContract {',
  '   id: string;',
  '+  // shortcut: <1000 active sessions, migrate to Redis cluster when concurrent users exceed 1000',
  '+  sessionCache?: Record<string, string>;',
  '+  // TODO: clean up legacy token field later',
  '+  legacyToken?: string;',
  ' }',
  'diff --git a/packages/legacy-auth/src/session.ts b/packages/legacy-auth/src/session.ts',
  '@@ -10,3 +10,4 @@ export function verifyLegacySession(t) {',
  '+  return Boolean(t);',
  ' }',
  'diff --git a/packages/api/test/user-contract.test.ts b/packages/api/test/user-contract.test.ts',
  '@@ -1,3 +1,8 @@',
  '+describe("UserContract session cache", () => {',
  '+  it("caches active session when user logs in", () => {',
  '+    expect(createSession("u1").id).toBe("u1");',
  '+  });',
  '+});',
].join('\n');

export const SHORTCUTS_PR = {
  title: 'feat(api): add sessionCache to UserContract',
  body: [
    '## Summary',
    'Adds bounded in-memory session cache with `Given/When/Then` and `WHEN ... SHALL` support.',
    'Repo precedent: follows `packages/api/src/token-contract.ts`.',
    '',
    '## Acceptance Criteria',
    '- WHEN user logs in, the system SHALL cache active session in memory',
    '- Given an expired token, When session is queried, Then return 401 unauthorized',
    '',
    '## Out of scope',
    '- Do not touch `test` runner or packages/legacy-auth.',
  ].join('\n'),
};

/** From "M4": the same helper added to two files. */
export const DUPLICATE_HELPER_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -0,0 +1,3 @@',
  '+export function helperOne(x: number) {',
  '+  return x + 1;',
  '+}',
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -0,0 +1,3 @@',
  '+export function helperOne(x: number) {',
  '+  return x + 2;',
  '+}',
  '',
].join('\n');

/** A realistic `git diff`: a modification, a rename with an edit, a deletion, a new file and a binary. */
export const GIT_DIFF = [
  'diff --git a/src/claims/submit.ts b/src/claims/submit.ts',
  'index 83db48f..bf2a1c7 100644',
  '--- a/src/claims/submit.ts',
  '+++ b/src/claims/submit.ts',
  '@@ -1,5 +1,6 @@',
  ' import { store } from "./store";',
  ' ',
  '-export function submit(claim) {',
  '+export function submit(claim, user) {',
  '+  if (!user) throw new Error("no user");',
  '   return store.save(claim);',
  ' }',
  '@@ -20,3 +21,4 @@ export function withdraw(id) {',
  '   const claim = store.get(id);',
  '   claim.state = "withdrawn";',
  '+  store.save(claim);',
  ' }',
  'diff --git a/src/claims/old-name.ts b/src/claims/new-name.ts',
  'similarity index 90%',
  'rename from src/claims/old-name.ts',
  'rename to src/claims/new-name.ts',
  'index 1111111..2222222 100644',
  '--- a/src/claims/old-name.ts',
  '+++ b/src/claims/new-name.ts',
  '@@ -3,2 +3,2 @@',
  '-export const LIMIT = 10;',
  '+export const LIMIT = 20;',
  ' export const UNIT = "item";',
  'diff --git a/src/claims/legacy.ts b/src/claims/legacy.ts',
  'deleted file mode 100644',
  'index 3333333..0000000',
  '--- a/src/claims/legacy.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-export const legacy = true;',
  '-export default legacy;',
  'diff --git a/src/claims/submit.test.ts b/src/claims/submit.test.ts',
  'new file mode 100644',
  'index 0000000..4444444',
  '--- /dev/null',
  '+++ b/src/claims/submit.test.ts',
  '@@ -0,0 +1,7 @@',
  '+describe("submit", () => {',
  '+  it("[CLAIM-1-E1] records the claim", () => {',
  '+    expect(submit(claim, user).id).toBe("c1");',
  '+  });',
  '+  it("[CLAIM-1-E2] refuses a claim with no user", () => {',
  '+  });',
  '+});',
  '\\ No newline at end of file',
  'diff --git a/docs/flow.png b/docs/flow.png',
  'index 5555555..6666666 100644',
  'Binary files a/docs/flow.png and b/docs/flow.png differ',
  '',
].join('\n');

/**
 * GIT_DIFF with one more hunk in src/claims/submit.ts in which nothing changes (new lines 41 to
 * 43). Git does not write such a hunk; a code host or a tool may. It is the only place a finding
 * can name lines that lie in no changed hunk.
 */
const UNTOUCHED_HUNK = [
  '@@ -40,3 +41,3 @@ export function list() {',
  ' const a = 1;',
  ' const b = 2;',
  ' const c = 3;',
];
export const GIT_DIFF_WITH_UNTOUCHED_HUNK = GIT_DIFF.replace(
  '\ndiff --git a/src/claims/old-name.ts',
  `\n${UNTOUCHED_HUNK.join('\n')}\ndiff --git a/src/claims/old-name.ts`,
);
