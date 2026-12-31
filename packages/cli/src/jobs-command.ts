import { openConfiguredStore, type RangefinderConfig } from '@rangefinder-dev/compose';
import type { JobResult } from '@rangefinder-dev/server';
import type { JobRecord, Store } from '@rangefinder-dev/store';
import { InputError, type Lines } from './plan-commands.js';

/**
 * `rangefinder jobs list|show|cancel`: the runs of a model or an agent that a server started and
 * keeps in its store (docs/design/agent-jobs.md). It reads the store the config names, and the one
 * thing it writes is a cancel: a job that waits is cancelled at once, one that runs is marked, and
 * the server that runs it stops it within a few seconds. It never starts a job, runs an agent or
 * touches a ticket.
 */

const NO_STORE = 'No store is set up in this config, and jobs are kept in the store.';
const NO_JOBS = 'The store has no jobs yet: it has not been made, or is from before jobs.';

const who = (job: JobRecord): string => (job.scheduled ? 'the schedule' : job.name || 'unknown');
const pad = (text: string, width: number): string => text.padEnd(width);

/** Opens the store to read, or says why there is nothing to read. Never makes one. */
function readStore(
  config: RangefinderConfig,
  env: Record<string, string | undefined>,
): Store | { say: string } {
  if (!config.store) return { say: NO_STORE };
  // "read" asks for no key, makes nothing and changes nothing; a store not made yet is as if there were none.
  return openConfiguredStore(config, env, { mode: 'read' }) ?? { say: NO_JOBS };
}

/** The job a person named: its whole id, or the start of it when only one starts so. */
function find(store: Store, text: string): JobRecord {
  const exact = store.jobs.get(text);
  if (exact) return exact;
  const starts =
    text.length >= 4 ? store.jobs.list({ limit: 200 }).filter((job) => job.id.startsWith(text)) : [];
  const [only] = starts;
  if (starts.length === 1 && only) return only;
  throw new InputError(
    starts.length > 1
      ? `More than one job starts with ${text.slice(0, 40)}: give more of its id.`
      : `No job has the id ${text.slice(0, 80)}. "rangefinder jobs list" shows them.`,
  );
}

function row(job: JobRecord): string {
  return [
    pad(job.id.slice(0, 8), 9),
    pad(job.state, 10),
    pad(job.kind, 17),
    pad(job.subject.slice(0, 30), 31),
    pad(job.createdAt.slice(0, 19).replace('T', ' '), 20),
    who(job),
  ].join('');
}

function resultLines(result: JobResult): string[] {
  switch (result.kind) {
    case 'plan-model-pass':
      return [
        `The rules found ${result.rulesFound}; they are shown with the plan.`,
        result.findings.length === 0
          ? 'The model raised nothing.'
          : 'The model raised (advice, marked [model]):',
        ...result.findings.map((f) => `  [model] ${f.code}${f.taskId ? ` (${f.taskId})` : ''}: ${f.message}`),
        ...result.notices,
      ];
    case 'plan-draft':
      return [
        `Drafted by ${result.draftedBy}, reading ${result.repos.join(', ') || 'no repo'}, in ${Math.round(result.tookMs / 1000)} seconds.`,
        'Not checked and not kept: read it and change it before you keep it.',
        ...result.notices,
        '',
        result.plan,
      ];
    case 'document-check':
      if (result.status === 'record') {
        return [`${result.name}: it is a record, so it is not corrected. ${result.note}`];
      }
      return result.status === 'matches'
        ? [
            `${result.name}: it still matches the code.`,
            ...(result.omissions ?? []).map((o) => `  Left out of it (told, not proposed): ${o}`),
          ]
        : [
            `${result.name}: a model suggests a correction. Nothing was changed; a person reads it and makes the change.`,
            result.left > 0
              ? `${result.left} suggested change${result.left === 1 ? '' : 's'} could not be held against the document and left out.`
              : '',
            ...result.edits.map((edit, n) => `${n + 1}. ${edit.why || '(no reason given)'}`),
            ...(result.omissions ?? []).map((o) => `Left out of it (told, not proposed): ${o}`),
            '',
            result.diff,
            '',
            'on' in result.posted
              ? `Left as a note on ${result.posted.on}.`
              : `Not posted: ${result.posted.why}`,
          ].filter((line, at, all) => line !== '' || all[at - 1] !== '');
    case 'solution-design-draft':
      return [
        'A model drafted this solution design. It is not kept anywhere: read it, and write what you want of it where you keep your designs.',
        ...result.basis.map((line) => `  Given: ${line}`),
        ...result.notices,
        '',
        result.design,
      ];
    default:
      return ['(a result this version does not know how to show)'];
  }
}

