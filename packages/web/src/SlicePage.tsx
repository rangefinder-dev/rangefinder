import {
  type SliceAuthority as AuthorityRead,
  type Blocker,
  type SliceCardResponse,
  type SliceDetailResponse,
  stageIndex,
} from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from './api';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { LoadError, Loading, Problems, StagePill, TableRegion, useLoad, usePageTitle } from './load';
import { Notices } from './Notices';
import { SliceAuthority } from './SliceAuthority';
import { SliceCard } from './SliceCard';
import { SliceCloudHandoff } from './SliceCloudHandoff';
import { SliceGateLog } from './SliceGateLog';
import { SliceHandoff } from './SliceHandoff';
import { SliceIntent } from './SliceIntent';
import { SliceLearn } from './SliceLearn';
import { NextCard, nextAction, StageGroup } from './SliceNext';
import { SliceNoteSigning } from './SliceNoteSigning';
import { SlicePlan } from './SlicePlan';
import { SlicePositionWhy } from './SlicePositionWhy';
import { SlicePrompts } from './SlicePrompts';
import { SliceProof } from './SliceProof';
import { SlicePullRequests } from './SlicePullRequests';
import { SliceShape } from './SliceShape';
import { SliceSpecification } from './SliceSpecification';
import { forgetNotices, heedNotice, setSliceShown, shownHeaders } from './slice-shown';
import { TrackerLink } from './TrackerLink';

/**
 * What is in the way, each with its ticket where there is one. It shows what the tracker says and
 * nothing more: whether to wait, chase or go round is for people.
 */
