import {
  type FeatureShapeResponse,
  FeatureShapeResponseSchema,
  isLinkUrl,
  linkCheckSaid,
  MAX_SHAPE_LABEL,
  MAX_SHAPE_NAME,
  MAX_SHAPE_NONE_NEEDED,
  MAX_SHAPE_URL,
  MAX_TIME_BOX_DAYS,
  type ShapeResponse,
  ShapeResponseSchema,
  solutionDesignPrompt,
} from '@rangefinder-dev/core/model';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import type { z } from 'zod';
import { ApiError } from './api';
import { CopyPrompt } from './CopyPrompt';
import { forgetAfterWrite } from './cache';
import { errorMessage, useLoad } from './load';
import { useModules } from './modules';
import { heedNotice, shownHeaders } from './slice-shown';

/*
 * Shape: between slicing and specifying, a designer and a technical lead work out what a slice
 * looks like and how it will be built. What is kept of that is small, and all of it is here: a
 * link to the design and one to the solution design (or a line saying why none is needed), the
 * two names, and the feature's journey and decision records.
 *
 * A link is shown as a link and nothing more. This page never reads what one points at, and
 * neither does the server. Every act is one person's, on one thing, when its button is pressed.
 */

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const day = (at: string): string => at.slice(0, 10);

class Refused extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
  ) {
    super(status, code);
  }
}

async function request<S extends z.ZodType>(schema: S, path: string, body?: unknown): Promise<z.infer<S>> {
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
    throw new Refused(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 600) : null,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

const NOT_HTTPS = 'A link is an https address, such as https://example.com/page.';
const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so the shape cannot be kept.',
  bad_request: `That could not be kept as it was typed. A link is an https address of at most ${MAX_SHAPE_URL} characters; a label or a name is one line of at most ${MAX_SHAPE_LABEL}.`,
};
function explain(error: unknown): string {
  if (error instanceof Refused && error.reason) return error.reason;
  if (error instanceof ApiError) return SAID[error.code] ?? errorMessage(error);
  return 'That could not be done just now.';
}

/** A link out, as text a person typed: it opens in a new tab and says so. Never markup, never fetched. */
function Out({ link }: { link: { url: string; label?: string | undefined } }) {
  const name = link.label ?? link.url;
  if (!isLinkUrl(link.url)) return <>{name}</>;
  return (
    <a href={link.url} target="_blank" rel="noreferrer noopener" aria-label={`${name} (opens in a new tab)`}>
      {name}
    </a>
  );
}

type Check = { checkedOn: string; checkedBy: string } | undefined;

/**
 * When a linked document was last checked against the code or the system, as a person recorded
 * it, and the form to record a check. Nothing is sent until the button is pressed.
 */
function LinkChecked({
  link,
  check,
  canWrite,
  onRecord,
}: {
  link: { url: string; label?: string | undefined };
  check: Check;
  canWrite: boolean;
  onRecord: (body: unknown) => Promise<string | null>;
}) {
  const id = useId();
  const [on, setOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [by, setBy] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const name = oneLine(by);
    setFailure(
      await onRecord({
        type: 'record-link-check',
        url: link.url,
        checkedOn: on.trim(),
        ...(name !== '' ? { checkedBy: name } : {}),
      }),
    );
    setBusy(false);
  };
  return (
    <>
      <p className="muted">
        <span>{linkCheckSaid(check)}</span>{' '}
        <span>
          Rangefinder does not read this link, so it cannot check the document itself: this is what a person
          recorded.
        </span>
      </p>
      {canWrite && (
        <form onSubmit={(event) => void submit(event)}>
          <fieldset aria-label={`Record a check of ${link.label ?? link.url}`} className="inline-form">
            <label htmlFor={`${id}-on`}>Checked on</label>{' '}
            <input
              id={`${id}-on`}
              type="text"
              inputMode="numeric"
              maxLength={10}
              value={on}
              onChange={(event) => setOn(event.target.value)}
            />{' '}
            <label htmlFor={`${id}-by`}>By (left empty: you)</label>{' '}
            <input
              id={`${id}-by`}
              type="text"
              maxLength={MAX_SHAPE_NAME}
              value={by}
              onChange={(event) => setBy(event.target.value)}
            />{' '}
            <button type="submit" className="button" disabled={busy}>
              Record this check
            </button>
            {failure && (
              <p className="field-error" role="alert">
                {failure}
              </p>
            )}
          </fieldset>
        </form>
      )}
    </>
  );
}

