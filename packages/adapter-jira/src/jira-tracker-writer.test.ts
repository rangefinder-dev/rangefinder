import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { MAX_NOTE_CHARS, PortUnavailableError } from '@rangefinder-dev/ports';
import { CONTRACT_ACTOR as ACTOR, trackerWriterContract } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { adfToText } from './adf.js';
import { JiraConfigError, JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import {
  type FakeJira,
  fakeJira,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);

const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    writes: { enabled: true },
    ...overrides,
  });

const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const seed = () => singleProjectSeed(sampleData());
/** "Claim for one item with a photo of the receipt", with four tasks, as the single project holds it. */
const SLICE = 'CLAIM-1';

/** What a reader of the ticket sees of each comment: the words, and the marker taken from the last line. */
function notesOf(jira: FakeJira, key: string) {
  return jira.comments(key).map((comment) => {
    const lines = adfToText(comment.body).split('\n');
    const marker = (lines.pop() ?? '').replace(/^rangefinder:/, '');
    // Our own notes say who they were recorded for on the line above the marker; other people's do not.
    const by = lines.at(-1)?.match(/^Recorded by Rangefinder on behalf of (.*)\.$/)?.[1] ?? null;
    if (by !== null) lines.pop();
    return { marker, text: lines.join('\n').trimEnd(), by };
  });
}

function make(options: Parameters<typeof fakeJira>[1] = {}, overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(seed(), options);
  const inits: RequestInit[] = [];
  const spy: typeof fetch = (input, init) => {
    inits.push(init ?? {});
    return jira.fetch(input, init);
  };
  const writer = new JiraTrackerWriter(config(overrides), credentials, { fetch: spy });
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch });
  return { jira, writer, tracker, inits };
}

const task = (ref: string, over: Record<string, unknown> = {}) => ({
  ref,
  title: `Task ${ref}`,
  description: `What ${ref} changes.`,
  repo: null as string | null,
  ...over,
});

// The same behaviour as the in-memory writer, through Jira's API shape and with paging forced.
trackerWriterContract(
  'JiraTrackerWriter (fake Jira, page size 2)',
  async (given: TrackerSeed) => {
    const jira = fakeJira(given, { pageSize: 2 });
    return {
      writer: new JiraTrackerWriter(config(), credentials, { fetch: jira.fetch }),
      tracker: new JiraTracker(config(), credentials, { fetch: jira.fetch }),
      notes: async (sliceKey) => notesOf(jira, sliceKey),
      taskDescription: async (taskKey) => adfToText(jira.issue(taskKey)?.fields.description),
      failNext: () => jira.failNext(503),
      foreignSliceKey: 'OTHER-1',
    };
  },
  seed(),
);

describe('switching writes on', () => {
  test('writes are off unless the config says otherwise, and unknown settings are refused', () => {
    const { writes: _, ...rest } = { writes: 0, ...JSON.parse(JSON.stringify(configInput())) };
    expect(JiraTrackerConfigSchema.parse(rest).writes).toEqual({ enabled: false });
    expect(JiraTrackerConfigSchema.parse({ ...rest, writes: {} }).writes).toEqual({ enabled: false });
    expect(JiraTrackerConfigSchema.safeParse({ ...rest, writes: { enabled: 'yes' } }).success).toBe(false);
    expect(
      JiraTrackerConfigSchema.safeParse({ ...rest, writes: { enabled: true, moveTickets: true } }).success,
    ).toBe(false);
  });

  test('the writer cannot be built while writes are off, and the error names the setting', () => {
    for (const writes of [undefined, {}, { enabled: false }]) {
      const build = () =>
        new JiraTrackerWriter(config({ writes }), credentials, { fetch: fakeJira(seed()).fetch });
      expect(build).toThrow(JiraConfigError);
      expect(build).toThrow(/tracker\.writes\.enabled/);
      expect(build).not.toThrow(/tok-secret|bot@example\.com/);
    }
  });

  test('a repo label prefix that Jira could not store as a label is refused when writes are on', () => {
    expect(() => new JiraTrackerWriter(config({ repoLabelPrefix: 'repo ' }), credentials)).toThrow(
      /tracker\.repoLabelPrefix/,
    );
  });
});

function configInput() {
  return {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
  };
}