function Blockers({ blockers, label, lead }: { blockers: Blocker[]; label: string; lead?: string }) {
  return (
    <ul className="blockers" aria-label={label}>
      {blockers.map((blocker) => (
        <li key={`${blocker.key ?? ''}:${blocker.title}`}>
          {lead && <span className="muted">{lead} </span>}
          {blocker.key && (
            <>
              <span className="key">
                <TrackerLink url={blocker.url} name={blocker.key}>
                  {blocker.key}
                </TrackerLink>
              </span>{' '}
            </>
          )}
          <LinkedText text={blocker.title} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Says that the tracker holds this slice as several stories. Only that: the page reads nothing else
 * into it. A story's address is the one its task carries, so a key with no task is plain text.
 */
function GroupedFrom({ from, tasks }: { from: string[]; tasks: SliceDetailResponse['tasks'] }) {
  const urls = new Map(tasks.map((task) => [task.key, task.url]));
  const one = from.length === 1;
  return (
    <p className="muted">
      Shown as one slice by Rangefinder from {from.length} {one ? 'story' : 'stories'} (
      {from.map((key, i) => (
        <span key={key}>
          {i > 0 && ', '}
          <TrackerLink url={urls.get(key) ?? null} name={key}>
            {key}
          </TrackerLink>
        </span>
      ))}
      ). In the tracker {one ? 'it is a story of its own' : 'they are separate stories'}.
    </p>
  );
}

/**
 * Where more than one of the slice's stories holds a plan or a specification, or one holds one
 * that was not made for this slice: a person says which story's is the slice's. Nothing is sent
 * until a button is pressed; what the server answers, it says in its own words.
 */
function NoteChoices({
  sliceKey,
  choices,
  takeUp,
  onChosen,
}: {
  sliceKey: string;
  choices: NonNullable<SliceDetailResponse['noteChoices']>;
  /** Every note made under one other title, to take up in one act: after a title was edited. */
  takeUp: SliceDetailResponse['noteTakeUp'];
  onChosen: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const send = async (action: 'keep' | 'take-up', body: unknown) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = `/api/slices/${encodeURIComponent(sliceKey)}/notes/${action}`;
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...shownHeaders(path) },
        body: JSON.stringify(body),
      });
      heedNotice(response);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { reason?: unknown } | null;
        setError(
          typeof body?.reason === 'string'
            ? body.reason.slice(0, 1200)
            : 'That could not be done just now. Nothing was changed.',
        );
        return;
      }
      forgetAfterWrite();
      onChosen();
    } catch {
      setError('The server could not be reached. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notice">
      {takeUp && !confirming && (
        <p>
          <button type="button" aria-disabled={busy} onClick={() => !busy && setConfirming(true)}>
            {takeUp.label}
          </button>
        </p>
      )}
      {/* Nothing is sent until the person has seen what would be copied, and that it is a copy. */}
      {takeUp && confirming && (
        <>
          <p>{takeUp.says}</p>
          <ul className="plain-list" aria-label="What would be copied">
            {takeUp.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p>
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => void send('take-up', { title: takeUp.title })}
            >
              Yes, copy them for this slice
            </button>{' '}
            <button type="button" aria-disabled={busy} onClick={() => !busy && setConfirming(false)}>
              Not now
            </button>
          </p>
        </>
      )}
      {choices.length > 0 && (
        <>
          <p>
            Choosing makes that note the one used, still by whoever made it. One made under another title, or
            before stories were shown as one slice, is copied for this slice and stays where it is.
          </p>
          <p>
            {choices.map((choice) => (
              <button
                type="button"
                key={`${choice.kind} ${choice.story} ${choice.id}`}
                aria-disabled={busy}
                onClick={() => void send('keep', { kind: choice.kind, story: choice.story, id: choice.id })}
              >
                {choice.label}
              </button>
            ))}
          </p>
        </>
      )}
      {error !== null && <p role="alert">{error}</p>}
    </div>
  );
}

function SliceDetail({
  slice,
  feature,
  tasks,
  problems,
  storyNotes,
  noteChoices,
  noteTakeUp,
  sliceShown,
  onChosen,
}: SliceDetailResponse & { onChosen: () => void }) {
  // What this page showed the slice to be: every write from it says so (see ./slice-shown).
  setSliceShown(slice.key, sliceShown);
  /** How many times something has been recorded for the slice from this page: the gate log reads again. */
  const [recorded, setRecorded] = useState(0);
  const [card, setCard] = useState<{ key: string; read: SliceCardResponse } | null>(null);
  const [authority, setAuthority] = useState<{ key: string; read: AuthorityRead } | null>(null);
  const noteRecorded = useCallback(() => setRecorded((count) => count + 1), []);
  const [shapeChanges, setShapeChanges] = useState(0);
  // The page's own list of examples is left out only while the Specification section has really
  // read a specification and is showing it, with where each example came from. With the module
  // off, with no specification yet, or when that section cannot be read, the list stays.
  const [specificationShown, setSpecificationShown] = useState(false);
  const next = nextAction(slice.stage, slice.blockers, {
    intent: slice.intent.trim() !== '' || slice.intentBlocks.length > 0,
    examples: slice.examples.length,
    tasks: tasks.length,
    started: tasks.filter((task) => stageIndex(task.stage) >= stageIndex('in-build')).length,
  });
  return (
    <article>
      <h1>
        <LinkedText text={slice.title} />{' '}
        <span className="heading-key">
          <TrackerLink url={slice.url} name={slice.key}>
            {slice.key}
          </TrackerLink>
        </span>
      </h1>
      {slice.grouped && <GroupedFrom from={slice.grouped.from} tasks={tasks} />}
      {/* Where its notes are kept, when they are not all on the story it is shown under. */}
      {(storyNotes ?? []).map((line) => (
        <p className="notice" key={line}>
          {line}
        </p>
      ))}
      {((noteChoices && noteChoices.length > 0) || noteTakeUp) && (
        <NoteChoices
          sliceKey={slice.key}
          choices={noteChoices ?? []}
          takeUp={noteTakeUp}
          onChosen={onChosen}
        />
      )}

      <dl className="facts">
        {/* Only for work that is not a slice: said in words, with what follows from it. */}
        {slice.kind && (
          <div>
            <dt>Kind of work</dt>
            <dd>
              {slice.kind === 'spike'
                ? 'Spike: a time-boxed question. It is not held to the ready conditions, and it is on no roadmap.'
                : 'Enabling work: it delivers no user outcome, and makes later slices possible. It is not held to the ready conditions, and it is on no roadmap.'}
            </dd>
          </div>
        )}
        <div>
          <dt>Feature</dt>
          <dd>
            {feature ? (
              <>
                <TrackerLink url={feature.url} name={feature.title}>
                  {feature.title}
                </TrackerLink>{' '}
                <Link to={`/features/${encodeURIComponent(feature.key)}`}>Its slices and notes</Link>
              </>
            ) : (
              <span className="muted">No feature</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Stage</dt>
          <dd>
            <StagePill stage={slice.stage} />
          </dd>
        </div>
        <div>
          <dt>Owning team</dt>
          <dd>{slice.owningTeam ?? <span className="muted">Unassigned</span>}</dd>
        </div>
        {slice.blockers.length > 0 && (
          <div>
            <dt>Blocked by</dt>
            <dd>
              <Blockers blockers={slice.blockers} label="Blocked by" />
            </dd>
          </div>
        )}
      </dl>

      <NextCard action={next} />

      <StageGroup id="shape" title="Shaping" open={next.group === 'shape'}>
        <section>
          <h3>Intent</h3>
          <SliceIntent intent={slice.intent} blocks={slice.intentBlocks} />
        </section>

        {/* What is kept of the shaping: links, and two names. Not there unless Specify is on. */}
        <SliceShape
          sliceKey={slice.key}
          onRecorded={() => {
            noteRecorded();
            // The ready conditions under Specification take two from the shape: read them again.
            setShapeChanges((count) => count + 1);
          }}
        />
      </StageGroup>

      <StageGroup id="order" title="Order and claim" open={next.group === 'order'}>
        {/* Why the slice is where it is in the order: a person's one line, kept on the ticket. */}
        <SlicePositionWhy
          sliceKey={slice.key}
          onRecorded={() => setRecorded((count) => count + 1)}
          onCard={(read) => setCard({ key: slice.key, read })}
          onAuthority={(read) => setAuthority({ key: slice.key, read })}
        />
        {/* The slice card: tier, needed-by point, size and what was deferred. It arrives with the why above. */}
        {card?.key === slice.key && (
          <SliceCard
            sliceKey={slice.key}
            given={card.read}
            onRecorded={() => setRecorded((count) => count + 1)}
          />
        )}

        {/* Authority agreed at commitment: only for a slice that has been committed. */}
        {stageIndex(slice.stage) >= stageIndex('committed') && authority?.key === slice.key && (
          <SliceAuthority
            sliceKey={slice.key}
            given={authority.read}
            onRecorded={() => setRecorded((count) => count + 1)}
          />
        )}
      </StageGroup>

      <StageGroup id="specify" title="Specifying" open={next.group === 'specify'}>
        <SliceSpecification
          // Made again when the shape changes, so that what it shows of the conditions is read
          // afresh. What a person has typed there is held for the tab, and comes back.
          key={`specification-${shapeChanges}`}
          sliceKey={slice.key}
          onRecorded={noteRecorded}
          onShown={setSpecificationShown}
        />
        {specificationShown && <SlicePrompts sliceKey={slice.key} />}
        <section hidden={specificationShown}>
          <h2>Examples</h2>
          {slice.examples.length === 0 ? (
            <p className="muted">No examples agreed yet</p>
          ) : (
            <ul className="examples">
              {slice.examples.map((example) => (
                <li key={example.id}>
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
                </li>
              ))}
            </ul>
          )}
        </section>
      </StageGroup>

      <StageGroup id="plan" title="Plan and tasks" open={next.group === 'plan'}>
        <section>
          <h3>Tasks</h3>
          <Problems problems={problems} headingLevel={3} />
          {tasks.length === 0 ? (
            <p className="muted">No tasks yet</p>
          ) : (
            <TableRegion label="Tasks">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Title</th>
                    <th scope="col">Stage</th>
                    <th scope="col">Repo</th>
                    {/* The tier each task was created with, where any task carries one. */}
                    {tasks.some((task) => task.risk !== undefined) && <th scope="col">Risk</th>}
                    {/* Only for a slice shown from several stories, one for each platform. */}
                    {tasks.some((task) => task.platform !== undefined) && <th scope="col">Platform</th>}
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => (
                    <tr key={task.key}>
                      <td className="key">
                        <TrackerLink url={task.url} name={task.key}>
                          {task.key}
                        </TrackerLink>
                      </td>
                      <td>
                        <LinkedText text={task.title} />
                        {task.blockers.length > 0 && (
                          <Blockers
                            blockers={task.blockers}
                            label={`What is in the way of ${task.key}`}
                            lead="Blocked by"
                          />
                        )}
                      </td>
                      <td>
                        <StagePill stage={task.stage} />
                      </td>
                      <td>{task.repo ?? <span className="muted">None</span>}</td>
                      {tasks.some((one) => one.risk !== undefined) && (
                        <td>
                          {task.risk === undefined ? (
                            <span className="muted">Not said</span>
                          ) : (
                            `${task.risk.charAt(0).toUpperCase()}${task.risk.slice(1)}`
                          )}
                        </td>
                      )}
                      {tasks.some((one) => one.platform !== undefined) && (
                        <td>
                          {task.platform ?? <span className="muted">None</span>}
                          {task.under !== undefined && `, under ${task.under}`}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableRegion>
          )}
        </section>

        <SliceHandoff
          sliceKey={slice.key}
          tasks={tasks.map((task) => ({ key: task.key, title: task.title, repo: task.repo }))}
          onRecorded={() => setRecorded((count) => count + 1)}
        />

        <SliceCloudHandoff
          sliceKey={slice.key}
          tasks={tasks.map((task) => ({ key: task.key, title: task.title, repo: task.repo }))}
          onRecorded={() => setRecorded((count) => count + 1)}
        />

        <SlicePlan sliceKey={slice.key} onRecorded={() => setRecorded((count) => count + 1)} />
      </StageGroup>

      <StageGroup id="build" title="Building" open={next.group === 'build'}>
        <SlicePullRequests sliceKey={slice.key} />
      </StageGroup>

      <StageGroup id="prove" title="Proof and learning" open={next.group === 'prove'}>
        {/* Proof, the flag and the dark marker. Not there unless the release module is on. */}
        <SliceProof sliceKey={slice.key} onRecorded={() => setRecorded((count) => count + 1)} />
        {/* Learn: what it is expected to show, and the decision. Part of the release module. */}
        <SliceLearn sliceKey={slice.key} onRecorded={() => setRecorded((count) => count + 1)} />
      </StageGroup>

      <StageGroup id="history" title="History" open={false}>
        <SliceGateLog sliceKey={slice.key} version={recorded} />
        <SliceNoteSigning sliceKey={slice.key} version={recorded} />
      </StageGroup>
    </article>
  );
}

export function SlicePage() {
  const { key = '' } = useParams();
  const load = useCallback(() => api.getSlice(key), [key]);
  const { state, retry } = useLoad(load);
  const [version, setVersion] = useState(0);
  usePageTitle(state.status === 'loaded' ? `${state.data.slice.title} (${key})` : `Slice ${key}`);
  // Notices are of acts made on this slice's page: they go when the page is left or shows another slice.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is what the notices belong to
  useEffect(() => forgetNotices, [key]);

  return (
    <section>
      <p className="back">
        <Link to="/">All slices</Link>
      </p>
      {state.status !== 'loaded' && <h1>Slice {key}</h1>}
      {state.status === 'loading' && <Loading>Loading slice</Loading>}
      {state.status === 'failed' &&
        (state.error.code === 'slice_not_found' ? (
          <div className="notice" role="alert">
            <p>Slice not found</p>
            <p>
              <Link to="/">Back to the list of slices</Link>
            </p>
          </div>
        ) : (
          <LoadError error={state.error} onRetry={retry} />
        ))}
      {/* An act that was recorded while its line in the gate log could not be written: kept while the page reads again. */}
      <Notices />
      {/* After a choice every section reads again: the page is made anew from what the tracker now holds. */}
      {state.status === 'loaded' && (
        <SliceDetail
          key={version}
          {...state.data}
          onChosen={() => {
            setVersion((now) => now + 1);
            retry();
          }}
        />
      )}
    </section>
  );
}