/** What a form is for: which act it sends, and what it asks. */
type Open =
  | { form: 'link'; said: string; make: (url: string, label: string | undefined) => unknown; feature?: true }
  | { form: 'line'; label: string; button: string; max: number; make: (text: string) => unknown };

function ActForm({
  open,
  busy,
  failure,
  onSend,
  onCancel,
}: {
  open: Open;
  busy: boolean;
  failure: string | null;
  onSend: (body: unknown, feature: boolean) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (open.form === 'link') {
      const url = first.trim();
      if (!isLinkUrl(url) || url.length > MAX_SHAPE_URL) {
        setSaid(NOT_HTTPS);
        return;
      }
      setSaid(null);
      const label = oneLine(second);
      onSend(open.make(url, label === '' ? undefined : label), open.feature === true);
      return;
    }
    setSaid(null);
    onSend(open.make(oneLine(first)), false);
  };
  return (
    <form className="decision spec-form" onSubmit={send}>
      {open.form === 'link' ? (
        <>
          <p className="muted">
            The address is kept as a note on the ticket and shown here as a link. Nothing reads the page it
            points at.
          </p>
          <div>
            <label htmlFor={`${id}-a`}>Address of the {open.said} (https)</label>
            <input
              id={`${id}-a`}
              type="text"
              inputMode="url"
              maxLength={MAX_SHAPE_URL * 2}
              value={first}
              onChange={(event) => setFirst(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor={`${id}-b`}>Short label (optional)</label>
            <input
              id={`${id}-b`}
              type="text"
              maxLength={MAX_SHAPE_LABEL}
              value={second}
              onChange={(event) => setSecond(event.target.value)}
            />
          </div>
        </>
      ) : (
        <div>
          <label htmlFor={`${id}-a`}>{open.label}</label>
          <input
            id={`${id}-a`}
            type="text"
            maxLength={open.max}
            value={first}
            onChange={(event) => setFirst(event.target.value)}
          />
        </div>
      )}
      {(said ?? failure) && (
        <p role="alert" className="notice notice-error">
          {said ?? failure}
        </p>
      )}
      <p>
        <button type="submit" className="button" aria-disabled={busy}>
          {open.form === 'link' ? 'Keep this link' : open.button}
        </button>{' '}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** Part of Specify: with the module off the section is not there, and nothing is asked for. */
export function SliceShape(props: { sliceKey: string; onRecorded?: () => void }) {
  const on = useModules()?.specify === true;
  if (!on) return null;
  return <ShapeSection {...props} />;
}

function ShapeSection({
  sliceKey,
  onRecorded,
}: {
  sliceKey: string;
  /** Told when something was kept, so that the gate log on the page reads again. */
  onRecorded?: () => void;
}) {
  const path = `/api/slices/${encodeURIComponent(sliceKey)}/shape`;
  const load = useCallback(() => request(ShapeResponseSchema, path), [path]);
  const { state } = useLoad(load);
  const [written, setWritten] = useState<ShapeResponse | null>(null);
  const [feature, setFeature] = useState<FeatureShapeResponse | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Another slice: nothing of the last one stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the slice
  useEffect(() => {
    setWritten(null);
    setFeature(null);
    setOpen(null);
    setFailure(null);
  }, [path]);

  // Nothing until the answer is in; and a section that is not there (the module is off) or
  // cannot be read says nothing at all: the rest of the slice's page stands without it.
  const data = written ?? (state.status === 'loaded' ? state.data : null);
  if (data === null) return null;
  const kept = data.shape;
  const ofFeature = feature ?? data.feature;

  const show = (next: Open) => {
    setFailure(null);
    setOpen(next);
  };
  const send = async (body: unknown, onFeature: boolean) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      if (onFeature && ofFeature) {
        const answer = await request(
          FeatureShapeResponseSchema,
          `/api/features/${encodeURIComponent(ofFeature.feature.key)}/shape`,
          body,
        );
        setFeature(answer);
      } else {
        setWritten(await request(ShapeResponseSchema, path, body));
        onRecorded?.();
      }
      forgetAfterWrite();
      setOpen(null);
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  };
  /** One check recorded: on the slice's ticket, or on its feature's. What went wrong, in words, or null. */
  const recordCheck = async (body: unknown, onFeature: boolean): Promise<string | null> => {
    try {
      if (onFeature && ofFeature) {
        setFeature(
          await request(
            FeatureShapeResponseSchema,
            `/api/features/${encodeURIComponent(ofFeature.feature.key)}/link-checks`,
            body,
          ),
        );
      } else {
        setWritten(
          await request(ShapeResponseSchema, `/api/slices/${encodeURIComponent(sliceKey)}/link-checks`, body),
        );
      }
      forgetAfterWrite();
      return null;
    } catch (error) {
      return explain(error);
    }
  };
  const act = (label: string, next: () => void): ReactNode => (
    <button type="button" className="button" onClick={next}>
      {label}
    </button>
  );
  const linkForm = (what: 'design' | 'solution-design', said: string): Open => ({
    form: 'link',
    said,
    make: (url, label) => ({ type: 'set-link', what, url, ...(label ? { label } : {}) }),
  });

  const part = (what: 'design' | 'solution-design', said: string, index: 0 | 1) => {
    const link = what === 'design' ? kept?.design : kept?.solutionDesign;
    const none = what === 'design' ? kept?.designNotNeeded : kept?.solutionDesignNotNeeded;
    const Said = `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
    return (
      <>
        <h3>{Said}</h3>
        {link ? (
          <>
            <p>
              <Out link={link} />{' '}
              <span className="muted">
                Set by {link.by} on {day(link.at)}.
              </span>
            </p>
            {data.checks !== undefined && (
              <LinkChecked
                link={link}
                check={data.checks[link.url]}
                canWrite={data.canWrite}
                onRecord={(body) => recordCheck(body, false)}
              />
            )}
          </>
        ) : none ? (
          // A person's words from a note on the ticket: text, and nothing else.
          <p>
            No {said} is needed: {none}
          </p>
        ) : (
          <p className="muted">{data.conditions[index]?.reason}</p>
        )}
        {data.canWrite && (
          <p>
            {act(link ? `Link another ${said}` : `Link the ${said}`, () => show(linkForm(what, said)))}{' '}
            {act(`Say why no ${said} is needed`, () =>
              show({
                form: 'line',
                label: `Why this slice needs no ${said}`,
                button: 'Keep this',
                max: MAX_SHAPE_NONE_NEEDED,
                make: (why) => ({ type: 'none-needed', what, why }),
              }),
            )}{' '}
            {(link || none) && act(`Take the ${said} away`, () => void send({ type: 'clear', what }, false))}
          </p>
        )}
      </>
    );
  };
  const nameForm = (role: 'designer' | 'technical-lead', said: string): Open => ({
    form: 'line',
    label: `${said}, as a name`,
    button: 'Keep this name',
    max: MAX_SHAPE_NAME,
    make: (name) => ({ type: 'set-name', role, name }),
  });

  return (
    <section>
      <h2>Shape</h2>
      {data.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {!data.canWrite && (
        <p className="muted">Writing to the tracker is switched off here, so the shape cannot be kept.</p>
      )}
      {part('design', 'design', 0)}
      {part('solution-design', 'solution design', 1)}
      {/* For whoever drafts it: a prompt for their own agent, to copy. No model is called here. */}
      <CopyPrompt
        what="a solution design outline"
        text={solutionDesignPrompt({
          slice: sliceKey,
          feature: ofFeature?.feature.title ?? null,
          decisionRecords: (ofFeature?.shape?.decisionRecords ?? []).map(
            (record) => `${record.label ? `${record.label} ` : ''}${record.url}`,
          ),
        })}
      />
      <h3>Who is shaping it</h3>
      <p>
        Designer: {kept?.designer ?? 'not named'}. Technical lead: {kept?.technicalLead ?? 'not named'}.
      </p>
      <p className="muted">
        Names as typed. These are roles on the slice, not assignees: no report and no roadmap carries them.
      </p>
      {data.canWrite && (
        <p>
          {act(kept?.designer ? 'Change the designer' : 'Name the designer', () =>
            show(nameForm('designer', 'Designer')),
          )}{' '}
          {act(kept?.technicalLead ? 'Change the technical lead' : 'Name the technical lead', () =>
            show(nameForm('technical-lead', 'Technical lead')),
          )}
        </p>
      )}
      {data.spike === true && (
        <>
          <h3>Time box</h3>
          {data.timeBox ? (
            <p className={data.timeBox.state === 'over' ? 'notice' : undefined}>{data.timeBox.said}</p>
          ) : (
            <p className="muted">
              A spike is a question with a time box. None is set, so there is nothing to compare the days
              spent against.
            </p>
          )}
          <p className="muted">
            Counted in calendar days from the day the box was set. It advises only: nothing is stopped,
            blocked or moved when it runs out.
          </p>
          {data.canWrite && (
            <p>
              {act(data.timeBox ? 'Change the time box' : 'Set a time box', () =>
                show({
                  form: 'line',
                  label: `Days given to this spike (1 to ${MAX_TIME_BOX_DAYS})`,
                  button: 'Keep this time box',
                  max: 2,
                  make: (text) => ({ type: 'set-time-box', days: Number(text) }),
                }),
              )}{' '}
              {data.timeBox &&
                act('Take the time box away', () => void send({ type: 'clear-time-box' }, false))}
            </p>
          )}
        </>
      )}
      {(kept?.earlier ?? []).length > 0 && (
        <>
          <h3>Earlier links</h3>
          {/* Replacing a link deletes nothing: the last few stay, as they were set. */}
          <ul aria-label="Earlier links" className="spec-list">
            {(kept?.earlier ?? []).map((one) => (
              <li key={`${one.what}:${one.until}:${one.url}`}>
                {one.what === 'design' ? 'Design' : 'Solution design'} until {day(one.until)}:{' '}
                <Out link={one} />, set by {one.by} on {day(one.at)}
              </li>
            ))}
          </ul>
        </>
      )}
      {ofFeature && (
        <>
          <h3>The feature: {ofFeature.feature.title}</h3>
          {ofFeature.notices.map((notice) => (
            <p key={notice} className="notice">
              {notice}
            </p>
          ))}
          <p>
            Journey:{' '}
            {ofFeature.shape?.journey ? (
              <Out link={ofFeature.shape.journey} />
            ) : (
              <span className="muted">not linked</span>
            )}
          </p>
          {ofFeature.shape?.journey && ofFeature.checks !== undefined && (
            <LinkChecked
              link={ofFeature.shape.journey}
              check={ofFeature.checks[ofFeature.shape.journey.url]}
              canWrite={ofFeature.canWrite}
              onRecord={(body) => recordCheck(body, true)}
            />
          )}
          {(ofFeature.shape?.decisionRecords ?? []).length > 0 ? (
            <ul aria-label="Decision records" className="spec-list">
              {(ofFeature.shape?.decisionRecords ?? []).map((record) => (
                <li key={record.url}>
                  <Out link={record} />{' '}
                  {ofFeature.canWrite &&
                    act(
                      `Remove the decision record ${record.label ?? record.url}`,
                      () => void send({ type: 'remove-decision-record', url: record.url }, true),
                    )}
                  {ofFeature.checks !== undefined && (
                    <LinkChecked
                      link={record}
                      check={ofFeature.checks[record.url]}
                      canWrite={ofFeature.canWrite}
                      onRecord={(body) => recordCheck(body, true)}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No decision record is linked.</p>
          )}
          {ofFeature.canWrite && (
            <p>
              {act(ofFeature.shape?.journey ? 'Link another journey' : 'Link the journey', () =>
                show({
                  form: 'link',
                  said: 'journey',
                  feature: true,
                  make: (url, label) => ({ type: 'set-journey', url, ...(label ? { label } : {}) }),
                }),
              )}{' '}
              {act('Add a decision record', () =>
                show({
                  form: 'link',
                  said: 'decision record',
                  feature: true,
                  make: (url, label) => ({ type: 'add-decision-record', url, ...(label ? { label } : {}) }),
                }),
              )}
            </p>
          )}
        </>
      )}
      {open && (
        <ActForm
          // A form for another thing starts empty.
          key={open.form === 'link' ? `link:${open.said}` : open.label}
          open={open}
          busy={busy}
          failure={failure}
          onSend={(body, onFeature) => void send(body, onFeature)}
          onCancel={() => {
            setOpen(null);
            setFailure(null);
          }}
        />
      )}
      {!open && failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
    </section>
  );
}