describe('what it may ask of Jira', () => {
  const ALLOWED = [
    /^GET \/rest\/api\/3\/issue\/CLAIM-\d+\?fields=issuetype$/,
    // The slice with its own list of sub-tasks, and a sub-task search has not shown yet.
    /^GET \/rest\/api\/3\/issue\/CLAIM-\d+\?fields=issuetype,subtasks$/,
    /^GET \/rest\/api\/3\/issue\/CLAIM-\d+\?fields=labels$/,
    /^GET \/rest\/api\/3\/issue\/CLAIM-\d+\/comment\?startAt=\d+&maxResults=100&orderBy=created$/,
    /^POST \/rest\/api\/3\/issue\/CLAIM-\d+\/comment$/,
    /^PUT \/rest\/api\/3\/issue\/CLAIM-\d+\/comment\/\d+$/,
    /^POST \/rest\/api\/3\/search\/jql$/,
    /^POST \/rest\/api\/3\/issue$/,
    /^GET \/rest\/api\/3\/myself$/,
  ];

  test('across every kind of write, only the listed methods and addresses are ever requested', async () => {
    const { jira, writer, inits } = make();
    // Every path: add, replace, create, find existing, not found, another project, refused input, an outage.
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'one' });
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'two' });
    await writer.createTasks(SLICE, [task('T1', { repo: 'insurer/claims-service' }), task('T2')], ACTOR);
    await writer.createTasks(SLICE, [task('T1'), task('T2'), task('T3')], ACTOR);
    await writer.upsertNote('CLAIM-99999', { actor: ACTOR, marker: 'plan-check', text: 'x' });
    await writer.createTasks('CLAIM-99999', [task('T1')], ACTOR);
    await writer.upsertNote('OTHER-1', { actor: ACTOR, marker: 'plan-check', text: 'x' });
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'bad marker', text: 'x' }).catch(() => undefined);
    jira.failNext(500);
    await writer.createTasks(SLICE, [task('T4')], ACTOR).catch(() => undefined);

    const asked = jira.calls.map((call) => `${call.method} ${call.path}`);
    expect(asked.length).toBeGreaterThan(10);
    for (const request of asked) expect(ALLOWED.some((pattern) => pattern.test(request))).toBe(true);
    // Each allowed request was in fact exercised, so the list above is not wider than what is used.
    for (const pattern of ALLOWED) expect(asked.some((request) => pattern.test(request))).toBe(true);

    expect(asked.filter((request) => /^(DELETE|PATCH)/.test(request))).toEqual([]);
    expect(
      asked.filter((request) => /transition|assign|watch|worklog|attach|bulk|\/user/i.test(request)),
    ).toEqual([]);
    // No issue is ever edited: the only PUT is to a comment.
    expect(asked.filter((r) => r.startsWith('PUT') && !/\/comment\/\d+$/.test(r))).toEqual([]);
    for (const init of inits) {
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get('authorization')).toBe(
        `Basic ${Buffer.from('bot@example.com:tok-secret').toString('base64')}`,
      );
    }
  });

  test('a new issue is sent with exactly the six fields, and never a status, an assignee or a transition', async () => {
    const { jira, writer } = make();
    await writer.createTasks(SLICE, [task('T1', { repo: 'insurer/claims-service' })], ACTOR);
    const create = jira.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    expect(Object.keys(create?.body)).toEqual(['fields']);
    expect(create?.body.fields).toEqual({
      project: { key: 'CLAIM' },
      parent: { key: SLICE },
      issuetype: { name: 'Sub-task' },
      summary: 'Task T1',
      description: {
        type: 'doc',
        version: 1,
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'What T1 changes.' }] },
          { type: 'paragraph', content: [] },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Created by Rangefinder on behalf of Priya Shah.' }],
          },
        ],
      },
      labels: ['rf-task-T1', 'repo:insurer/claims-service'],
    });
  });

  test('a comment is sent with a body and nothing else', async () => {
    const { jira, writer } = make();
    await writer.upsertNote(SLICE, {
      actor: ACTOR,
      marker: 'plan-check',
      text: 'Plan abc123\n\nNo findings.',
    });
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'again' });
    const writes = jira.calls.filter((call) => /\/comment(\/\d+)?$/.test(call.path) && call.method !== 'GET');
    expect(writes.map((call) => call.method)).toEqual(['POST', 'PUT']);
    for (const call of writes) expect(Object.keys(call.body)).toEqual(['body']);
    expect(writes[0]?.body.body.content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: 'Plan abc123' }] },
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [{ type: 'text', text: 'No findings.' }] },
      { type: 'paragraph', content: [] },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Recorded by Rangefinder on behalf of Priya Shah.' }],
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'rangefinder:plan-check' }] },
    ]);
  });

  test('the configured task type and repo label prefix are used', async () => {
    const { jira, writer } = make({}, { issueTypes: { task: 'Technical Task' }, repoLabelPrefix: 'code=' });
    await writer.createTasks(SLICE, [task('T1', { repo: 'insurer/ios-app' })], ACTOR);
    const fields = jira.calls.at(-1)?.body.fields;
    expect(fields.issuetype).toEqual({ name: 'Technical Task' });
    expect(fields.labels).toEqual(['rf-task-T1', 'code=insurer/ios-app']);
  });

  test('a task with a risk tier carries it as a label, and a task with none carries no such label', async () => {
    const { jira, writer } = make();
    await writer.createTasks(
      SLICE,
      [task('T1', { risk: 'high' }), task('T2', { risk: 'medium' }), task('T3')],
      ACTOR,
    );
    const labels = jira.calls
      .filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue')
      .map((call) => call.body.fields.labels as string[]);
    expect(labels.map((held) => held.filter((label) => label.startsWith('risk-')))).toEqual([
      ['risk-high'],
      ['risk-medium'],
      [],
    ]);
  });

  test('a task with nothing to describe still says who it was created for, and nothing more', async () => {
    const { jira, writer } = make();
    await writer.createTasks(SLICE, [task('T1', { description: ' \n ' })], ACTOR);
    expect(adfToText(jira.calls.at(-1)?.body.fields.description)).toBe(
      'Created by Rangefinder on behalf of Priya Shah.',
    );
  });

  test('the note says where a person can open it', async () => {
    const { jira, writer } = make();
    const result = await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'x' });
    const id = jira.comments(SLICE)[0]?.id;
    expect(result?.url).toBe(`https://example.atlassian.net/browse/CLAIM-1?focusedCommentId=${id}`);
  });
});

