import { STAGES, type Stage } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { refineStage, StageLabelsSchema, stagesByLabel } from './stage-labels.js';

const setting = StageLabelsSchema.parse({
  proposed: 'rf-proposed',
  'being-sliced': 'rf-shaping',
  sliced: 'rf-sliced',
  committed: 'rf-committed',
  closed: 'rf-closed',
});

describe('a label refines the stage a status gives', () => {
  test('without the setting, or with labels that are no list, the stage is the status', () => {
    for (const stage of STAGES) {
      expect(refineStage(stage, ['rf-committed', 'rf-closed'], undefined)).toBe(stage);
      expect(refineStage(stage, 'rf-committed', setting)).toBe(stage);
      expect(refineStage(stage, [null, 7, {}], setting)).toBe(stage);
    }
  });

  test.each([
    ['backlog', ['rf-proposed'], 'proposed'],
    ['backlog', ['rf-shaping'], 'being-sliced'],
    ['backlog', ['rf-sliced'], 'sliced'],
    ['being-sliced', ['rf-sliced'], 'sliced'],
    ['sliced', ['rf-committed'], 'committed'],
    ['backlog', ['rf-committed'], 'committed'],
    ['backlog', ['rf-proposed', 'rf-committed', 'rf-shaping'], 'committed'],
    ['proposed', ['rf-committed'], 'committed'],
    ['being-sliced', ['rf-committed'], 'committed'],
    ['backlog', ['other', 'RF-Committed'], 'committed'],
    ['backlog', ['other'], 'backlog'],
  ] as const)('%s with %j is %s', (stage, labels, expected) => {
    expect(refineStage(stage, labels, setting)).toBe(expected);
  });

  test('a label never moves anything backwards', () => {
    expect(refineStage('committed', ['rf-proposed'], setting)).toBe('committed');
    expect(refineStage('being-sliced', ['rf-proposed'], setting)).toBe('being-sliced');
    expect(refineStage('sliced', ['rf-shaping'], setting)).toBe('sliced');
    expect(refineStage('closed', ['rf-committed'], setting)).toBe('closed');
  });

  test('released with the closed label is closed; nothing else becomes closed', () => {
    expect(refineStage('released', ['rf-closed'], setting)).toBe('closed');
    for (const stage of STAGES.filter((s) => s !== 'released' && s !== 'closed')) {
      expect(refineStage(stage, ['rf-closed'], setting)).toBe(stage);
    }
  });

  test('work at ready or beyond is never moved by an upstream label', () => {
    const labels = ['rf-proposed', 'rf-shaping', 'rf-committed'];
    const from: Stage[] = STAGES.filter((s) => STAGES.indexOf(s) >= STAGES.indexOf('ready'));
    for (const stage of from) expect(refineStage(stage, labels, setting)).toBe(stage);
  });

  test('only the stages given a label are refined to', () => {
    const one = StageLabelsSchema.parse({ committed: 'rf-committed' });
    expect(refineStage('backlog', ['rf-proposed', 'rf-closed'], one)).toBe('backlog');
    expect(refineStage('released', ['rf-closed'], one)).toBe('released');
    expect(stagesByLabel(one)).toEqual(['committed']);
    expect(stagesByLabel(undefined)).toEqual([]);
  });
});

