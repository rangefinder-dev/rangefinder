import {
  changesWords,
  GATHER_BOUNDS,
  type ReadyCondition,
  type SpecExample,
  type Specification,
  type SpecifyGatherResponse,
  SpecifyGatherResponseSchema,
  type SpecifyPageResponse,
  SpecifyPageResponseSchema,
  type SpecOperation,
  type SpecOrigin,
  type SpecViews,
} from '@rangefinder-dev/core/model';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { errorMessage, Loading, useLoad } from './load';
import { useModules } from './modules';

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
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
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

const CHANGED = 'The specification has changed since you opened it. Read it again before you change it.';

function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong';
  if (error.code === 'specification_changed') return CHANGED;
  if (error.code === 'writes_off') return 'Writing to the tracker is switched off for this deployment.';
  if (error.code === 'bad_request') {
    return 'That could not be taken as written: each part is one line of plain text, of at most 600 characters.';
  }
  if (error.code === 'too_large') return 'That is more than can be sent in one go. Give less.';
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
};

function originWords(origin: SpecOrigin): string {
  if (origin.kind === 'description') return "From the ticket's description";
  if (origin.kind === 'person') return `Written by ${origin.by} on ${day(origin.at)}`;
  return `Drafted by ${origin.draftedBy}${origin.source ? ` from ${origin.source}` : ''}; accepted by ${origin.acceptedBy} on ${day(origin.acceptedAt)}`;
}

function viewsWords(views: SpecViews): string {
  return `Business: ${views.business}. Technical: ${views.technical}. Testing: ${views.testing}.${views.design ? ` Design: ${views.design}.` : ''}`;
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
    );
  }
  if (spec.outOfScope.length > 0) {
    lines.push('', 'Out of scope');
    for (const item of spec.outOfScope) {
      lines.push(`- ${item.text}${item.laterSlice ? ` (later: ${item.laterSlice})` : ''}`);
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
      lines.push(
        `- ${day(decision.at)} ${decision.what}${decision.why ? ` Why: ${decision.why}` : ''} (${decision.by})`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

interface Field {
  name: string;
  label: string;
  /** Several lines to type in; what is sent is one line all the same. */
  long?: boolean;
  required?: boolean;
  initial?: string;
}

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
  checkbox,
}: {
  fields: Field[];
  submit: string;
  /** Resolves when the act is done; rejects with what to say. */
  onSubmit: (values: Record<string, string>, checked: boolean) => Promise<void>;
  onCancel: () => void;
  lead?: ReactNode;
  checkbox?: { label: string; initial: boolean };
}) {
  const id = useId();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.initial ?? ''])),
  );
  const [checked, setChecked] = useState(checkbox?.initial ?? false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const missing = fields.find((field) => field.required && oneLine(values[field.name] ?? '') === '');
    if (missing) {
      setFailure(`${missing.label} is needed.`);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await onSubmit(
        Object.fromEntries(fields.map((field) => [field.name, oneLine(values[field.name] ?? '')])),
        checked,
      );
    } catch (error) {
      setFailure(explain(error));
      setBusy(false);
    }
  };
  return (
    <form className="decision spec-form" onSubmit={send}>
      {lead}
      {fields.map((field) => (
        <div key={field.name}>
          <label htmlFor={`${id}-${field.name}`}>{field.label}</label>
          {field.long ? (
            <textarea
              id={`${id}-${field.name}`}
              rows={2}
              value={values[field.name] ?? ''}
              onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
            />
          ) : (
            <input
              id={`${id}-${field.name}`}
              type="text"
              className="spec-input"
              value={values[field.name] ?? ''}
              onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
            />
          )}
        </div>
      ))}
      {checkbox && (
        <p>
          <input
            id={`${id}-check`}
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />{' '}
          <label htmlFor={`${id}-check`} className="spec-inline-label">
            {checkbox.label}
          </label>
        </p>
      )}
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
  initial?: Partial<Pick<SpecExample, 'title' | 'given' | 'when' | 'then'>>,
): Field[] => [
  { name: 'title', label: 'Title (optional)', initial: initial?.title ?? '' },
  { name: 'given', label: 'Given', long: true, initial: initial?.given ?? '' },
  { name: 'when', label: 'When', long: true, initial: initial?.when ?? '' },
  { name: 'then', label: 'Then', long: true, initial: initial?.then ?? '' },
];

type Drafted = { draftedBy: string; source: string | null };

/** One thing a model offered, with what accepting it would do. */
type Offer =
  | { id: string; kind: 'example'; name: string; item: SpecifyGatherResponse['examples'][number] }
  | { id: string; kind: 'decision'; name: string; item: SpecifyGatherResponse['decisions'][number] }
  | { id: string; kind: 'gap'; name: string; item: SpecifyGatherResponse['undecided'][number] }
  | { id: string; kind: 'challenge'; name: string; item: SpecifyGatherResponse['challenges'][number] };