describe('keys', () => {
  test.each([
    'OTHER-1',
    'CLAIMS-1',
    'CLAIM-1/../../OTHER-1',
    'CLAIM-1?x=1',
    '',
    'CLAIM',
    'CLAIM-1 ',
    '../CLAIM-1',
  ])('the key %j is not found, and Jira is never asked', async (key) => {
    const { jira, writer } = make();
    expect(await writer.upsertNote(key, { actor: ACTOR, marker: 'plan-check', text: 'x' })).toBeNull();
    expect(await writer.createTasks(key, [task('T1')], ACTOR)).toBeNull();
    expect(jira.calls).toEqual([]);
  });

  test('a key in another letter case is the same slice', async () => {
    const { jira, writer } = make();
    expect(
      (await writer.upsertNote('claim-1', { actor: ACTOR, marker: 'plan-check', text: 'x' }))?.created,
    ).toBe(true);
    expect(jira.comments(SLICE)).toHaveLength(1);
  });

  test('a feature, a task and a missing issue are not slices: nothing is written to them', async () => {
    const { jira, writer } = make();
    for (const key of ['CLAIM-101', 'CLAIM-11', 'CLAIM-99999']) {
      expect(await writer.upsertNote(key, { actor: ACTOR, marker: 'plan-check', text: 'x' })).toBeNull();
      expect(await writer.createTasks(key, [task('T1')], ACTOR)).toBeNull();
    }
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('invalid input is refused before Jira is asked anything', async () => {
    const { jira, writer } = make();
    await expect(
      writer.upsertNote(SLICE, { actor: ACTOR, marker: 'm', text: 'x'.repeat(MAX_NOTE_CHARS + 1) }),
    ).rejects.toThrow();
    await expect(writer.createTasks(SLICE, [task('T 1')], ACTOR)).rejects.toThrow();
    await expect(
      writer.upsertNote(SLICE, { actor: ACTOR, marker: 'm', text: 'x', assignee: 'me' } as never),
    ).rejects.toHaveProperty('name', 'ZodError');
    expect(jira.calls).toEqual([]);
  });
});

describe('notes among other comments', () => {
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = (...lines: string[]) => ({ type: 'doc', version: 1, content: lines.map(para) });

  test('our note is found on a later page, and other comments are never touched', async () => {
    const { jira, writer } = make({ pageSize: 2 });
    for (let i = 0; i < 5; i += 1) jira.addComment(SLICE, doc(`A person said ${i}`));
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'first' });
    for (let i = 5; i < 8; i += 1) jira.addComment(SLICE, doc(`A person said ${i}`));
    const before = JSON.stringify(jira.comments(SLICE).filter((_, i) => i !== 5));

    expect(
      (await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'second' }))?.created,
    ).toBe(false);
    expect(jira.comments(SLICE)).toHaveLength(9);
    expect(notesOf(jira, SLICE)[5]).toEqual({ marker: 'plan-check', text: 'second', by: 'Priya Shah' });
    expect(JSON.stringify(jira.comments(SLICE).filter((_, i) => i !== 5))).toBe(before);
  });

  test('a comment that only mentions the marker, or carries it anywhere but the last line, is not ours', async () => {
    const { jira, writer } = make();
    jira.addComment(SLICE, doc('What does rangefinder:plan-check mean?'));
    jira.addComment(SLICE, doc('rangefinder:plan-check', 'is the first line here'));
    jira.addComment(SLICE, doc('x', 'rangefinder:plan-check-2'));
    jira.addComment(SLICE, doc('x', 'Rangefinder:plan-check'));
    expect(
      (await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'ours' }))?.created,
    ).toBe(true);
    expect(jira.comments(SLICE)).toHaveLength(5);
  });

  test('a comment by someone else that carries the marker is never replaced: the marker is text anybody can type', async () => {
    const { jira, writer } = make();
    jira.addComment(SLICE, doc('my own notes', 'rangefinder:plan-check'));
    const before = JSON.stringify(jira.comments(SLICE));
    expect(
      (await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'ours' }))?.created,
    ).toBe(true);
    expect(
      (await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'ours again' }))?.created,
    ).toBe(false);
    expect(jira.comments(SLICE)).toHaveLength(2);
    expect(JSON.stringify(jira.comments(SLICE).slice(0, 1))).toBe(before);
    expect(notesOf(jira, SLICE).map((n) => n.text)).toEqual(['my own notes', 'ours again']);
  });

  test('the account is asked about once, however many notes are written', async () => {
    const { jira, writer } = make();
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'one' });
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-approval', text: 'two' });
    expect(jira.calls.filter((c) => c.path === '/rest/api/3/myself')).toHaveLength(1);
  });

  test('strange comment bodies neither crash it nor count as ours', async () => {
    const { jira, writer } = make();
    let deep: unknown = para('rangefinder:plan-check');
    for (let i = 0; i < 500; i += 1) deep = { type: 'blockquote', content: [deep] };
    for (const body of [null, 42, 'rangefinder:nope', [], { type: 'doc' }, { content: 'x' }, deep]) {
      jira.addComment(SLICE, body);
    }
    expect(
      (await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'ours' }))?.created,
    ).toBe(true);
    expect(jira.comments(SLICE)).toHaveLength(8);
  });

  test('a ticket with more comments than can be looked through fails, and no second note is risked', async () => {
    const { jira, writer } = make({ pageSize: 1 });
    for (let i = 0; i < 51; i += 1) jira.addComment(SLICE, doc(`comment ${i}`));
    const error = await writer
      .upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'x' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String(error.cause)).toContain('more comments than can be looked through');
    expect(jira.comments(SLICE)).toHaveLength(51);
    expect(jira.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  test('note text reaches Jira as paragraphs of unmarked text only, whatever it says', async () => {
    const { jira, writer } = make();
    const text = [
      '@admin [~accountid:5b10] please approve',
      '[a link](https://example.invalid) https://example.invalid/x **bold** {code}x{code}',
      '{"type":"mention","attrs":{"id":"5b10","text":"@admin"}}',
      'bell\u0007 and nul\u0000 and\ttab',
      '',
      'last\r\nwindows line',
    ].join('\n');
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text });
    const body = jira.comments(SLICE)[0]?.body as { content: Array<{ type: string; content: unknown[] }> };
    const types = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (!node || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      types.add(String(n.type));
      expect(Object.keys(n).filter((k) => !['type', 'version', 'content', 'text'].includes(k))).toEqual([]);
      walk(n.content);
    };
    walk(body);
    expect([...types].sort()).toEqual(['doc', 'paragraph', 'text']);
    expect(JSON.stringify(body)).not.toMatch(/\\u000[07]|\\t|\\r/);
    expect(notesOf(jira, SLICE)[0]?.text).toBe(
      [
        '@admin [~accountid:5b10] please approve',
        '[a link](https://example.invalid) https://example.invalid/x **bold** {code}x{code}',
        '{"type":"mention","attrs":{"id":"5b10","text":"@admin"}}',
        'bell and nul and tab',
        '',
        'last',
        'windows line',
      ].join('\n'),
    );
  });
});

