import type { User } from '@rangefinder-dev/core';
import { type AgentDispatch, dispatchFailureOf } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

export interface DispatchUnderTest {
  dispatch: AgentDispatch;
  /** The person who owns the space in cloud-agents approves its newest draft there. Rangefinder cannot. */
  approvePlanAsCloudOwner(spaceId: string): Promise<void>;
  /** They move the space to done. */
  closeSpaceAsCloudOwner(spaceId: string): Promise<void>;
  /** The planner session records `text` as its plan draft. */
  plannerRecords(sessionId: string, text: string): Promise<void>;
}

const ACTOR: User = { id: 'person-1', name: 'A Person', email: 'person@example.com' };
const REPO = { repoUrl: 'https://github.com/acme/web', branch: 'rf/CLAIM-12-add-login' };

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    return dispatchFailureOf(error)?.code;
  }
  return undefined;
}

/**
 * The behaviour every AgentDispatch must have for cloud spaces, worked out from the rules read in
 * cloud-agents' source (never run against a live server): a space is made `planning`; a plan is
 * only ever a draft from here; while the space is `planning` it takes a `planner` session and refuses a
 * task; it leaves `planning` only when its owner approves there; and a planner's result is read as text.
 */
export function agentDispatchSpacesContract(name: string, make: () => Promise<DispatchUnderTest>): void {
  describe(`AgentDispatch spaces contract: ${name}`, () => {
    test('a space is made in planning, and reads as planning with no plan', async () => {
      const { dispatch } = await make();
      const made = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      expect(made.status).toBe('planning');
      const read = await dispatch.readSpace(made.spaceId);
      expect(read.status).toBe('planning');
      expect(read.plan).toEqual({ approvedVersion: null, latestVersion: null, latestStatus: null });
    });

    test('a plan is saved as a draft, version by version, and is never approved by being saved', async () => {
      const { dispatch } = await make();
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      expect((await dispatch.saveSpacePlanDraft(spaceId, '# Plan\nFirst', ACTOR)).version).toBe('1');
      expect((await dispatch.saveSpacePlanDraft(spaceId, '# Plan\nSecond', ACTOR)).version).toBe('2');
      const read = await dispatch.readSpace(spaceId);
      expect(read.status).toBe('planning');
      expect(read.plan.approvedVersion).toBeNull();
      expect(read.plan.latestVersion).toBe('2');
      expect(read.plan.latestStatus).toBe('draft');
    });

    test('a blank plan is refused as it was made, and saves nothing', async () => {
      const { dispatch } = await make();
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      expect(await codeOf(() => dispatch.saveSpacePlanDraft(spaceId, '   ', ACTOR))).toBe('refused');
      expect((await dispatch.readSpace(spaceId)).plan.latestVersion).toBeNull();
    });

    test('while the space is planning a task session is refused, plan_not_approved, and a planner session is taken', async () => {
      const { dispatch } = await make();
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      expect(
        await codeOf(() => dispatch.createSession({ ...REPO, space: { spaceId, area: 'acme-web' } }, ACTOR)),
      ).toBe('plan_not_approved');
      const planner = await dispatch.createSession(
        { ...REPO, branch: 'rf/CLAIM-12-plan-draft', space: { spaceId, area: 'planner' } },
        ACTOR,
      );
      expect(planner.sessionId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    });

    test('only the owner approving in cloud-agents opens the space, and then a task session is taken', async () => {
      const held = await make();
      const { dispatch } = held;
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      await dispatch.saveSpacePlanDraft(spaceId, '# Plan', ACTOR);
      // Nothing on the port approves, whatever is done with it.
      expect((await dispatch.readSpace(spaceId)).status).toBe('planning');
      await held.approvePlanAsCloudOwner(spaceId);
      const read = await dispatch.readSpace(spaceId);
      expect(read.status).toBe('active');
      expect(read.plan.approvedVersion).toBe('1');
      const task = await dispatch.createSession({ ...REPO, space: { spaceId, area: 'acme-web' } }, ACTOR);
      expect((await dispatch.sendMessage(task.sessionId, 'the pack', ACTOR)).confirmed).toBe(true);
      const summary = await dispatch.readSummary(task.sessionId);
      expect(summary.sessionId).toBe(task.sessionId);
      expect(summary.run.running).toBe(true);
    });

    test('a done space takes no new session, and a space that is not there is not found', async () => {
      const held = await make();
      const { dispatch } = held;
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      await dispatch.saveSpacePlanDraft(spaceId, '# Plan', ACTOR);
      await held.approvePlanAsCloudOwner(spaceId);
      await held.closeSpaceAsCloudOwner(spaceId);
      expect(
        await codeOf(() => dispatch.createSession({ ...REPO, space: { spaceId, area: 'acme-web' } }, ACTOR)),
      ).toBe('space_closed');
      expect(await codeOf(() => dispatch.readSpace('no-such-space'))).toBe('space_not_found');
      expect(
        await codeOf(() =>
          dispatch.createSession({ ...REPO, space: { spaceId: 'no-such-space', area: 'planner' } }, ACTOR),
        ),
      ).toBe('space_not_found');
    });

    test('a session without a space is as it was, and works in a planning space\u2019s absence', async () => {
      const { dispatch } = await make();
      const plain = await dispatch.createSession(REPO, ACTOR);
      expect((await dispatch.sendMessage(plain.sessionId, 'pack', ACTOR)).confirmed).toBe(true);
      expect((await dispatch.readSummary(plain.sessionId)).sessionId).toBe(plain.sessionId);
    });

    test('a planner result is null until it is recorded, then read as text, cut at the limit', async () => {
      const held = await make();
      const { dispatch } = held;
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      const planner = await dispatch.createSession(
        { ...REPO, branch: 'rf/CLAIM-12-plan-draft', space: { spaceId, area: 'planner' } },
        ACTOR,
      );
      expect((await dispatch.readPlannerResult(planner.sessionId, 1000)).text).toBeNull();
      await held.plannerRecords(planner.sessionId, '{"version":1,"sliceKey":"CLAIM-12"}');
      expect((await dispatch.readPlannerResult(planner.sessionId, 1000)).text).toBe(
        '{"version":1,"sliceKey":"CLAIM-12"}',
      );
      expect((await dispatch.readPlannerResult(planner.sessionId, 10)).text).toBe('{"version"');
    });

    test('the space has an address a person can open, with the id in it and no token', async () => {
      const { dispatch } = await make();
      const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
      const url = dispatch.spaceUrl(spaceId);
      expect(url).not.toBeNull();
      expect(url).toContain(spaceId);
      expect(url).not.toMatch(/rf_|@|\?/);
    });

    test('the port has no way to approve, decide, add a member, change a status, push, open a pull request or merge', async () => {
      const { dispatch } = await make();
      const names = new Set(
        [...Object.getOwnPropertyNames(Object.getPrototypeOf(dispatch)), ...Object.keys(dispatch)].filter(
          (one) => !one.startsWith('#'),
        ),
      );
      for (const forbidden of [
        'approvePlan',
        'approveSpacePlan',
        'decideProposal',
        'addMember',
        'removeMember',
        'setSpaceStatus',
        'push',
        'pushBranch',
        'openPullRequest',
        'merge',
        'moveTicket',
      ]) {
        expect(names.has(forbidden), forbidden).toBe(false);
      }
    });
  });
}
