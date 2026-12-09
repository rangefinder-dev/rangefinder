import { describe, expect, it } from 'vitest';
import {
  ReleaseBoardRowSchema,
  ReleaseDefectSchema,
  ReleaseResponseSchema,
  ReleaseSliceSchema,
} from './contract.js';
import { FlowMeasuresSchema, flowMeasures, historySince } from './flow.js';

// Saved output and an old client keep their old key names: the names are read, and the current
// ones are what comes out.

const NOW = Date.parse('2026-11-23T00:00:00.000Z');
const flow = () =>
  flowMeasures({
    defectsRead: true,
    history: [],
    since: historySince(new Date(NOW), 12),
    now: new Date(NOW),
    limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    countBy: 'slice',
  });

describe('a report saved before the stage change still parses', () => {
  it('reads cycleTime.buildToTeamDone as planningToTeamDone', () => {
    const now = flow();
    const { planningToTeamDone, ...rest } = now.cycleTime;
    const saved = JSON.parse(
      JSON.stringify({ ...now, cycleTime: { ...rest, buildToTeamDone: planningToTeamDone } }),
    );
    const read = FlowMeasuresSchema.parse(saved);
    expect(read.cycleTime.planningToTeamDone).toEqual(planningToTeamDone);
    expect('buildToTeamDone' in read.cycleTime).toBe(false);
  });

  it('still refuses a cycleTime with neither name, and one with a key nobody knows', () => {
    const now = flow();
    const { planningToTeamDone: _gone, ...rest } = now.cycleTime;
    expect(FlowMeasuresSchema.safeParse({ ...now, cycleTime: rest }).success).toBe(false);
    expect(FlowMeasuresSchema.safeParse({ ...now, cycleTime: { ...now.cycleTime, other: 1 } }).success).toBe(
      false,
    );
  });
});

describe('a release payload from before the stage change still parses', () => {
  const body = {
    slices: [],
    released: { withinDays: 14, notListed: 0 },
    comingNext: { inTesting: 0 },
    plans: { read: false, notRead: 0 },
    problems: [],
  };

  it('reads defectCounts.readyForRelease and inReleaseTesting as proved and deployed', () => {
    const read = ReleaseResponseSchema.parse({
      ...body,
      defectCounts: { readyForRelease: { count: 3, urgent: 1 }, inReleaseTesting: { count: 2, urgent: 0 } },
    });
    expect(read.defectCounts).toEqual({ proved: { count: 3, urgent: 1 }, deployed: { count: 2, urgent: 0 } });
  });

  it('the new keys, and none, are read as before', () => {
    expect(ReleaseResponseSchema.parse(body).defectCounts.proved.count).toBe(0);
    const read = ReleaseResponseSchema.parse({
      ...body,
      defectCounts: { proved: { count: 1, urgent: 0 }, deployed: { count: 4, urgent: 2 } },
    });
    expect(read.defectCounts.deployed.count).toBe(4);
  });

  it('reads the old row ids and stages as the new ones', () => {
    const row = (id: string) =>
      ReleaseBoardRowSchema.parse({ id, title: 'x', count: 0, keys: [], notListed: 0 }).id;
    expect(row('ready-for-release')).toBe('proved');
    expect(row('in-release-testing')).toBe('deployed');
    expect(row('deployed')).toBe('deployed');
    const slice = ReleaseSliceSchema.shape.stage;
    expect(slice.parse('ready-for-release')).toBe('proved');
    expect(slice.parse('in-release-testing')).toBe('deployed');
    expect(slice.parse('released')).toBe('released');
    const defect = ReleaseDefectSchema.shape.stage;
    expect(defect.parse('ready-for-release')).toBe('proved');
    expect(defect.parse('in-release-testing')).toBe('deployed');
    expect(defect.safeParse('released').success).toBe(false);
  });
});