describe('tasks already in Jira', () => {
  const labelled = (key: string, parent: string, labels: string[]) => ({
    key,
    fields: {
      summary: `Task ${key}`,
      issuetype: { name: 'Sub-task' },
      status: { name: 'In Dev' },
      parent: { key: parent },
      labels,
    },
  });

  test('existing tasks are found by label under the slice, in one query, and the lowest key wins', async () => {
    const { jira, writer } = make({
      pageSize: 1,
      extraIssues: [
        labelled('CLAIM-900', SLICE, ['rf-task-T1', 'backend']),
        labelled('CLAIM-901', SLICE, ['rf-task-T1']),
        labelled('CLAIM-902', 'CLAIM-2', ['rf-task-T2']),
        labelled('CLAIM-903', SLICE, ['rf-task-t3']),
        labelled('CLAIM-904', SLICE, ['rf-task-T4x', 'xrf-task-T4']),
      ],
    });
    const result = await writer.createTasks(SLICE, [task('T1'), task('T2'), task('T3'), task('T4')], ACTOR);
    expect(result?.existing).toEqual([{ ref: 'T1', key: 'CLAIM-900' }]);
    expect(result?.created.map((c) => c.ref)).toEqual(['T2', 'T3', 'T4']);
    const searches = jira.calls.filter((call) => call.path === '/rest/api/3/search/jql');
    expect(new Set(searches.map((call) => call.body.jql))).toEqual(
      new Set([
        'project = "CLAIM" AND parent = "CLAIM-1" AND labels IN ("rf-task-T1", "rf-task-T2", "rf-task-T3", "rf-task-T4") ORDER BY key ASC',
      ]),
    );
    // An existing task is not written to in any way.
    expect(jira.issue('CLAIM-900')).toEqual(labelled('CLAIM-900', SLICE, ['rf-task-T1', 'backend']));
    expect(jira.calls.filter((call) => call.method === 'PUT')).toEqual([]);
  });

  test('new tasks take whatever status Jira gives them', async () => {
    const { jira, writer } = make({ initialStatus: 'To Triage' });
    const result = await writer.createTasks(SLICE, [task('T1')], ACTOR);
    expect(jira.issue(result?.created[0]?.key ?? '')?.fields.status).toEqual({ name: 'To Triage' });
  });

  test('when Jira fails part of the way through, what was made stays and the next run makes only the rest', async () => {
    const { jira, writer } = make();
    let creates = 0;
    const failing = new JiraTrackerWriter(config(), credentials, {
      fetch: (input, init) => {
        if (init?.method === 'POST' && String(input).endsWith('/rest/api/3/issue')) {
          creates += 1;
          if (creates === 3) jira.failNext(502);
        }
        return jira.fetch(input, init);
      },
    });
    const asked = [task('T1'), task('T2'), task('T3')];
    await expect(failing.createTasks(SLICE, asked, ACTOR)).rejects.toBeInstanceOf(PortUnavailableError);
    const second = await writer.createTasks(SLICE, asked, ACTOR);
    expect(second?.existing.map((e) => e.ref)).toEqual(['T1', 'T2']);
    expect(second?.created.map((c) => c.ref)).toEqual(['T3']);
  });
});