export async function jobsCommand(
  config: RangefinderConfig,
  options: {
    sub: string | undefined;
    rest: string[];
    json: boolean;
    env?: Record<string, string | undefined>;
    now?: () => Date;
  },
): Promise<Lines> {
  const { sub, rest } = options;
  if (sub !== 'list' && sub !== 'show' && sub !== 'cancel') {
    throw new InputError(
      sub ? `Unknown jobs command: ${sub}` : 'jobs needs a sub-command: list, show <id> or cancel <id>.',
    );
  }
  if (sub === 'list' && rest.length > 0) throw new InputError('jobs list takes no arguments.');
  if (sub !== 'list' && rest.length !== 1) throw new InputError(`jobs ${sub} needs exactly one job id.`);

  const store = readStore(config, options.env ?? process.env);
  if ('say' in store) return { out: [store.say], err: [] };
  try {
    if (sub === 'list') {
      const jobs = store.jobs.list({ limit: 50 });
      if (options.json)
        return {
          out: [
            JSON.stringify(
              jobs.map(({ result, ...job }) => job),
              null,
              2,
            ),
          ],
          err: [],
        };
      if (jobs.length === 0) return { out: ['No jobs.'], err: [] };
      const { queued, running } = store.jobs.counts();
      return {
        out: [
          `${pad('ID', 9)}${pad('STATE', 10)}${pad('KIND', 17)}${pad('ABOUT', 31)}${pad('ASKED', 20)}BY`,
          ...jobs.map(row),
          `${queued} waiting, ${running} running.`,
        ],
        err: [],
      };
    }
    const job = find(store, rest[0] ?? '');
    if (sub === 'show') {
      if (options.json) return { out: [JSON.stringify(job, null, 2)], err: [] };
      let result: JobResult | null = null;
      if (job.state === 'done' && job.result !== null) {
        try {
          result = JSON.parse(job.result) as JobResult;
        } catch {
          return { out: [], err: ['What this job found could not be read.'] };
        }
      }
      return {
        out: [
          `Job ${job.id}`,
          `  ${job.kind} about ${job.subject}`,
          `  ${job.state}${job.reason ? `: ${job.reason}` : ''}`,
          `  asked by ${who(job)} at ${job.createdAt}`,
          ...(job.startedAt ? [`  started ${job.startedAt}`] : []),
          ...(job.finishedAt ? [`  finished ${job.finishedAt}`] : []),
          ...(job.cancelRequested && job.state === 'running' ? ['  a cancel has been asked for'] : []),
          ...(result ? ['', ...resultLines(result)] : []),
        ],
        err: [],
      };
    }
    // cancel: the one write, and it needs the store opened for writing.
    if (job.state !== 'queued' && job.state !== 'running') {
      return { out: [`The job is ${job.state} already: nothing to cancel.`], err: [] };
    }
    store.close();
    // The server's own way of opening (the key is asked for, as it is of the server): only a cancel writes.
    const writer = openConfiguredStore(config, options.env ?? process.env);
    if (!writer) return { out: [NO_JOBS], err: [] };
    try {
      const done = writer.jobs.cancel(
        job.id,
        'Cancelled from the command line.',
        (options.now?.() ?? new Date()).toISOString(),
      );
      return {
        out: [
          done === 'cancelled'
            ? 'Cancelled. It had not started.'
            : done === 'requested'
              ? 'A cancel was asked for. The server that runs the job stops it within a few seconds, and nothing it found is kept.'
              : `The job is ${job.state} already: nothing to cancel.`,
        ],
        err: [],
      };
    } finally {
      writer.close();
    }
  } finally {
    store.close();
  }
}
