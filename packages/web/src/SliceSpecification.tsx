import {
  changesWords,
  type DraftedRef,
  decisionLacksReason,
  decisionWeight,
  GATHER_BOUNDS,
  IRREVERSIBLE_KINDS,
  questionAgeWords,
  type ReadyCondition,
  type SpecExample,
  type Specification,
  type SpecifyAccessibilityResponse,
  SpecifyAccessibilityResponseSchema,
  type SpecifyGatherResponse,
  SpecifyGatherResponseSchema,
  type SpecifyPageResponse,
  SpecifyPageResponseSchema,
  type SpecOperation,
  type SpecOrigin,
  type SpecSession,
  type SpecViews,
} from '@rangefinder-dev/core/model';
import {
  type FormEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { ErrorHelp, errorMessage, Loading, useLoad } from './load';
import { useModules } from './modules';
import { heedNotice, shownHeaders } from './slice-shown';

/*
 * A slice's specification: what it must do as examples someone could run, what it will not do,
 * what nobody has decided, what was decided and why, and the sessions that challenged it. Kept on
 * the slice's ticket. Everything here is one person's one act at a time; a model only ever offers.
 *
 * Everything read back is shown as plain text: it comes from a comment people can edit, from
 * sources people pasted, and from a model.
 */

/** A refusal that explains itself carries its reason; everything else gets the usual words. */
class SpecifyError extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
  ) {
    super(status, code);
  }
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function request<T>(path: string, schema: Parser<T>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json', ...shownHeaders(path) }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  heedNotice(response);
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const { error, reason } = (answer ?? {}) as { error?: unknown; reason?: unknown };
    throw new SpecifyError(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 1_000) : null,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

/** What every form that records a decision says of its reason. It asks; it never holds one back. */
const SAY_WHY =
  'Say why: the rule, the risk, the cost or the number the decision serves. A decision recorded without a reason is shown as having none.';
const CHANGED = 'The specification has changed since you opened it. Read it again before you change it.';

/** A refusal made on this page before anything is sent: what it says is what the person is shown. */
class FormRefused extends Error {}

function explain(error: unknown): string {
  if (error instanceof FormRefused) return error.message;
  if (!(error instanceof ApiError)) return 'Something went wrong';
  if (error.code === 'specification_changed') return CHANGED;
  if (error.code === 'grouping_changed') {
    return error instanceof SpecifyError && error.reason
      ? error.reason
      : 'The stories of this slice changed after this page was read. Nothing was written: read the page again.';
  }
  if (error.code === 'writes_off') return 'Writing to the tracker is switched off for this deployment.';
  if (error.code === 'bad_request') {
    return 'That could not be taken as written: each part is one line of plain text, of at most 600 characters.';
  }
  if (error.code === 'too_large') return 'That is more than can be sent in one go. Give less.';
  if (error.code === 'cross_site') return 'That was refused: it did not come from this app.';
  // Each of these comes with a sentence the server fixed or the rules made: none is a model's words.
  if (error instanceof SpecifyError && error.reason) return error.reason;
  return errorMessage(error);
}

/** What is typed, as the one line of plain text a specification holds: a line break is a space. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const day = (at: string): string => at.slice(0, 10);

const CONDITIONS: Record<ReadyCondition['id'], string> = {
  perspectives: 'The three perspectives have been through it together',
  examples: 'Every acceptance criterion is an example someone could run',
  'out-of-scope': 'What is out of scope is written down',
  'open-questions': 'No open question remains that would change what gets built',
  scenarios: 'The tester has test scenarios drafted from the examples',
  why: 'The specification says why',
  // Ready means shaped and specified: these two are read from the slice's shape, kept under "Shape".
  design: 'The slice has a design',
  'solution-design': 'The slice has a solution design',
};

function originWords(origin: SpecOrigin): string {
  if (origin.kind === 'description') return "From the ticket's description";
  if (origin.kind === 'person') return `Written by ${origin.by} on ${day(origin.at)}`;
  return `Drafted by ${origin.draftedBy}${origin.source ? ` from ${origin.source}` : ''}; accepted by ${origin.acceptedBy} on ${day(origin.acceptedAt)}`;
}

function viewsWords(views: SpecViews): string {
  return `Business: ${views.business}. Technical: ${views.technical}. Testing: ${views.testing}.${views.design ? ` Design: ${views.design}.` : ''}`;
}

/** Who entered a session: the signed-in people who started and ended it. That much is known. */
function recordedBy(session: Pick<SpecSession, 'startedBy' | 'endedBy'>): string {
  return session.startedBy.trim().toLowerCase() === session.endedBy.trim().toLowerCase()
    ? session.startedBy
    : `${session.startedBy} and ${session.endedBy}`;
}

/** The specification as text a person can paste somewhere, for where it cannot be kept. */
function asText(spec: Specification): string {
  const lines: string[] = [`Specification of ${spec.sliceKey}`];
  for (const example of spec.examples) {
    lines.push(
      '',
      `${example.id}${example.title ? ` ${example.title}` : ''}`,
      `  Given ${example.given}`,
      `  When ${example.when}`,
      `  Then ${example.then}`,
      ...(example.why ? [`  Why: ${example.why}`] : []),
    );
  }
  if (spec.outOfScope.length > 0) {
    lines.push('', 'Out of scope');
    for (const item of spec.outOfScope) {
      lines.push(`- ${item.text}${item.laterSlice ? ` (later: ${item.laterSlice})` : ''}`);
      if (item.why) lines.push(`  Why: ${item.why}`);
    }
  }
  if (spec.healthSignals && spec.healthSignals.length > 0) {
    lines.push('', 'Health signals');
    for (const signal of spec.healthSignals) {
      lines.push(
        `- ${signal.healthy} Where to look: ${signal.where}${signal.tell ? ` Told when it is not: ${signal.tell}` : ''}`,
      );
    }
  }
  const open = spec.openQuestions.filter((question) => question.state === 'open');
  if (open.length > 0) {
    lines.push('', 'Open questions');
    for (const question of open) {
      lines.push(
        `- ${question.question}${question.whoKnows ? ` (who would know: ${question.whoKnows})` : ''}`,
      );
    }
  }
  if (spec.decisions.length > 0) {
    lines.push('', 'Decisions');
    for (const decision of spec.decisions) {
      const later = spec.decisions.find((one) => one.replaces === decision.id);
      lines.push(
        `- ${day(decision.at)} ${decision.what}${decision.why ? ` Why: ${decision.why}` : ''} (${decision.by})${later ? ` [replaced on ${day(later.at)} by a later decision]` : ''}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** One thing a model offered. Its id is the server's: accepting it names that id and nothing else about where it came from. */
type Offer =
  | { id: string; kind: 'example'; name: string; item: SpecifyGatherResponse['examples'][number] }
  | {
      id: string;
      kind: 'decision';
      name: string;
      item: SpecifyGatherResponse['decisions'][number];
      /** False when the words it quoted were not found in the source it named. */
      found: boolean;
    }
  | { id: string; kind: 'gap'; name: string; item: SpecifyGatherResponse['undecided'][number] }
  | { id: string; kind: 'challenge'; name: string; item: SpecifyGatherResponse['challenges'][number] };

/** Which form is open. One at a time: a page with several half-filled forms loses people. */
type Open =
  | null
  | { form: 'example'; edit?: SpecExample; offer?: Offer & { kind: 'example' } }
  | { form: 'scope' }
  | { form: 'health' }
  | { form: 'why'; on: 'example' | 'out-of-scope'; id: string; current: string }
  | { form: 'question'; offer?: Offer & { kind: 'gap' | 'challenge' } }
  | { form: 'decision'; offer?: Offer & { kind: 'decision' }; replaces?: { id: string; day: string } }
  | { form: 'answer'; id: string }
  | { form: 'session' }
  | { form: 'gather' };

/** Names an open form, so that what is typed into it can be found again. */
function formName(open: NonNullable<Open>): string {
  if (open.form === 'example') return `example:${open.edit?.id ?? open.offer?.id ?? 'new'}`;
  if (open.form === 'decision' && open.replaces) return `decision:in-place-of:${open.replaces.id}`;
  if (open.form === 'question' || open.form === 'decision') return `${open.form}:${open.offer?.id ?? 'new'}`;
  if (open.form === 'answer') return `answer:${open.id}`;
  if (open.form === 'why') return `why:${open.on}:${open.id}`;
  return open.form;
}

/**
 * What this page holds for a slice while the tab lives: the offers of the last gathering, the form
 * that is open and what was typed into it, and a draft where nothing can be kept. In memory only,
 * never in the browser's storage: a Refresh, which shows the page again, loses none of it, and
 * closing the tab loses all of it.
 */
interface PageMemory {
  gathered: { result: SpecifyGatherResponse; offers: Offer[] } | null;
  open: Open;
  typed: Record<string, Record<string, string>>;
  /** What the person chose for each offered question: whether its answer would change the build. */
  choices: Record<string, boolean>;
  draft: SpecifyPageResponse | null;
}
const MAX_REMEMBERED = 20;
const memory = new Map<string, PageMemory>();
function remembered(sliceKey: string): PageMemory {
  const held = memory.get(sliceKey);
  if (held) return held;
  const fresh: PageMemory = { gathered: null, open: null, typed: {}, choices: {}, draft: null };
  memory.set(sliceKey, fresh);
  while (memory.size > MAX_REMEMBERED) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
  return fresh;
}
/** For tests: as if the tab had just been opened. */
export function forgetSpecificationMemory(): void {
  memory.clear();
}

interface Field {
  name: string;
  label: string;
  /** Several lines to type in; what is sent is one line all the same. */
  long?: boolean;
  required?: boolean;
  initial?: string;
  /** A choice from a short list, shown in place of a text box. */
  options?: { value: string; label: string }[];
  /** Shown only while another field holds a given value. A hidden field is never sent. */
  showWhen?: { field: string; equals: string };
  /** Words under the field, from what the form holds now. */
  after?: (values: Record<string, string>) => ReactNode;
}

/** Yes or No, with neither chosen until the person chooses. */
function YesNo({
  legend,
  name,
  value,
  onChoose,
}: {
  legend: string;
  name: string;
  value: boolean | null;
  onChoose: (value: boolean) => void;
}) {
  return (
    <fieldset className="spec-choice">
      <legend>{legend}</legend>
      <label>
        <input type="radio" name={name} checked={value === true} onChange={() => onChoose(true)} /> Yes
      </label>{' '}
      <label>
        <input type="radio" name={name} checked={value === false} onChange={() => onChoose(false)} /> No
      </label>
    </fieldset>
  );
}

const CHANGES_BUILD = 'Would its answer change what gets built?';

const undoOf = (value: string): 'not-asked' | 'yes' | 'no' =>
  value === 'yes' || value === 'no' ? value : 'not-asked';

/**
 * The optional question asked when a decision is recorded (the book's chapter 8): could a flag or
 * the next slice undo it? On No the four kinds that cannot be undone are shown, and the technical
 * lead's name is asked for. It is advice: nothing is refused for the answer, and it goes on the
 * why line, so a decision keeps the shape it always had.
 */
const undoFields: Field[] = [
  {
    name: 'undo',
    label: 'Can a flag or the next slice undo this? (optional)',
    initial: 'not-asked',
    options: [
      { value: 'not-asked', label: 'Not asked' },
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ],
    after: (values) =>
      values.undo === 'no' ? (
        <>
          <p className="muted">
            Decisions that a flag or the next slice cannot take back are of these kinds:
          </p>
          <ul className="muted">
            {IRREVERSIBLE_KINDS.map((kind) => (
              <li key={kind}>{kind}</li>
            ))}
          </ul>
        </>
      ) : null,
  },
  {
    name: 'lead',
    label: 'Technical lead’s name',
    showWhen: { field: 'undo', equals: 'no' },
    after: (values) => {
      const said = decisionWeight({ why: '', undo: 'no', lead: values.lead ?? '' });
      return said.ok && said.advice.length > 0 ? <p className="muted">{said.advice.join(' ')}</p> : null;
    },
  },
];

/**
 * A small form: labelled fields, one button that acts and one that cancels. Nothing is done as a
 * field is typed in. A refusal is said under the fields and what was typed stays.
 */
function SmallForm({
  fields,
  submit,
  onSubmit,
  onCancel,
  lead,
  choice,
  typed,
  onType,
}: {
  fields: Field[];
  submit: string;
  /** Resolves when the act is done; rejects with what to say. */
  onSubmit: (values: Record<string, string>, chosen: boolean) => Promise<void>;
  onCancel: () => void;
  lead?: ReactNode;
  /** A yes-or-no the person must answer themselves: nothing is chosen for them unless `initial` says they already did. */
  choice?: { legend: string; initial: boolean | null };
  /** What was typed into this form before the page was last shown again. */
  typed?: Record<string, string> | undefined;
  /** Told what the form holds as it is typed, so that it can be found again. Nothing is sent. */
  onType?: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, typed?.[field.name] ?? field.initial ?? ''])),
  );
  const [chosen, setChosen] = useState<boolean | null>(choice?.initial ?? null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const type = (name: string, value: string) => {
    const next = { ...values, [name]: value };
    setValues(next);
    onType?.(next);
  };
  const shown = (field: Field) => !field.showWhen || values[field.showWhen.field] === field.showWhen.equals;
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const missing = fields.find(
      (field) => shown(field) && field.required && oneLine(values[field.name] ?? '') === '',
    );
    if (missing) {
      setFailure(`${missing.label} is needed.`);
      return;
    }
    if (choice && chosen === null) {
      setFailure('Say whether its answer would change what gets built: choose Yes or No.');
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await onSubmit(
        Object.fromEntries(
          fields.map((field) => [field.name, shown(field) ? oneLine(values[field.name] ?? '') : '']),
        ),
        chosen === true,
      );
    } catch (error) {
      setFailure(explain(error));
      setBusy(false);
    }
  };
  return (
    <form className="decision spec-form" onSubmit={send}>
      {lead}
      {fields.filter(shown).map((field) => (
        <div key={field.name}>
          <label htmlFor={`${id}-${field.name}`}>{field.label}</label>
          {field.options ? (
            <select
              id={`${id}-${field.name}`}
              value={values[field.name] ?? ''}
              onChange={(event) => type(field.name, event.target.value)}
            >
              {field.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : field.long ? (
            <textarea
              id={`${id}-${field.name}`}
              rows={2}
              value={values[field.name] ?? ''}
              onChange={(event) => type(field.name, event.target.value)}
            />
          ) : (
            <input
              id={`${id}-${field.name}`}
              type="text"
              className="spec-input"
              value={values[field.name] ?? ''}
              onChange={(event) => type(field.name, event.target.value)}
            />
          )}
          {field.after?.(values)}
        </div>
      ))}
      {choice && <YesNo legend={choice.legend} name={`${id}-choice`} value={chosen} onChoose={setChosen} />}
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      <p>
        <button type="submit" className="button" aria-disabled={busy}>
          {submit}
        </button>{' '}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

const exampleFields = (
  initial?: Partial<Pick<SpecExample, 'title' | 'given' | 'when' | 'then' | 'why'>>,
): Field[] => [
  { name: 'title', label: 'Title (optional)', initial: initial?.title ?? '' },
  { name: 'given', label: 'Given', long: true, initial: initial?.given ?? '' },
  { name: 'when', label: 'When', long: true, initial: initial?.when ?? '' },
  { name: 'then', label: 'Then', long: true, initial: initial?.then ?? '' },
  // The reason, not a requirement: the rule, the risk, the cost or the number the example serves.
  { name: 'why', label: 'Why this example is here (optional)', long: true, initial: initial?.why ?? '' },
];

/** A file's bytes as base64, read in the browser. Nothing is sent until the person presses Gather. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('unreadable'));
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      resolve(btoa(binary));
    };
    reader.readAsArrayBuffer(file);
  });
}

function GatherForm({
  gather,
  onGather,
  onCancel,
  typed,
  onType,
}: {
  gather: SpecifyPageResponse['gather'];
  onGather: (body: { pasted: unknown[]; files: unknown[]; links: string[] }) => Promise<void>;
  onCancel: () => void;
  typed?: Record<string, string> | undefined;
  onType: (values: Record<string, string>) => void;
}) {
  const id = useId();
  const [pasted, setPasted] = useState(typed?.pasted ?? '');
  const [links, setLinks] = useState(typed?.links ?? '');
  const files = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const chosen = [...(files.current?.files ?? [])];
    if (chosen.length > GATHER_BOUNDS.files) {
      setFailure(`At most ${GATHER_BOUNDS.files} files can be given at once.`);
      return;
    }
    const tooBig = chosen.findIndex((file) => file.size > GATHER_BOUNDS.fileBytes);
    if (tooBig !== -1) {
      setFailure(
        `File ${tooBig + 1} is larger than ${GATHER_BOUNDS.fileBytes.toLocaleString('en-GB')} bytes, which is the most one file may be.`,
      );
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const read = await Promise.all(
        chosen.map(async (file) => ({ name: file.name.slice(0, 200), base64: await readBase64(file) })),
      );
      await onGather({
        pasted: pasted.trim() === '' ? [] : [{ label: '', text: pasted }],
        files: read,
        links: links
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== ''),
      });
    } catch (error) {
      setFailure(error instanceof ApiError ? explain(error) : 'A file could not be read.');
      setBusy(false);
    }
  };
  const left = gather.leftToday;
  return (
    <form className="decision spec-form" onSubmit={send}>
      <p className="muted">
        What you give here is sent to {gather.agent ?? 'the configured agent'} for this one request and is not
        kept by Rangefinder. Nothing it drafts is added to the specification unless you accept it, one item at
        a time.
        {left !== null && ` You can gather ${left} more ${left === 1 ? 'time' : 'times'} today.`}
      </p>
      <div>
        <label htmlFor={`${id}-pasted`}>Pasted text</label>
        <textarea
          id={`${id}-pasted`}
          rows={5}
          value={pasted}
          onChange={(e) => {
            setPasted(e.target.value);
            onType({ pasted: e.target.value, links });
          }}
        />
      </div>
      <div>
        <label htmlFor={`${id}-files`}>Files: plain text, markdown, or a VTT or SRT transcript</label>
        <input
          id={`${id}-files`}
          ref={files}
          type="file"
          multiple
          accept=".txt,.md,.markdown,.vtt,.srt,text/plain"
        />
      </div>
      {gather.documents ? (
        <div>
          <label htmlFor={`${id}-links`}>
            Links to pages in {gather.documents.site} (
            {gather.documents.spaces.length === 1 ? 'space' : 'spaces'} {gather.documents.spaces.join(', ')}),
            one on each line
          </label>
          <textarea
            id={`${id}-links`}
            rows={2}
            value={links}
            onChange={(e) => {
              setLinks(e.target.value);
              onType({ pasted, links: e.target.value });
            }}
          />
        </div>
      ) : (
        <p className="muted">Links to pages are not set up here. Paste the text, or upload it.</p>
      )}
      {busy && <Loading>Gathering. This can take a minute</Loading>}
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      <p>
        <button type="submit" className={busy ? 'button is-unavailable' : 'button'} aria-disabled={busy}>
          Gather
        </button>{' '}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** Where an offer says it came from, and whether the words it quotes are really there. */
function Cited({
  sources,
  item,
  found,
}: {
  sources: SpecifyGatherResponse['sources'];
  item: { source: number; passage: string };
  found: boolean;
}) {
  const source = sources.find((one) => one.number === item.source);
  return (
    <p className="muted spec-cited">
      From source {item.source}
      {source ? ` (${source.label})` : ''}: "{item.passage}"
      {!found && '. These words were not found in that source: check it before you accept.'}
    </p>
  );
}

/**
 * Accessibility examples have no source: they are shown among the offers of a gathering that
 * names none, with an empty passage, which the offer says in words.
 */
function accessibilityAsGathering(made: SpecifyAccessibilityResponse): SpecifyGatherResponse {
  return {
    gather: made.gather,
    draftedBy: made.draftedBy,
    sources: [],
    examples: made.examples.map((one) => ({ ...one, source: 1, passage: '', verbatim: true })),
    decisions: [],
    decisionsNotFound: [],
    undecided: [],
    challenges: [],
    notices: made.notices,
    leftToday: made.leftToday,
  };
}

function offersOf(result: SpecifyGatherResponse): Offer[] {
  const decision = (found: boolean) => (item: SpecifyGatherResponse['decisions'][number]) => ({
    id: item.id,
    kind: 'decision' as const,
    name: `decision: ${item.what}`,
    item,
    found,
  });
  return [
    ...result.examples.map((item) => ({
      id: item.id,
      kind: 'example' as const,
      name: `example: ${item.title || item.when}`,
      item,
    })),
    ...result.decisions.map(decision(true)),
    ...result.decisionsNotFound.map(decision(false)),
    ...result.undecided.map((item) => ({
      id: item.id,
      kind: 'gap' as const,
      name: `question: ${item.question}`,
      item,
    })),
    ...result.challenges.map((item) => ({
      id: item.id,
      kind: 'challenge' as const,
      name: `question: ${item.question}`,
      item,
    })),
  ];
}

export function SliceSpecification({
  sliceKey,
  onRecorded,
  onShown,
}: {
  sliceKey: string;
  /** Something was recorded for the slice from here that its gate log will show. */
  onRecorded?: (() => void) | undefined;
  /**
   * Told whether a specification has been read and is being shown, so that the page around can
   * leave out its own list of examples then, and only then.
   */
  onShown?: ((shown: boolean) => void) | undefined;
}) {
  const on = useModules()?.specify === true;
  if (!on) return null;
  return <SpecificationSection sliceKey={sliceKey} onRecorded={onRecorded} onShown={onShown} />;
}

function SpecificationSection({
  sliceKey,
  onRecorded,
  onShown,
}: {
  sliceKey: string;
  onRecorded?: (() => void) | undefined;
  onShown?: ((shown: boolean) => void) | undefined;
}) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/specify`;
  const load = useCallback(() => request(base, SpecifyPageResponseSchema), [base]);
  const { state, retry } = useLoad(load);
  /** What this page held for the slice when it was last shown: see PageMemory. */
  const held = remembered(sliceKey);
  /** What the last act came back with: the kept specification, or the draft this page holds. */
  const [fresh, setFresh] = useState<SpecifyPageResponse | null>(held.draft);
  /** True once an act has been applied to a draft held here, where nothing can be kept. */
  const [drafting, setDrafting] = useState(held.draft !== null);
  const [open, setOpenState] = useState<Open>(held.open);
  const [failure, setFailure] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [gathered, setGatheredState] = useState<PageMemory['gathered']>(held.gathered);
  const [choices, setChoicesState] = useState<Record<string, boolean>>(held.choices);
  /** Offered questions whose Accept was pressed before Yes or No was chosen. */
  const [unchosen, setUnchosen] = useState<Record<string, true>>({});
  /** True while an act is on its way: nothing else is sent until it has come back. */
  const [busy, setBusy] = useState(false);
  const acting = useRef(false);
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const offersHeading = useRef<HTMLHeadingElement>(null);
  /** What had the focus when a form was opened: it takes it back when the form goes. */
  const opener = useRef<HTMLElement | null>(null);
  const data = fresh ?? (state.status === 'loaded' ? state.data : null);
  const spec = data?.specification ?? null;

  // Each of these is kept in step with what the page remembers for the slice.
  const setOpen = (next: Open) => {
    held.open = next;
    setOpenState(next);
  };
  const setGathered = (next: PageMemory['gathered']) => {
    held.gathered = next;
    setGatheredState(next);
  };
  const choose = (offerId: string, value: boolean) => {
    held.choices = { ...held.choices, [offerId]: value };
    setChoicesState(held.choices);
  };
  const typedFor = (form: NonNullable<Open>) => ({
    typed: held.typed[formName(form)],
    onType: (values: Record<string, string>) => {
      held.typed[formName(form)] = values;
    },
  });

  // The page around is told when a specification is really on show, and when it no longer is.
  const shown = spec !== null;
  useEffect(() => {
    onShown?.(shown);
    return () => onShown?.(false);
  }, [shown, onShown]);

  const openForm = (next: Open) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFailure(null);
    setOpen(next);
  };
  /** Set when a form has just been closed: the focus is then put back once the page has settled. */
  const [closed, setClosed] = useState(0);
  const closeForm = () => {
    if (open) delete held.typed[formName(open)];
    setOpen(null);
    setClosed((count) => count + 1);
  };
  // Back to where the person was working; when that has gone from the page, to the section's heading.
  useEffect(() => {
    if (closed === 0) return;
    const back = opener.current;
    (back?.isConnected ? back : heading.current)?.focus();
  }, [closed]);
  const readAgain = () => {
    held.draft = null;
    setFresh(null);
    setDrafting(false);
    setChanged(false);
    setFailure(null);
    retry();
  };

  /** One act. Kept on the ticket where that can be done; otherwise applied to the draft held here. */
  const act = async (operation: SpecOperation): Promise<void> => {
    if (!data) return;
    try {
      if (data.canWrite) {
        const after = await request(base, SpecifyPageResponseSchema, { revision: data.revision, operation });
        // The slice's examples may have changed: what other pages hold about it may now be wrong.
        forgetAfterWrite();
        setFresh(after);
        onRecorded?.();
      } else {
        const after = await request(`${base}/try`, SpecifyPageResponseSchema, {
          specification: data.specification,
          operation,
        });
        held.draft = after;
        setFresh(after);
        setDrafting(true);
      }
      setCopied(false);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'specification_changed') setChanged(true);
      throw error;
    }
  };
  /**
   * An act from a button with no form of its own. One at a time: while one is on its way, a second
   * press does nothing. What goes wrong is said at the top of the section. True when it was done.
   */
  const press = async (operation: SpecOperation): Promise<boolean> => {
    if (acting.current) return false;
    acting.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await act(operation);
      return true;
    } catch (error) {
      setFailure(explain(error));
      return false;
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };
  const withoutOffer = (offer: Offer) => {
    const now = held.gathered;
    if (now) setGathered({ ...now, offers: now.offers.filter((one) => one.id !== offer.id) });
  };
  const dropOffer = (offer: Offer) => {
    withoutOffer(offer);
    requestAnimationFrame(() => offersHeading.current?.focus());
  };
  /** Which offer of which gathering: all that is said of where an accepted item came from. */
  const draftedOf = (offer: Offer): { drafted?: DraftedRef } =>
    gathered ? { drafted: { gather: gathered.result.gather, offer: offer.id } } : {};
  /**
   * What accepting an offer as it stands does: exactly one operation, for exactly that item, made
   * only of what is shown on the page. Null when the person has yet to choose something.
   */
  const operationOf = (offer: Offer): SpecOperation | null => {
    if (offer.kind === 'example') {
      const { title, given, when, then } = offer.item;
      return { type: 'add-example', title, given, when, then, ...draftedOf(offer) };
    }
    if (offer.kind === 'decision') {
      return { type: 'add-decision', what: offer.item.what, why: offer.item.why, ...draftedOf(offer) };
    }
    // Whether its answer would change what gets built is the person's to say, never the model's.
    const changesBuild = choices[offer.id];
    if (changesBuild === undefined) return null;
    return {
      type: 'add-question',
      question: offer.item.question,
      whoKnows: offer.kind === 'gap' ? offer.item.whoWouldKnow : '',
      changesBuild,
      ...draftedOf(offer),
    };
  };
  const accept = async (offer: Offer) => {
    const operation = operationOf(offer);
    if (operation === null) {
      setUnchosen((now) => ({ ...now, [offer.id]: true }));
      return;
    }
    if (await press(operation)) dropOffer(offer);
  };

  /**
   * Asks for one or two accessibility examples for a slice with a linked design. Offers only: they
   * are shown among the others and accepted one at a time, each as an example of the person's own.
   */
  const offerAccessibility = async () => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const made = await request(`${base}/accessibility`, SpecifyAccessibilityResponseSchema, {});
      const result = accessibilityAsGathering(made);
      held.choices = {};
      setChoicesState({});
      setGathered({ result, offers: offersOf(result) });
      requestAnimationFrame(() => offersHeading.current?.focus());
    } catch (error) {
      setFailure(explain(error));
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };

  const ageOf = (id: string): string | null => {
    const age = data?.questionAges.find((one) => one.id === id);
    return age ? questionAgeWords(age, data?.questionWaitDays ?? null) : null;
  };
  const openQuestions = spec?.openQuestions.filter((question) => question.state === 'open') ?? [];
  const met = data?.conditions.filter((condition) => condition.met).length ?? 0;
  /** The one act on a line's reason: say why where there is none, change it where there is one. */
  const whyButton = (on: 'example' | 'out-of-scope', id: string, label: string, current?: string) => (
    <button
      type="button"
      className="button button-quiet"
      onClick={() => openForm({ form: 'why', on, id, current: current ?? '' })}
    >
      {current ? (
        <>
          Change the why <span className="visually-hidden">of {label}</span>
        </>
      ) : (
        <>
          Say why <span className="visually-hidden">for {label}</span>
        </>
      )}
    </button>
  );
  const removal = (label: string, operation: SpecOperation) => (
    <>
      <button
        type="button"
        className={confirming === label ? 'button button-quiet is-unavailable' : 'button button-quiet'}
        aria-disabled={confirming === label}
        onClick={() => confirming !== label && setConfirming(label)}
      >
        Remove <span className="visually-hidden">{label}</span>
      </button>
      {confirming === label && (
        <span className="spec-confirm">
          {' '}
          <button
            type="button"
            className="button"
            onClick={() => {
              setConfirming(null);
              void press(operation);
              heading.current?.focus();
            }}
          >
            Yes, remove <span className="visually-hidden">{label}</span>
          </button>{' '}
          <button
            type="button"
            className="button"
            onClick={(event) => {
              const row = event.currentTarget.closest('li');
              setConfirming(null);
              requestAnimationFrame(() => row?.querySelector<HTMLElement>('button')?.focus());
            }}
          >
            Keep it
          </button>
        </span>
      )}
    </>
  );

  const offerButtons = (offer: Offer, edit: () => void) => {
    // Not the disabled attribute: the button keeps the focus, is announced as unavailable, and
    // says what is wanted when pressed.
    const waiting = busy || operationOf(offer) === null;
    return (
      <p className="spec-actions">
        <button
          type="button"
          className={waiting ? 'button is-unavailable' : 'button'}
          aria-label={`Accept ${offer.name}`}
          aria-disabled={waiting}
          onClick={() => void accept(offer)}
        >
          Accept
        </button>{' '}
        <button type="button" className="button" aria-label={`Edit ${offer.name}`} onClick={edit}>
          Edit
        </button>{' '}
        <button
          type="button"
          className="button"
          aria-label={`Dismiss ${offer.name}`}
          onClick={() => dropOffer(offer)}
        >
          Dismiss
        </button>
      </p>
    );
  };
  /** The person's own answer to whether an offered question's answer would change the build. */
  const buildChoice = (offer: Offer) => (
    <>
      <YesNo
        legend={CHANGES_BUILD}
        name={`choice-${offer.id}`}
        value={choices[offer.id] ?? null}
        onChoose={(value) => choose(offer.id, value)}
      />
      {unchosen[offer.id] && choices[offer.id] === undefined && (
        <p className="spec-note">Choose Yes or No first.</p>
      )}
    </>
  );
  const offers = gathered?.offers ?? [];
  const offered = <K extends Offer['kind']>(kind: K) =>
    offers.filter((offer): offer is Offer & { kind: K } => offer.kind === kind);
  const decisionRow = (offer: Offer & { kind: 'decision' }) => (
    <li key={offer.id}>
      {offer.item.what}
      {offer.item.why && ` Why: ${offer.item.why}`}
      {gathered && <Cited sources={gathered.result.sources} item={offer.item} found={offer.found} />}
      {offerButtons(offer, () => openForm({ form: 'decision', offer }))}
    </li>
  );
  const decisionsFound = offered('decision').filter((offer) => offer.found);
  const decisionsNotFound = offered('decision').filter((offer) => !offer.found);

  return (
    <section>
      <h2 ref={heading} tabIndex={-1}>
        Specification
      </h2>
      {state.status === 'loading' && !fresh && <Loading>Loading the specification</Loading>}
      {state.status === 'failed' && !fresh && (
        <p className="muted">
          {errorMessage(state.error)} <ErrorHelp error={state.error} />{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {data && (
        <>
          {data.notices.length > 0 && (
            <ul role="status" className="notice">
              {data.notices.map((notice) => (
                <li key={notice}>
                  <LinkedText text={notice} />
                </li>
              ))}
            </ul>
          )}
          {data.advice.length > 0 && (
            <ul aria-label="Worth a second look" className="muted">
              {data.advice.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          {changed && (
            <p>
              <button type="button" className="button" onClick={readAgain}>
                Read it again
              </button>
            </p>
          )}
          {!data.canWrite && (
            <p className="muted">
              Writing to the tracker is switched off here, so nothing on this page can be kept. You can still
              draft a specification, check it against the ready conditions and copy it.
            </p>
          )}
          {drafting && spec && (
            <p className="notice">
              This draft is held on this page only, and is lost when you close it.{' '}
              <button
                type="button"
                className="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(asText(spec)).then(() => setCopied(true));
                }}
              >
                Copy the draft as text
              </button>
              {copied && ' Copied.'}
            </p>
          )}
          {!spec && (
            <p className="notice">
              No specification yet.
              {data.descriptionExamples > 0 &&
                ` The slice's examples are the ${data.descriptionExamples} in the ticket's description; starting one here carries them over.`}
            </p>
          )}

          {spec && spec.examples.length > 0 && (
            <ul className="examples" aria-label="Examples">
              {spec.examples.map((example) => (
                <li key={example.id}>
                  <p className="spec-item-head">
                    <span className="key">{example.id}</span>{' '}
                    {example.title && <LinkedText text={example.title} />}
                  </p>
                  <dl className="example">
                    <dt>Given</dt>
                    <dd>
                      <LinkedText text={example.given} />
                    </dd>
                    <dt>When</dt>
                    <dd>
                      <LinkedText text={example.when} />
                    </dd>
                    <dt>Then</dt>
                    <dd>
                      <LinkedText text={example.then} />
                    </dd>
                  </dl>
                  {example.why && (
                    <p className="spec-why">
                      Why: <LinkedText text={example.why} />
                    </p>
                  )}
                  <p className="muted spec-item-foot">
                    {originWords(example.origin)}. {whyButton('example', example.id, example.id, example.why)}{' '}
                    <button
                      type="button"
                      className="button button-quiet"
                      onClick={() => openForm({ form: 'example', edit: example })}
                    >
                      Edit <span className="visually-hidden">{example.id}</span>
                    </button>{' '}
                    {removal(example.id, { type: 'remove-example', id: example.id })}
                  </p>
                </li>
              ))}
            </ul>
          )}

          {spec && spec.outOfScope.length > 0 && (
            <>
              <h3>Out of scope</h3>
              <ul aria-label="Out of scope" className="spec-list">
                {spec.outOfScope.map((item) => (
                  <li key={item.id}>
                    <LinkedText text={item.text} />
                    {item.laterSlice && ` (later: ${item.laterSlice})`}{' '}
                    {item.why && (
                      <span className="spec-why">
                        Why: <LinkedText text={item.why} />{' '}
                      </span>
                    )}
                    {whyButton('out-of-scope', item.id, `out-of-scope line ${item.id}`, item.why)}{' '}
                    {removal(`out-of-scope line ${item.id}`, { type: 'remove-out-of-scope', id: item.id })}
                  </li>
                ))}
              </ul>
            </>
          )}

          {spec && (
            <>
              <h3>Health signals</h3>
              {spec.healthSignals && spec.healthSignals.length > 0 ? (
                <ul aria-label="Health signals" className="spec-list">
                  {spec.healthSignals.map((signal) => (
                    <li key={signal.id}>
                      <LinkedText text={signal.healthy} />{' '}
                      <span className="spec-why">
                        Where to look: <LinkedText text={signal.where} />{' '}
                      </span>
                      {signal.tell && (
                        <span className="spec-why">
                          Told when it is not: <LinkedText text={signal.tell} />{' '}
                        </span>
                      )}
                      {removal(`health signal ${signal.id}`, { type: 'remove-health-signal', id: signal.id })}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No health signals yet. Before this is released, say what healthy looks like and where to
                  look.
                </p>
              )}
            </>
          )}

          {openQuestions.length > 0 && (
            <>
              <h3>Open questions</h3>
              {data.readAt && data.questionAges.length > 0 && (
                <p className="muted">Ages as of {data.readAt.slice(0, 16).replace('T', ' ')} UTC.</p>
              )}
              <ul aria-label="Open questions" className="spec-list">
                {openQuestions.map((question) => (
                  <li key={question.id}>
                    <LinkedText text={question.question} />
                    <span className="muted">
                      {' '}
                      Who would know: {question.whoKnows || 'not said'}. Its answer{' '}
                      {question.changesBuild ? 'would' : 'would not'} change what gets built.
                      {question.drafted &&
                        ` Raised by ${question.drafted.draftedBy}; accepted by ${question.by}.`}
                      {ageOf(question.id) && ` (${ageOf(question.id)}).`}
                    </span>{' '}
                    <button
                      type="button"
                      className="button button-quiet"
                      onClick={() => openForm({ form: 'answer', id: question.id })}
                    >
                      Answer <span className="visually-hidden">{question.id}</span>
                    </button>{' '}
                    {removal(`question ${question.id}`, { type: 'remove-question', id: question.id })}
                  </li>
                ))}
              </ul>
            </>
          )}

          {spec && spec.decisions.length > 0 && (
            <>
              <h3>Decision log</h3>
              <DecisionLog
                decisions={spec.decisions}
                onReplace={(decision) =>
                  openForm({ form: 'decision', replaces: { id: decision.id, day: day(decision.at) } })
                }
              />
            </>
          )}

          {spec && (spec.sessions.length > 0 || spec.activeSession) && (
            <>
              <h3>Sessions</h3>
              {spec.sessions.length > 0 && (
                <ul aria-label="Sessions" className="spec-list">
                  {spec.sessions.slice(-3).map((session) => (
                    <li key={session.endedAt}>
                      <time dateTime={session.endedAt}>{day(session.endedAt)}</time>{' '}
                      {viewsWords(session.views)}{' '}
                      <span className="muted">Names as typed; recorded by {recordedBy(session)}.</span>{' '}
                      {changesWords(session.changes)
                        ? `Changed: ${changesWords(session.changes)}.`
                        : 'No changes to the draft.'}
                      {session.sameReason && ` One person held more than one view: ${session.sameReason}`}
                    </li>
                  ))}
                </ul>
              )}
              {spec.activeSession && (
                <p>
                  A session is open. {viewsWords(spec.activeSession.views)}{' '}
                  <span className="muted">Names as typed; recorded by {spec.activeSession.startedBy}.</span>
                  {spec.activeSession.sameReason &&
                    ` One person holds more than one view: ${spec.activeSession.sameReason}`}{' '}
                  Ending it records what changed in the specification since it began.{' '}
                  <button
                    type="button"
                    className="button"
                    onClick={() => void press({ type: 'end-session' })}
                  >
                    End the session
                  </button>
                </p>
              )}
            </>
          )}

          <h3>Ready to build?</h3>
          <p className="muted">
            {met} of {data.conditions.length} ready conditions are met. This advises: nothing is blocked or
            moved by it.
          </p>
          <ul aria-label="Ready to build?" className="spec-list spec-conditions">
            {data.conditions.map((condition) => (
              <li key={condition.id}>
                <strong>{condition.met ? 'Met' : 'Not met'}:</strong> {CONDITIONS[condition.id]}
                <span className="muted">
                  {' '}
                  <LinkedText text={condition.reason} />
                </span>
                {condition.note && (
                  <span className="spec-note">
                    {' '}
                    <LinkedText text={condition.note} />
                  </span>
                )}
              </li>
            ))}
          </ul>

          {/* Stays while a form is open, so the button that opened it is there to take the focus back. */}
          <p className="spec-actions">
            <button type="button" className="button" onClick={() => openForm({ form: 'example' })}>
              Add an example
            </button>{' '}
            <button type="button" className="button" onClick={() => openForm({ form: 'scope' })}>
              Add an out-of-scope line
            </button>{' '}
            <button type="button" className="button" onClick={() => openForm({ form: 'health' })}>
              Add a health signal
            </button>{' '}
            <button type="button" className="button" onClick={() => openForm({ form: 'question' })}>
              Add an open question
            </button>{' '}
            <button type="button" className="button" onClick={() => openForm({ form: 'decision' })}>
              Record a decision
            </button>{' '}
            {!spec?.activeSession && (
              <>
                <button type="button" className="button" onClick={() => openForm({ form: 'session' })}>
                  Start a three-perspectives session
                </button>{' '}
              </>
            )}
            {spec && spec.examples.length > 0 && (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => void press({ type: 'declare-scenarios' })}
                >
                  I have test scenarios drafted from these examples
                </button>{' '}
              </>
            )}
            {data.gather.available && (
              <button type="button" className="button" onClick={() => openForm({ form: 'gather' })}>
                Gather from sources
              </button>
            )}{' '}
            {data.gather.available && data.accessibilityOffer && (
              <button type="button" className="button" onClick={() => void offerAccessibility()}>
                Accessibility examples
              </button>
            )}
          </p>
          {!data.gather.available && data.gather.reason && <p className="muted">{data.gather.reason}</p>}

          {open?.form === 'example' && (
            <SmallForm
              key={formName(open)}
              {...typedFor(open)}
              fields={exampleFields(open.edit ?? open.offer?.item)}
              submit={
                open.edit
                  ? `Save ${open.edit.id}`
                  : open.offer
                    ? 'Accept this example as changed'
                    : 'Add this example'
              }
              onCancel={closeForm}
              onSubmit={async ({ title = '', given = '', when = '', then = '', why = '' }) => {
                const words = { title, given, when, then };
                // A why is sent with a new example only when one was typed; an edit always says
                // what the form held, so that clearing the field takes the why away.
                const reason = why === '' ? {} : { why };
                if (open.edit) await act({ type: 'edit-example', id: open.edit.id, ...words, why });
                else if (open.offer) {
                  await act({ type: 'add-example', ...words, ...reason, ...draftedOf(open.offer) });
                  withoutOffer(open.offer);
                } else await act({ type: 'add-example', ...words, ...reason });
                closeForm();
              }}
            />
          )}
          {open?.form === 'scope' && (
            <SmallForm
              {...typedFor(open)}
              fields={[
                { name: 'text', label: 'What this slice will not do', long: true, required: true },
                { name: 'laterSlice', label: 'The later slice it belongs to (optional)' },
                { name: 'why', label: 'Why it is out of scope (optional)', long: true },
              ]}
              submit="Add this line"
              onCancel={closeForm}
              onSubmit={async ({ text = '', laterSlice = '', why = '' }) => {
                await act({
                  type: 'add-out-of-scope',
                  text,
                  laterSlice: laterSlice || null,
                  ...(why === '' ? {} : { why }),
                });
                closeForm();
              }}
            />
          )}
          {open?.form === 'health' && (
            <SmallForm
              {...typedFor(open)}
              lead={
                <p className="muted">
                  Up to five. Rangefinder shows where to look and never opens it. A link must start with
                  https://.
                </p>
              }
              fields={[
                { name: 'healthy', label: 'What healthy looks like', long: true, required: true },
                {
                  name: 'where',
                  label: 'Where to look (a name, or a link starting https://)',
                  required: true,
                },
                { name: 'tell', label: 'Who is told when it is not (optional)' },
              ]}
              submit="Add this health signal"
              onCancel={closeForm}
              onSubmit={async ({ healthy = '', where = '', tell = '' }) => {
                await act({ type: 'add-health-signal', healthy, where, tell });
                closeForm();
              }}
            />
          )}
          {open?.form === 'why' && (
            <SmallForm
              key={formName(open)}
              {...typedFor(open)}
              lead={
                <p className="muted">
                  A reason, not another requirement: it lets a person or an agent tell when following the
                  letter would defeat the purpose. Changing it does not change the example. Saved blank, the
                  why is taken away.
                </p>
              }
              fields={[
                {
                  name: 'why',
                  label: 'Why: the rule, the risk, the cost or the number it serves',
                  long: true,
                  initial: open.current,
                },
              ]}
              submit="Save the why"
              onCancel={closeForm}
              onSubmit={async ({ why = '' }) => {
                await act({ type: 'set-why', on: open.on, id: open.id, why });
                closeForm();
              }}
            />
          )}
          {open?.form === 'question' && (
            <SmallForm
              key={formName(open)}
              {...typedFor(open)}
              fields={[
                {
                  name: 'question',
                  label: 'What has not been decided',
                  long: true,
                  required: true,
                  initial: open.offer?.item.question ?? '',
                },
                {
                  name: 'whoKnows',
                  label: 'Who would know',
                  initial: open.offer?.kind === 'gap' ? open.offer.item.whoWouldKnow : '',
                },
              ]}
              // The person's own choice, carried over only if they had already made it on the offer.
              choice={{
                legend: CHANGES_BUILD,
                initial: open.offer ? (choices[open.offer.id] ?? null) : null,
              }}
              submit={open.offer ? 'Accept this question as changed' : 'Add this question'}
              onCancel={closeForm}
              onSubmit={async ({ question = '', whoKnows = '' }, changesBuild) => {
                const offer = open.offer;
                await act({
                  type: 'add-question',
                  question,
                  whoKnows,
                  changesBuild,
                  ...(offer ? draftedOf(offer) : {}),
                });
                if (offer) withoutOffer(offer);
                closeForm();
              }}
            />
          )}
          {(open?.form === 'decision' || open?.form === 'answer') && (
            <SmallForm
              key={formName(open)}
              {...typedFor(open)}
              lead={
                open.form === 'answer' ? (
                  <>
                    <p className="muted">
                      Answering {open.id} records a decision in the log, in your name. Whoever puts their name
                      to it is responsible for it.
                    </p>
                    <p className="muted">{SAY_WHY}</p>
                  </>
                ) : open.replaces ? (
                  <>
                    <p className="muted">
                      The decision of {open.replaces.day} stays in the log as it was written, shown as
                      replaced. What you record here stands in its place, in your name.
                    </p>
                    <p className="muted">{SAY_WHY}</p>
                  </>
                ) : (
                  <p className="muted">{SAY_WHY}</p>
                )
              }
              fields={[
                {
                  name: 'what',
                  label: 'What was decided',
                  long: true,
                  required: true,
                  initial: open.form === 'decision' ? (open.offer?.item.what ?? '') : '',
                },
                {
                  name: 'why',
                  label: 'Why',
                  long: true,
                  initial: open.form === 'decision' ? (open.offer?.item.why ?? '') : '',
                },
                ...undoFields,
              ]}
              submit={
                open.form === 'decision' && open.offer
                  ? 'Accept this decision as changed'
                  : 'Record the decision'
              }
              onCancel={closeForm}
              onSubmit={async ({ what = '', why = '', undo = '', lead = '' }) => {
                const weighed = decisionWeight({
                  why,
                  undo: undoOf(undo),
                  lead,
                });
                if (!weighed.ok) throw new FormRefused(weighed.reason);
                if (open.form === 'answer')
                  await act({ type: 'answer-question', id: open.id, what, why: weighed.why });
                else {
                  const offer = open.offer;
                  await act({
                    type: 'add-decision',
                    what,
                    why: weighed.why,
                    ...(offer ? draftedOf(offer) : {}),
                    ...(open.replaces ? { replaces: open.replaces.id } : {}),
                  });
                  if (offer) withoutOffer(offer);
                }
                closeForm();
              }}
            />
          )}
          {open?.form === 'session' && (
            <SmallForm
              {...typedFor(open)}
              lead={
                <p className="muted">
                  Name who holds each view. The names are shown as you type them, and the session is recorded
                  as entered by you. It stays open while you work on the specification; ending it records what
                  changed.
                </p>
              }
              fields={[
                { name: 'business', label: 'Business view', required: true },
                { name: 'technical', label: 'Technical view', required: true },
                { name: 'testing', label: 'Testing view', required: true },
                { name: 'design', label: 'Design view (only when a screen is involved)' },
                { name: 'sameReason', label: 'If one person holds more than one view, why' },
              ]}
              submit="Start the session"
              onCancel={closeForm}
              onSubmit={async ({
                business = '',
                technical = '',
                testing = '',
                design = '',
                sameReason = '',
              }) => {
                await act({
                  type: 'start-session',
                  business,
                  technical,
                  testing,
                  design: design || null,
                  sameReason: sameReason || null,
                });
                closeForm();
              }}
            />
          )}
          {open?.form === 'gather' && (
            <GatherForm
              gather={data.gather}
              {...typedFor(open)}
              onCancel={closeForm}
              onGather={async (body) => {
                const result = await request(`${base}/gather`, SpecifyGatherResponseSchema, {
                  ...body,
                  // Where nothing can be kept, the model is asked about the draft this page holds.
                  ...(drafting ? { specification: data.specification } : {}),
                });
                delete held.typed.gather;
                held.choices = {};
                setChoicesState({});
                setGathered({ result, offers: offersOf(result) });
                setOpen(null);
                requestAnimationFrame(() => offersHeading.current?.focus());
              }}
            />
          )}

          {gathered && (
            <div className="spec-offers">
              <h3 ref={offersHeading} tabIndex={-1}>
                Offered by {gathered.result.draftedBy}
              </h3>
              <p className="muted">
                Nothing here is in the specification. Each item is added only when you accept it, in your
                name: read it as you would a colleague's draft.
                {offers.length === 0 && ' Nothing is left to decide on.'}
              </p>
              {gathered.result.notices.length > 0 && (
                <ul className="muted">
                  {gathered.result.notices.map((notice) => (
                    <li key={notice}>{notice}</li>
                  ))}
                </ul>
              )}
              {offered('example').length > 0 && (
                <ul className="examples" aria-label="Offered examples">
                  {offered('example').map((offer) => (
                    <li key={offer.id}>
                      <p className="spec-item-head">{offer.item.title}</p>
                      <dl className="example">
                        <dt>Given</dt>
                        <dd>{offer.item.given}</dd>
                        <dt>When</dt>
                        <dd>{offer.item.when}</dd>
                        <dt>Then</dt>
                        <dd>{offer.item.then}</dd>
                      </dl>
                      {offer.item.passage === '' ? (
                        <p className="muted spec-cited">
                          Drafted from the slice and the label of its design, not from a source. Check it with
                          assistive tools before you rely on it.
                        </p>
                      ) : (
                        <Cited
                          sources={gathered.result.sources}
                          item={offer.item}
                          found={offer.item.verbatim}
                        />
                      )}
                      {offerButtons(offer, () => openForm({ form: 'example', offer }))}
                    </li>
                  ))}
                </ul>
              )}
              {decisionsFound.length > 0 && (
                <>
                  <h4>Already decided, the sources say</h4>
                  <ul aria-label="Offered decisions" className="spec-list">
                    {decisionsFound.map(decisionRow)}
                  </ul>
                </>
              )}
              {offered('gap').length > 0 && (
                <>
                  <h4>Not decided, and who would know</h4>
                  <ul aria-label="Not decided, and who would know" className="spec-list">
                    {offered('gap').map((offer) => (
                      <li key={offer.id}>
                        {offer.item.question}{' '}
                        <span className="muted">Who would know: {offer.item.whoWouldKnow || 'not said'}</span>
                        {buildChoice(offer)}
                        {offerButtons(offer, () => openForm({ form: 'question', offer }))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {/*
                Three kinds of question, each under its own heading and each accepted the same
                way: as one open question, by one person. None is ever applied for them.
              */}
              {(
                [
                  [undefined, 'What a sceptical tester would ask', null],
                  [
                    'state',
                    'The states nobody drew',
                    'States and cases the examples imply and none of them covers. Each is a question: what should happen there is for people to say.',
                  ],
                  [
                    'decision-record',
                    'Against a decision record of the feature',
                    'Where an example or a decision here appears to go against a decision record linked on the feature.',
                  ],
                ] as const
              ).map(([kind, heading, words]) => {
                const of = offered('challenge').filter((offer) => offer.item.kind === kind);
                if (of.length === 0) return null;
                return (
                  <Fragment key={heading}>
                    <h4>{heading}</h4>
                    {words && <p className="muted">{words}</p>}
                    <ul aria-label={heading} className="spec-list">
                      {of.map((offer) => (
                        <li key={offer.id}>
                          {offer.item.question}
                          {offer.item.about && <span className="muted"> (about {offer.item.about})</span>}{' '}
                          {offer.item.record && (
                            <span className="muted">
                              Decision record: {offer.item.record}. Only its label was given to the agent: the
                              record itself was not read.{' '}
                            </span>
                          )}
                          <span className="muted">Who would know: not said</span>
                          {buildChoice(offer)}
                          {offerButtons(offer, () => openForm({ form: 'question', offer }))}
                        </li>
                      ))}
                    </ul>
                  </Fragment>
                );
              })}
              {decisionsNotFound.length > 0 && (
                <details className="spec-quiet">
                  <summary>Not found in your sources ({decisionsNotFound.length})</summary>
                  <p className="muted">
                    The agent offered these as already decided, but the words it quoted were not found in the
                    source it named. It may be its own answer dressed as a decision. Check the source yourself
                    before you accept one.
                  </p>
                  <ul aria-label="Decisions not found in your sources" className="spec-list">
                    {decisionsNotFound.map(decisionRow)}
                  </ul>
                </details>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The newest few decisions; the rest are a press away, so a long log does not bury the page. */
function DecisionLog({
  decisions,
  onReplace,
}: {
  decisions: Specification['decisions'];
  /** A decision is never edited: one that stands can have another recorded in its place. */
  onReplace: (decision: Specification['decisions'][number]) => void;
}) {
  const SHOWN = 5;
  const newest = decisions.slice(-SHOWN).reverse();
  const older = decisions.slice(0, -SHOWN).reverse();
  const row = (decision: Specification['decisions'][number]) => {
    const later = decisions.find((one) => one.replaces === decision.id);
    const earlier = decisions.find((one) => one.id === decision.replaces);
    return (
      <li key={decision.id} className={later ? 'spec-replaced' : undefined}>
        {later && <strong>Replaced on {day(later.at)} by a later decision. </strong>}
        <time dateTime={decision.at}>{day(decision.at)}</time> <LinkedText text={decision.what} />
        {decision.why && (
          <>
            {' '}
            Why: <LinkedText text={decision.why} />
          </>
        )}
        {decisionLacksReason(decision) && <strong> No reason given.</strong>}{' '}
        <span className="muted">
          Decided by {decision.by}
          {decision.drafted && `, from a draft by ${decision.drafted.draftedBy}`}
          {earlier && `. Replaces the decision of ${day(earlier.at)} (${earlier.what.slice(0, 80)}).`}
        </span>
        {!later && (
          <>
            {' '}
            <button type="button" className="button button-quiet" onClick={() => onReplace(decision)}>
              Replace <span className="visually-hidden">the decision of {day(decision.at)}</span>
            </button>
          </>
        )}
      </li>
    );
  };
  return (
    <>
      <ul aria-label="Decision log" className="spec-list">
        {newest.map(row)}
      </ul>
      {older.length > 0 && (
        <details>
          <summary>
            {older.length} earlier {older.length === 1 ? 'decision' : 'decisions'}
          </summary>
          <ul aria-label="Earlier decisions" className="spec-list">
            {older.map(row)}
          </ul>
        </details>
      )}
    </>
  );
}