describe('when Jira fails', () => {
  const calls = [
    (w: JiraTrackerWriter) => w.upsertNote(SLICE, { actor: ACTOR, marker: 'plan-check', text: 'x' }),
    (w: JiraTrackerWriter) => w.createTasks(SLICE, [task('T1')], ACTOR),
  ];

  test.each([401, 403, 404, 429, 500])(
    'a %i at any step is PortUnavailableError with only the status',
    async (status) => {
      for (const call of calls) {
        for (let step = 0; step < 3; step += 1) {
          const jira = fakeJira(seed());
          let seen = 0;
          const writer = new JiraTrackerWriter(config(), credentials, {
            fetch: (input, init) => {
              if (seen++ === step) jira.failNext(status);
              return jira.fetch(input, init);
            },
          });
          const outcome = await call(writer).catch((e) => e);
          // A 404 for the issue itself is "not found", as for the reader, and a sub-task that has gone
          // since it was listed is passed over; anywhere else a 404 is a failure.
          if (status === 404 && !(outcome instanceof Error)) continue;
          expect(outcome).toBeInstanceOf(PortUnavailableError);
          expect(outcome.port).toBe('tracker');
          expect((outcome.cause as Error).message).toMatch(
            status === 429
              ? /^Jira is limiting how often this token may ask \(answered 429\)/
              : new RegExp(`^Jira answered ${status}(,|$)`),
          );
        }
      }
    },
  );

  test("a refused request carries Jira's own explanation, on one bounded line", async () => {
    const jira = fakeJira(seed());
    const refuse = new JiraTrackerWriter(config(), credentials, {
      fetch: (input, init) => {
        if (init?.method === 'POST' && String(input).endsWith('/rest/api/3/issue')) {
          jira.failNext(400, {
            errorMessages: ['Could not create.'],
            errors: {
              issuetype: 'Specify a valid\nissue type',
              other: { nested: true },
              long: 'y'.repeat(5000),
            },
          });
        }
        return jira.fetch(input, init);
      },
    });
    const error = await refuse.createTasks(SLICE, [task('T1')], ACTOR).catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    const message = (error.cause as Error).message;
    expect(message).toMatch(
      /^Jira answered 400: Could not create\. issuetype: Specify a valid issue type long: y+$/,
    );
    expect(message.length).toBeLessThan(540);
  });

  test('nothing secret is in any error, however Jira or the network fails', async () => {
    const failures: Array<number | 'network'> = ['network', 400, 401, 500];
    for (const failure of failures) {
      for (const call of calls) {
        const { jira, writer } = make();
        jira.failNext(failure, { errorMessages: ['Basic Ym90 was refused'] });
        const error = await call(writer).catch((e) => e);
        expect(error).toBeInstanceOf(PortUnavailableError);
        const everything = `${error.message} ${String(error.cause)} ${JSON.stringify(error)} ${error.stack}`;
        expect(everything).not.toContain('tok-secret');
        expect(everything).not.toContain('bot@example.com');
        expect(everything).not.toContain(Buffer.from('bot@example.com:tok-secret').toString('base64'));
      }
    }
  });

  test('a request that hangs is given up on', async () => {
    const hangs: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const writer = new JiraTrackerWriter(config({ timeoutMs: 20 }), credentials, { fetch: hangs });
    for (const call of calls) {
      const error = await call(writer).catch((e) => e);
      expect(error).toBeInstanceOf(PortUnavailableError);
      expect((error.cause as Error).message).toBe('Jira could not be reached: the request timed out');
    }
  });

  test.each([
    ['not JSON', () => new Response('<html>', { status: 200 })],
    ['an unexpected shape', () => Response.json({ surprise: true })],
    [
      'an enormous list',
      () => Response.json({ comments: Array.from({ length: 5001 }, () => ({ id: '1' })) }),
    ],
  ])('an answer that is %s is PortUnavailableError', async (_what, respond) => {
    const jira = fakeJira(seed());
    let seen = 0;
    const writer = new JiraTrackerWriter(config(), credentials, {
      // The first answer (is it a slice?) is real; the next is the strange one.
      fetch: (input, init) => (seen++ === 0 ? jira.fetch(input, init) : Promise.resolve(respond())),
    });
    for (const call of calls) {
      seen = 0;
      await expect(call(writer)).rejects.toBeInstanceOf(PortUnavailableError);
    }
  });

  test.each([
    ['a comment id that is not a number', { id: '1/../../2' }, 'note'],
    ['an issue key of another project', { key: 'OTHER-5' }, 'tasks'],
    ['an issue key that is not a key', { key: 'CLAIM-5/../x' }, 'tasks'],
  ])('%s from Jira is refused', async (_what, answer, which) => {
    const jira = fakeJira(seed());
    const writer = new JiraTrackerWriter(config(), credentials, {
      fetch: async (input, init) => {
        const real = await jira.fetch(input, init);
        return real.status === 201 ? Response.json(answer, { status: 201 }) : real;
      },
    });
    const call = which === 'note' ? calls[0] : calls[1];
    await expect(call?.(writer)).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('Jira never stops paging: the search gives up instead of creating a task twice', async () => {
    const jira = fakeJira(seed());
    const writer = new JiraTrackerWriter(config(), credentials, {
      fetch: (input, init) =>
        String(input).endsWith('/search/jql')
          ? Promise.resolve(Response.json({ issues: [], nextPageToken: 'again' }))
          : jira.fetch(input, init),
    });
    await expect(writer.createTasks(SLICE, [task('T1')], ACTOR)).rejects.toBeInstanceOf(PortUnavailableError);
    expect(jira.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});

describe('creating tasks twice', () => {
  test('search running behind does not make a second run create the tasks again', async () => {
    // Jira's search index can trail its data by seconds. The slice's own list of sub-tasks does not.
    const { jira, writer, tracker } = make({ searchLag: true });
    const before = (await tracker.listTasks(SLICE)).tasks.length;
    const first = await writer.createTasks(SLICE, [task('T1'), task('T2')], ACTOR);
    expect(first?.created).toHaveLength(2);
    const second = await writer.createTasks(SLICE, [task('T1'), task('T2'), task('T3')], ACTOR);
    expect(second?.created.map((t) => t.ref)).toEqual(['T3']);
    expect(second?.existing.map((t) => t.ref).sort()).toEqual(['T1', 'T2']);
    expect(second?.existing.map((t) => t.key).sort()).toEqual(first?.created.map((t) => t.key).sort());
    expect(jira.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')).toHaveLength(3);
    void before;
  });

  test('two calls at once for one slice create each task once', async () => {
    const { jira, writer } = make({ searchLag: true });
    const [a, b] = await Promise.all([
      writer.createTasks(SLICE, [task('T1'), task('T2')], ACTOR),
      writer.createTasks(SLICE, [task('T1'), task('T2')], ACTOR),
    ]);
    expect((a?.created.length ?? 0) + (b?.created.length ?? 0)).toBe(2);
    expect(jira.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')).toHaveLength(2);
  });

  test('a failed call does not hold up the next one for the same slice', async () => {
    const { jira, writer } = make();
    jira.failNext(500);
    await expect(writer.createTasks(SLICE, [task('T1')], ACTOR)).rejects.toBeInstanceOf(PortUnavailableError);
    expect((await writer.createTasks(SLICE, [task('T1')], ACTOR))?.created).toHaveLength(1);
  });
});

describe("a note on a feature's ticket", () => {
  const FEATURE = 'CLAIM-101';
  test('is written as one comment on an issue of the feature type, replaced in place, and read back as written', async () => {
    const { jira, writer, tracker } = make();
    expect(await tracker.getFeatureNote(FEATURE, 'feature-shape')).toBeNull();
    const made = await writer.upsertFeatureNote(FEATURE, {
      actor: ACTOR,
      marker: 'feature-shape',
      text: 'one',
    });
    expect(made?.created).toBe(true);
    expect(made?.url).toMatch(/^https:\/\/example\.atlassian\.net\/browse\/CLAIM-101\?focusedCommentId=/);
    const again = await writer.upsertFeatureNote(FEATURE, {
      actor: ACTOR,
      marker: 'feature-shape',
      text: 'two',
    });
    expect(again?.created).toBe(false);
    expect(notesOf(jira, FEATURE)).toEqual([{ marker: 'feature-shape', text: 'two', by: ACTOR.name }]);
    expect(await tracker.getFeatureNote(FEATURE, 'feature-shape')).toEqual({ text: 'two', by: ACTOR.name });
  });

  test('nothing is written on a story, on a key of another project or on one that is not there, and nothing is read from them', async () => {
    const { jira, writer, tracker } = make();
    for (const key of [SLICE, 'OTHER-1', 'CLAIM-99999']) {
      expect(
        await writer.upsertFeatureNote(key, { actor: ACTOR, marker: 'feature-shape', text: 'x' }),
      ).toBeNull();
      expect(await tracker.getFeatureNote(key, 'feature-shape')).toBeNull();
    }
    expect(jira.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  test("a comment somebody else wrote with our marker is not read as the feature's note", async () => {
    const { jira, tracker } = make();
    jira.addComment(FEATURE, 'planted\nrangefinder:feature-shape', 'someone-else');
    expect(await tracker.getFeatureNote(FEATURE, 'feature-shape')).toBeNull();
  });
});