/** Which form is open. One at a time: a page with several half-filled forms loses people. */
type Open =
  | null
  | { form: 'example'; edit?: SpecExample; offer?: Offer & { kind: 'example' } }
  | { form: 'scope' }
  | { form: 'question'; offer?: Offer & { kind: 'gap' | 'challenge' } }
  | { form: 'decision'; offer?: Offer & { kind: 'decision' } }
  | { form: 'answer'; id: string }
  | { form: 'session' }
  | { form: 'gather' };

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
}: {
  gather: SpecifyPageResponse['gather'];
  onGather: (body: { pasted: unknown[]; files: unknown[]; links: string[] }) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [pasted, setPasted] = useState('');
  const [links, setLinks] = useState('');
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
        <textarea id={`${id}-pasted`} rows={5} value={pasted} onChange={(e) => setPasted(e.target.value)} />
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
          <textarea id={`${id}-links`} rows={2} value={links} onChange={(e) => setLinks(e.target.value)} />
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
}: {
  sources: SpecifyGatherResponse['sources'];
  item: { source: number; passage: string; verbatim: boolean };
}) {
  const source = sources.find((one) => one.number === item.source);
  return (
    <p className="muted spec-cited">
      From source {item.source}
      {source ? ` (${source.label})` : ''}: "{item.passage}"
      {!item.verbatim && '. These words were not found in that source: check it before you accept.'}
    </p>
  );
}

function offersOf(result: SpecifyGatherResponse): Offer[] {
  return [
    ...result.examples.map((item, i) => ({
      id: `e${i}`,
      kind: 'example' as const,
      name: `example: ${item.title || item.when}`,
      item,
    })),
    ...result.decisions.map((item, i) => ({
      id: `d${i}`,
      kind: 'decision' as const,
      name: `decision: ${item.what}`,
      item,
    })),
    ...result.undecided.map((item, i) => ({
      id: `g${i}`,
      kind: 'gap' as const,
      name: `question: ${item.question}`,
      item,
    })),
    ...result.challenges.map((item, i) => ({
      id: `c${i}`,
      kind: 'challenge' as const,
      name: `question: ${item.question}`,
      item,
    })),
  ];
}

export function SliceSpecification({
  sliceKey,
  onRecorded,
}: {
  sliceKey: string;
  /** Something was recorded for the slice from here that its gate log will show. */
  onRecorded?: (() => void) | undefined;
}) {
  const on = useModules()?.specify === true;
  if (!on) return null;
  return <SpecificationSection sliceKey={sliceKey} onRecorded={onRecorded} />;
}