describe('tracker.stageLabels in the config', () => {
  const base = {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { Backlog: 'backlog' },
  };
  const parse = (stageLabels: unknown) => JiraTrackerConfigSchema.safeParse({ ...base, stageLabels });

  test('absent by default; any of the four stages may be given a label', () => {
    expect(JiraTrackerConfigSchema.parse(base).stageLabels).toBeUndefined();
    expect(parse({}).success).toBe(true);
    expect(parse({ committed: 'committed' }).data?.stageLabels).toEqual({ committed: 'committed' });
    expect(parse(setting).success).toBe(true);
    expect(parse({ sliced: 'rf-sliced' }).data?.stageLabels).toEqual({ sliced: 'rf-sliced' });
  });

  test('no other stage, and no unknown setting, can be given a label', () => {
    expect(parse({ ready: 'x' }).success).toBe(false);
    expect(parse({ 'in-build': 'x' }).success).toBe(false);
    expect(parse({ released: 'x' }).success).toBe(false);
    expect(parse({ backlog: 'x' }).success).toBe(false);
  });

  test('a label is one word within the bounds of every other label setting', () => {
    expect(parse({ committed: '' }).success).toBe(false);
    expect(parse({ committed: 'two words' }).success).toBe(false);
    expect(parse({ committed: 'a\u0000b' }).success).toBe(false);
    expect(parse({ committed: 'x'.repeat(256) }).success).toBe(false);
    expect(parse({ committed: 'x'.repeat(255) }).success).toBe(true);
    expect(parse({ committed: 7 }).success).toBe(false);
  });

  test('one label cannot name two stages, whatever its letter case, and the label is not echoed', () => {
    const result = parse({ proposed: 'Dupe', committed: 'dupe' });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('upe');
  });

  test('the error for one label on two stages names the stage as the person wrote it', () => {
    const issues = (stageLabels: unknown) =>
      parse(stageLabels).error?.issues.map((issue) => [issue.path.at(-1), issue.message]);
    const SAME = (stage: string) =>
      `the same label is also given for ${stage}: a label names one stage (labels ignore letter case)`;
    expect(issues({ 'being-shaped': 'same', committed: 'Same' })).toEqual([
      ['committed', SAME('being-shaped')],
    ]);
    expect(issues({ proposed: 'same', 'being-shaped': 'Same' })).toEqual([
      ['being-shaped', SAME('proposed')],
    ]);
    // Written the old way, it is named the old way.
    expect(issues({ 'being-sliced': 'same', committed: 'Same' })).toEqual([
      ['committed', SAME('being-sliced')],
    ]);
    expect(issues({ proposed: 'same', 'being-sliced': 'Same' })).toEqual([
      ['being-sliced', SAME('proposed')],
    ]);
  });

  test('a blocked stage must not be closed either', () => {
    expect(JiraTrackerConfigSchema.safeParse({ ...base, blockedStage: 'closed' }).success).toBe(false);
    expect(JiraTrackerConfigSchema.safeParse({ ...base, blockedStage: 'committed' }).success).toBe(true);
  });

  test('the stage is written being-shaped in the file; the spelling from before the rename is still read', () => {
    const old = { ...base, statusMap: { Backlog: 'backlog', Shaping: 'being-sliced' } };
    const now = { ...base, statusMap: { Backlog: 'backlog', Shaping: 'being-shaped' } };
    expect(JiraTrackerConfigSchema.parse(now).statusMap).toEqual(
      JiraTrackerConfigSchema.parse(old).statusMap,
    );
    expect(JiraTrackerConfigSchema.parse(now).statusMap.Shaping).toBe('being-sliced');
    expect(JiraTrackerConfigSchema.parse({ ...base, blockedStage: 'being-shaped' }).blockedStage).toBe(
      'being-sliced',
    );
    expect(parse({ 'being-shaped': 'rf-shaping' }).data?.stageLabels).toEqual({
      'being-sliced': 'rf-shaping',
    });
    expect(parse({ 'being-sliced': 'rf-shaping' }).data?.stageLabels).toEqual({
      'being-sliced': 'rf-shaping',
    });
    // Both spellings at once would leave which label counts to chance.
    const both = parse({ 'being-shaped': 'a', 'being-sliced': 'b' });
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.message).toBe(
      'is the same stage as being-sliced, the spelling from before the rename: give one of them',
    );
    // A label for two stages is still refused when one is given by the new spelling.
    expect(parse({ 'being-shaped': 'same', committed: 'Same' }).success).toBe(false);
  });
});

describe('selected is how the stage is written; the earlier spellings still read', () => {
  const base = {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { Backlog: 'backlog' },
  };
  const parse = (stageLabels: unknown) => JiraTrackerConfigSchema.safeParse({ ...base, stageLabels });

  test('selected is held as the stage it always was, as is every earlier spelling', () => {
    for (const spelling of ['selected', 'being-shaped', 'being-sliced']) {
      expect(parse({ [spelling]: 'rf-sel' }).data?.stageLabels).toEqual({ 'being-sliced': 'rf-sel' });
    }
    const status = (name: string) =>
      JiraTrackerConfigSchema.parse({ ...base, statusMap: { Backlog: 'backlog', Sel: name } }).statusMap.Sel;
    for (const name of ['selected', 'being-shaped', 'being-sliced'])
      expect(status(name)).toBe('being-sliced');
    expect(status('sliced')).toBe('sliced');
  });

  test('two spellings of the one stage are refused, and a clash is said as the person wrote it', () => {
    expect(parse({ selected: 'a', 'being-sliced': 'b' }).success).toBe(false);
    expect(parse({ selected: 'a', 'being-shaped': 'b' }).success).toBe(false);
    const clash = parse({ selected: 'same', sliced: 'Same' }).error?.issues.map((i) => [
      i.path.at(-1),
      i.message,
    ]);
    expect(clash).toEqual([
      [
        'sliced',
        'the same label is also given for selected: a label names one stage (labels ignore letter case)',
      ],
    ]);
  });
});