function SpecificationSection({
  sliceKey,
  onRecorded,
}: {
  sliceKey: string;
  onRecorded?: (() => void) | undefined;
}) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/specify`;
  const load = useCallback(() => request(base, SpecifyPageResponseSchema), [base]);
  const { state, retry } = useLoad(load);
  /** What the last act came back with: the kept specification, or the draft this page holds. */
  const [fresh, setFresh] = useState<SpecifyPageResponse | null>(null);
  /** True once an act has been applied to a draft held here, where nothing can be kept. */
  const [drafting, setDrafting] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [gathered, setGathered] = useState<{ result: SpecifyGatherResponse; offers: Offer[] } | null>(null);
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const offersHeading = useRef<HTMLHeadingElement>(null);
  /** What had the focus when a form was opened: it takes it back when the form goes. */
  const opener = useRef<HTMLElement | null>(null);
  const data = fresh ?? (state.status === 'loaded' ? state.data : null);

  const openForm = (next: Open) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFailure(null);
    setOpen(next);
  };
  /** Set when a form has just been closed: the focus is then put back once the page has settled. */
  const [closed, setClosed] = useState(0);
  const closeForm = () => {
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
        setFresh(
          await request(`${base}/try`, SpecifyPageResponseSchema, {
            specification: data.specification,
            operation,
          }),
        );
        setDrafting(true);
      }
      setCopied(false);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'specification_changed') setChanged(true);
      throw error;
    }
  };
  /** An act from a button with no form of its own: what goes wrong is said at the top of the section. */
  const press = async (operation: SpecOperation) => {
    setFailure(null);
    try {
      await act(operation);
    } catch (error) {
      setFailure(explain(error));
    }
  };
  const dropOffer = (offer: Offer) => {
    setGathered((now) => now && { ...now, offers: now.offers.filter((one) => one.id !== offer.id) });
    requestAnimationFrame(() => offersHeading.current?.focus());
  };
  const draftedOf = (offer: Offer): Drafted => {
    const result = gathered?.result;
    const source =
      offer.kind === 'example' || offer.kind === 'decision'
        ? (result?.sources.find((one) => one.number === offer.item.source)?.label ?? null)
        : null;
    return {
      draftedBy: (result?.draftedBy ?? 'a model').slice(0, 80),
      source: source?.slice(0, 200) ?? null,
    };
  };
  /** What accepting an offer as it stands does: exactly one operation, for exactly that item. */
  const operationOf = (offer: Offer): SpecOperation => {
    const drafted = draftedOf(offer);
    if (offer.kind === 'example') {
      const { title, given, when, then } = offer.item;
      return { type: 'add-example', title, given, when, then, drafted };
    }
    if (offer.kind === 'decision') {
      return { type: 'add-decision', what: offer.item.what, why: offer.item.why, drafted };
    }
    if (offer.kind === 'gap') {
      return {
        type: 'add-question',
        question: offer.item.question,
        whoKnows: offer.item.whoWouldKnow,
        changesBuild: offer.item.changesBuild,
        drafted,
      };
    }
    // A tester's question holds the slice back only if a person says its answer would change the build.
    return {
      type: 'add-question',
      question: offer.item.question,
      whoKnows: '',
      changesBuild: false,
      drafted,
    };
  };
  const accept = async (offer: Offer) => {
    setFailure(null);
    try {
      await act(operationOf(offer));
      dropOffer(offer);
    } catch (error) {
      setFailure(explain(error));
    }
  };

  const spec = data?.specification ?? null;
  const openQuestions = spec?.openQuestions.filter((question) => question.state === 'open') ?? [];
  const met = data?.conditions.filter((condition) => condition.met).length ?? 0;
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

  const offerButtons = (offer: Offer, edit: () => void) => (
    <p className="spec-actions">
      <button
        type="button"
        className="button"
        aria-label={`Accept ${offer.name}`}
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
  const offersOfKind = <K extends Offer['kind']>(kind: K) =>
    (gathered?.offers ?? []).filter((offer): offer is Offer & { kind: K } => offer.kind === kind);

  return (
    <section>
      <h2 ref={heading} tabIndex={-1}>
        Specification
      </h2>
      {state.status === 'loading' && !fresh && <Loading>Loading the specification</Loading>}
      {state.status === 'failed' && !fresh && (
        <p className="muted">
          {errorMessage(state.error)}{' '}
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
              This draft is held on this page only, and is lost when you leave it.{' '}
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
                  <p className="muted spec-item-foot">
                    {originWords(example.origin)}.{' '}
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
                    {removal(`out-of-scope line ${item.id}`, { type: 'remove-out-of-scope', id: item.id })}
                  </li>
                ))}
              </ul>
            </>
          )}

          {openQuestions.length > 0 && (
            <>
              <h3>Open questions</h3>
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
              <DecisionLog decisions={spec.decisions} />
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
                  A session is open. {viewsWords(spec.activeSession.views)}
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
            {met} of 5 ready conditions are met. This advises: nothing is blocked or moved by it.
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
            )}
          </p>
          {!data.gather.available && data.gather.reason && <p className="muted">{data.gather.reason}</p>}

          {open?.form === 'example' && (
            <SmallForm
              key={open.edit?.id ?? open.offer?.id ?? 'new'}
              fields={exampleFields(open.edit ?? open.offer?.item)}
              submit={
                open.edit
                  ? `Save ${open.edit.id}`
                  : open.offer
                    ? 'Accept this example as changed'
                    : 'Add this example'
              }
              onCancel={closeForm}
              onSubmit={async ({ title = '', given = '', when = '', then = '' }) => {
                const words = { title, given, when, then };
                if (open.edit) await act({ type: 'edit-example', id: open.edit.id, ...words });
                else if (open.offer) {
                  const offer = open.offer;
                  await act({ type: 'add-example', ...words, drafted: draftedOf(offer) });
                  setGathered(
                    (now) => now && { ...now, offers: now.offers.filter((one) => one.id !== offer.id) },
                  );
                } else await act({ type: 'add-example', ...words });
                closeForm();
              }}
            />
          )}
          {open?.form === 'scope' && (
            <SmallForm
              fields={[
                { name: 'text', label: 'What this slice will not do', long: true, required: true },
                { name: 'laterSlice', label: 'The later slice it belongs to (optional)' },
              ]}
              submit="Add this line"
              onCancel={closeForm}
              onSubmit={async ({ text = '', laterSlice = '' }) => {
                await act({ type: 'add-out-of-scope', text, laterSlice: laterSlice || null });
                closeForm();
              }}
            />
          )}
          {open?.form === 'question' && (
            <SmallForm
              key={open.offer?.id ?? 'new'}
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
              checkbox={{
                label: 'Its answer would change what gets built',
                initial: open.offer?.kind === 'gap' ? open.offer.item.changesBuild : !open.offer,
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
                  ...(offer ? { drafted: draftedOf(offer) } : {}),
                });
                if (offer) {
                  setGathered(
                    (now) => now && { ...now, offers: now.offers.filter((one) => one.id !== offer.id) },
                  );
                }
                closeForm();
              }}
            />
          )}
          {(open?.form === 'decision' || open?.form === 'answer') && (
            <SmallForm
              key={open.form === 'answer' ? open.id : (open.offer?.id ?? 'new')}
              lead={
                open.form === 'answer' ? (
                  <p className="muted">
                    Answering {open.id} records a decision in the log, in your name. Whoever puts their name
                    to it is responsible for it.
                  </p>
                ) : undefined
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
              ]}
              submit={
                open.form === 'decision' && open.offer
                  ? 'Accept this decision as changed'
                  : 'Record the decision'
              }
              onCancel={closeForm}
              onSubmit={async ({ what = '', why = '' }) => {
                if (open.form === 'answer') await act({ type: 'answer-question', id: open.id, what, why });
                else {
                  const offer = open.offer;
                  await act({
                    type: 'add-decision',
                    what,
                    why,
                    ...(offer ? { drafted: draftedOf(offer) } : {}),
                  });
                  if (offer) {
                    setGathered(
                      (now) => now && { ...now, offers: now.offers.filter((one) => one.id !== offer.id) },
                    );
                  }
                }
                closeForm();
              }}
            />
          )}
          {open?.form === 'session' && (
            <SmallForm
              lead={
                <p className="muted">
                  Name who holds each view. The session stays open while you work on the specification; ending
                  it records what changed.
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
              onCancel={closeForm}
              onGather={async (body) => {
                const result = await request(`${base}/gather`, SpecifyGatherResponseSchema, {
                  ...body,
                  // Where nothing can be kept, the model is asked about the draft this page holds.
                  ...(drafting ? { specification: data.specification } : {}),
                });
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
                {gathered.offers.length === 0 && ' Nothing is left to decide on.'}
              </p>
              {gathered.result.notices.length > 0 && (
                <ul className="muted">
                  {gathered.result.notices.map((notice) => (
                    <li key={notice}>{notice}</li>
                  ))}
                </ul>
              )}
              {offersOfKind('example').length > 0 && (
                <ul className="examples" aria-label="Offered examples">
                  {offersOfKind('example').map((offer) => (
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
                      <Cited sources={gathered.result.sources} item={offer.item} />
                      {offerButtons(offer, () => openForm({ form: 'example', offer }))}
                    </li>
                  ))}
                </ul>
              )}
              {offersOfKind('decision').length > 0 && (
                <>
                  <h4>Already decided, the sources say</h4>
                  <ul aria-label="Offered decisions" className="spec-list">
                    {offersOfKind('decision').map((offer) => (
                      <li key={offer.id}>
                        {offer.item.what}
                        {offer.item.why && ` Why: ${offer.item.why}`}
                        <Cited sources={gathered.result.sources} item={offer.item} />
                        {offerButtons(offer, () => openForm({ form: 'decision', offer }))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {offersOfKind('gap').length > 0 && (
                <>
                  <h4>Not decided, and who would know</h4>
                  <ul aria-label="Not decided, and who would know" className="spec-list">
                    {offersOfKind('gap').map((offer) => (
                      <li key={offer.id}>
                        {offer.item.question}{' '}
                        <span className="muted">Who would know: {offer.item.whoWouldKnow || 'not said'}</span>
                        {offerButtons(offer, () => openForm({ form: 'question', offer }))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {offersOfKind('challenge').length > 0 && (
                <>
                  <h4>What a sceptical tester would ask</h4>
                  <ul aria-label="What a sceptical tester would ask" className="spec-list">
                    {offersOfKind('challenge').map((offer) => (
                      <li key={offer.id}>
                        {offer.item.question}
                        {offer.item.about && <span className="muted"> (about {offer.item.about})</span>}
                        {offerButtons(offer, () => openForm({ form: 'question', offer }))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The newest few decisions; the rest are a press away, so a long log does not bury the page. */
function DecisionLog({ decisions }: { decisions: Specification['decisions'] }) {
  const SHOWN = 5;
  const newest = decisions.slice(-SHOWN).reverse();
  const older = decisions.slice(0, -SHOWN).reverse();
  const row = (decision: Specification['decisions'][number]) => (
    <li key={decision.id}>
      <time dateTime={decision.at}>{day(decision.at)}</time> <LinkedText text={decision.what} />
      {decision.why && (
        <>
          {' '}
          Why: <LinkedText text={decision.why} />
        </>
      )}{' '}
      <span className="muted">
        Decided by {decision.by}
        {decision.drafted && `, from a draft by ${decision.drafted.draftedBy}`}
      </span>
    </li>
  );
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
