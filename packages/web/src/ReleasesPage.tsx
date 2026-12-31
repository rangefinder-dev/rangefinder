import type { TesterAnswers } from '@rangefinder-dev/core/model';
import {
  hasVisibleCharacter,
  RELEASE_GROUP_WORDS,
  RELEASE_GROUPS,
  type ReleaseDefectLine,
  type ReleaseGroup,
  type ReleaseItem,
  type ReleasePackResponse,
  STOOD_AGAINST_WORDS,
  standInOnlyAdvice,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useCallback, useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from './api';
import { FlagServiceLines } from './FlagServiceLines';
import { Loading, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { Notices } from './Notices';
import { OfferReleased } from './OfferReleased';
import { type ReleaseHealth, ReleaseHealthLine, useHealthSignals } from './ReleaseHealth';
import { ReleaseList } from './ReleaseMarks';
import { ReleaseOpenDefectsNote } from './ReleaseOpenDefects';
import { explainRelease, ReleaseApiError, releaseApi } from './release-api';
import { ReleaseLearnLine, useLearnList } from './SliceLearn';
import { DarkMark } from './SliceProof';
import { ReleaseTesterLines, useTesterAnswers } from './SliceProofTester';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';
import './release-proof.css';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

type LearnLine = Parameters<typeof ReleaseLearnLine>[0]['learn'];

function Item({
  item,
  proveIn,
  tester,
  learn,
  health,
}: {
  item: ReleaseItem;
  /** The environment a slice is to be proved in. */
  proveIn: string;
  tester?: TesterAnswers | undefined;
  learn?: LearnLine | undefined;
  health?: ReleaseHealth | undefined;
}) {
  // A task has no page of its own: it opens its slice's.
  const page = item.kind === 'slice' ? item.key : item.sliceKey;
  return (
    <li>
      <span className="key">
        {page ? <Link to={`/slices/${encodeURIComponent(page)}`}>{item.key}</Link> : item.key}
      </span>{' '}
      <span>{item.title}</span> {item.dark && <DarkMark />}{' '}
      <span className="muted">
        {item.kind === 'task' ? 'task' : 'slice'}
        {item.stage ? `, ${stageLabel(item.stage).toLowerCase()}` : ''}
      </span>
      {/* The reason says where it stands, and for anything not merged or not known, that too. */}
      <p className="release-item-reason">{item.reason}</p>
      {/* A slice the tracker holds as several stories: one ticket here, and each story said. */}
      {item.stories && (
        <>
          <p className="release-item-reason">
            Shown as one slice from {plural(item.stories.length, 'story', 'stories')}. In the tracker they are
            separate stories:
          </p>
          <ul className="release-item-stories" aria-label={`The stories of ${item.key}`}>
            {item.stories.map((story) => (
              <li key={story.key}>
                <span className="key">{story.key}</span> {story.title}:{' '}
                {story.inRelease ? 'in this release' : 'not in this release'}
                {story.dark === true ? ', carries the dark label' : ''}
                {story.left === true
                  ? '; no longer shown as part of this slice, and counted here with it'
                  : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {item.darkTasks.length > 0 && (
        <p className="release-item-reason">Dark tasks in this release: {item.darkTasks.join(', ')}.</p>
      )}
      {item.mismatch && <p className="release-item-reason">{item.mismatch}</p>}
      {/* On for everyone and not yet in Released: the move is offered, as the person's own act. */}
      {item.kind === 'slice' && item.offerReleased === true && <OfferReleased sliceKey={item.key} />}
      {/* The flag's one name, where one is known, and two different names pointed out. */}
      {item.flagName?.name != null && <p className="release-item-reason">Flag: {item.flagName.name}.</p>}
      {(item.flagName?.pointedOut ?? []).map((line) => (
        <p key={line} className="release-item-reason">
          {line}
        </p>
      ))}
      {/* What the flag service says of it, beside the record. Advice: it places nothing. */}
      {item.kind === 'slice' && item.flagService && <FlagServiceLines service={item.flagService} plain />}
      {/* Stand-in or real, by the environment map: said only where the server says it. Advice. */}
      {item.provedAgainst !== undefined && (
        <p className="release-item-reason">
          Evidence in {proveIn} is {STOOD_AGAINST_WORDS[item.provedAgainst]}.
        </p>
      )}
      {standInOnlyAdvice(item.standInOnly ?? []) !== null && (
        <p className="release-item-reason">{standInOnlyAdvice(item.standInOnly ?? [])}</p>
      )}
      {/* The tester's two questions as answered on the slice. Advice: they place nothing. */}
      {item.kind === 'slice' && tester && <ReleaseTesterLines tester={tester} />}
      {/* What the slice is expected to show once it is on, and when somebody will look. */}
      {item.kind === 'slice' && learn && <ReleaseLearnLine learn={learn} />}
      {/* Whether anyone has said what healthy looks like once it is released. Advice: it places nothing. */}
      {item.kind === 'slice' && health && <ReleaseHealthLine health={health} />}
      {item.url !== null && (
        <p className="release-item-reason">
          <TrackerLink url={item.url} name={`Open ${item.key}`}>
            open in tracker
          </TrackerLink>
        </p>
      )}
    </li>
  );
}

function Group({
  group,
  proveIn,
  items,
  testers,
  learn,
  health,
}: {
  group: ReleaseGroup;
  proveIn: string;
  items: ReleaseItem[];
  testers?: Map<string, TesterAnswers> | null | undefined;
  learn?: Map<string, LearnLine> | null | undefined;
  health?: Map<string, ReleaseHealth> | null | undefined;
}) {
  const headingId = useId();
  return (
    <section className={`panel release-group-box release-group-${group}`} aria-labelledby={headingId}>
      <h2 id={headingId}>
        {RELEASE_GROUP_WORDS[group]} ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className="muted">None</p>
      ) : (
        <ul className="release-items">
          {items.map((item) => (
            <Item
              key={item.key}
              item={item}
              proveIn={proveIn}
              tester={testers?.get(item.key)}
              learn={learn?.get(item.key)}
              health={health?.get(item.key)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Defects({
  title,
  defects,
  more = 0,
}: {
  title: string;
  defects: ReleaseDefectLine[];
  more?: number;
}) {
  if (defects.length === 0 && more === 0) return null;
  return (
    <>
      <h3>
        {title} ({defects.length + more})
      </h3>
      <ul className="plain-list">
        {defects.map((defect) => (
          <li key={defect.key}>
            <span className="key">
              <TrackerLink url={defect.url} name={defect.key}>
                {defect.key}
              </TrackerLink>
            </span>{' '}
            {defect.title}
            {defect.priority && <span className="muted"> ({defect.priority})</span>}
          </li>
        ))}
        {more > 0 && <li className="muted">and {more} more</li>}
      </ul>
    </>
  );
}

const DOCUMENTS = [
  [
    'changeLog',
    'Technical change log',
    'change-log',
    'Every change in the build, from source control. For audit and engineers.',
  ],
  [
    'releaseNotes',
    'Release notes',
    'release-notes',
    'What users can now do, from the proved tickets. For business, support and customers.',
  ],
  [
    'testSummary',
    'Test summary',
    'test-summary',
    'What was verified and what is known. For whoever approves.',
  ],
] as const;

/** A name that is safe as a file name: letters, digits, dots and hyphens. */
const fileStem = (name: string): string =>
  name
    .replace(/[^A-Za-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'release';

/** The three documents as one Markdown file: each under its own heading, with the pack's hash first. */
export function combinedPack(pack: ReleasePackResponse): string {
  const parts = DOCUMENTS.map(([field, title]) => `# ${title}\n\n${pack.documents[field].trim()}\n`);
  return `<!-- Pack ${pack.hash.slice(0, 12)} of release ${pack.version.name.replace(/-->/g, '')} -->\n\n${parts.join('\n')}`;
}

function DownloadPack({ pack, file }: { pack: ReleasePackResponse; file: string }) {
  // A Blob handed to the browser, as for one document.
  const download = () => {
    const url = URL.createObjectURL(new Blob([combinedPack(pack)], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <p>
      <button type="button" className="button" onClick={download}>
        Download release pack
      </button>{' '}
      <span className="muted">
        All three documents in one Markdown file, as drawn now. The same text as{' '}
        <code>rangefinder release pack</code>.
      </span>
    </p>
  );
}

function Document({
  title,
  about,
  text,
  file,
}: {
  title: string;
  about: string;
  text: string;
  file: string;
}) {
  const [said, setSaid] = useState('');
  const lower = title.toLowerCase();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid('Copied.');
    } catch {
      setSaid('It could not be copied: select the text and copy it by hand.');
    }
  };
  // A Blob handed to the browser: a data: address is refused by some browsers and cut short by others.
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <details className="group">
      <summary>{title}</summary>
      <div>
        <p className="muted">{about}</p>
        <div className="release-document-actions">
          <button
            type="button"
            className="button"
            aria-label={`Copy the ${lower}`}
            onClick={() => void copy()}
          >
            Copy
          </button>
          <button type="button" className="button" aria-label={`Download the ${lower}`} onClick={download}>
            Download
          </button>
          <span role="status">{said}</span>
        </div>
        {/* Shown as the text it is: Markdown to copy, never drawn as markup. */}
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard */}
        <section className="release-document" aria-label={title} tabIndex={0}>
          <pre>{text}</pre>
        </section>
      </div>
    </details>
  );
}

function Decision({
  pack,
  onDecided,
}: {
  pack: ReleasePackResponse;
  onDecided(next: ReleasePackResponse): void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The gates the decision broke, and what was being decided: held until a comment answers them.
  const [held, setHeld] = useState<{
    decision: 'release' | 'do-not-release';
    reason: string;
    gates: ReleaseApiError['gates'];
  } | null>(null);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);
  const { decisions } = pack;
  const send = async (
    decision: 'release' | 'do-not-release',
    reason: string,
    answer?: { comment: string; gates: string[] },
  ) => {
    setBusy(true);
    setError(null);
    try {
      // Bound to the pack on this page: if the release has changed since, the server refuses.
      onDecided(
        await releaseApi.decide(pack.version.id, { decision, reason, packHash: pack.hash, ...answer }),
      );
      setHeld(null);
      setComment('');
    } catch (caught) {
      // A gate asks for a comment and never prevents: nothing was recorded, and with it it is.
      if (caught instanceof ReleaseApiError && caught.code === 'comment_needed' && caught.gates.length > 0) {
        setHeld({ decision, reason, gates: caught.gates });
      } else {
        setError(explainRelease(caught));
      }
    } finally {
      setBusy(false);
    }
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const chosen = form.get('decision');
    const reason = String(form.get('reason') ?? '').trim();
    if (chosen !== 'release' && chosen !== 'do-not-release')
      return setError('Choose: release, or do not release.');
    if (reason === '') return setError('Give your reason.');
    await send(chosen, reason);
  };
  const answer = async () => {
    if (busy || !held) return;
    if (!hasVisibleCharacter(comment)) return setCommentError('Say why, in a few words.');
    setCommentError(null);
    await send(held.decision, held.reason, {
      comment: comment.trim(),
      gates: held.gates.map((gate) => gate.id),
    });
  };
  return (
    <section className="panel release-decision">
      <h2>Decision</h2>
      {/* An act that was recorded while its line in a gate log could not be written. */}
      <Notices />
      {decisions.length === 0 ? (
        <p>No decision is recorded for this release.</p>
      ) : (
        <>
          <ul className="plain-list" aria-label="Decisions recorded">
            {decisions.map((decision) => (
              <li key={`${decision.email}:${decision.at}:${decision.packHash}`}>
                {decision.replaced && <strong>Replaced by a later decision of {decision.by}. </strong>}
                {decision.decision === 'release' ? 'Release' : 'Do not release'}, by {decision.by} on{' '}
                {decision.at.slice(0, 10)}. <span className="muted">{decision.reason}</span>{' '}
                {decision.gateComment && (
                  <span className="muted">
                    Gate comment ({decision.gateComment.gates.join(', ')}; about{' '}
                    {decision.gateComment.slices.join(', ')}): {decision.gateComment.comment}{' '}
                  </span>
                )}
                {decision.current
                  ? 'Recorded on every slice of the release, on this pack.'
                  : `${
                      decision.slices < decision.of
                        ? `Recorded on ${decision.slices} of ${decision.of} slices`
                        : `Recorded on all ${decision.of} slices`
                    }${
                      decision.samePack
                        ? ', on this pack'
                        : `, and made on an older pack (${decision.packHash.slice(0, 12)}): a ticket has joined or left the release since, or what the documents say has changed`
                    }.`}
              </li>
            ))}
          </ul>
          {/* Only the newest decision can stand, and only whole: anything less is said to be less. */}
          {decisions[0]?.current !== true && (
            <p className="notice notice-warning">
              No decision covers the release as it is now: the newest is on some of its slices only, or was
              made on an older pack.
            </p>
          )}
        </>
      )}
      {pack.leftOut && pack.leftOut.length > 0 && (
        <>
          <p className="notice notice-warning">
            A decision is written on every slice of the release that can hold one. It is not written on:
          </p>
          <ul className="plain-list" aria-label="Not written on">
            {pack.leftOut.map((one) => (
              <li key={one.key}>
                <span className="key">{one.key}</span>: {one.why}
              </li>
            ))}
          </ul>
        </>
      )}
      {pack.canDecide ? (
        <form onSubmit={submit}>
          <fieldset className="proof-choice">
            <legend>Your decision, as the release owner</legend>
            <label>
              <input type="radio" name="decision" value="release" /> Release
            </label>
            <label>
              <input type="radio" name="decision" value="do-not-release" /> Do not release
            </label>
          </fieldset>
          <label htmlFor={`${id}-reason`}>Your reason</label>
          <textarea id={`${id}-reason`} name="reason" rows={2} maxLength={1000} />
          <p className="muted">
            Recorded in your name against pack {pack.hash.slice(0, 12)}, on each slice of the release and in
            its gate log. It releases nothing: no version is marked released, no flag is switched and no
            ticket is moved.
          </p>
          <button type="submit" className="button" aria-disabled={busy}>
            Record my decision
          </button>
          {held && (
            <fieldset className="proof-choice">
              <legend>A comment is needed to go on</legend>
              <ul>
                {held.gates.map((gate) => (
                  <li key={gate.id}>
                    <strong>{gate.name}.</strong> {gate.reason}
                  </li>
                ))}
              </ul>
              <p className="muted">
                Nothing was recorded. With your comment the decision is recorded. Your comment is kept whole
                in a note of its own beside the decision, on each slice of the release, and shown here with
                the decision. The gate log of each slice it is about points to it.
              </p>
              <label htmlFor={`${id}-comment`}>Your comment</label>
              <textarea
                id={`${id}-comment`}
                rows={2}
                maxLength={1000}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
              />
              {commentError && (
                <p className="field-error" role="alert">
                  {commentError}
                </p>
              )}
              <button type="button" className="button" aria-disabled={busy} onClick={() => void answer()}>
                Record my decision with this comment
              </button>
            </fieldset>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        pack.whyNot && <p className="muted">{pack.whyNot}</p>
      )}
    </section>
  );
}

function Pack({
  pack,
  onDecided,
}: {
  pack: ReleasePackResponse;
  onDecided(next: ReleasePackResponse): void;
}) {
  const { version, defects } = pack;
  const stem = fileStem(version.name);
  const count = (group: ReleaseGroup) => pack.items.filter((item) => item.group === group).length;
  // The tester's two questions for the slices here, read apart from the pack: they are advice, and
  // no part of what a decision is made on.
  const testers = useTesterAnswers(
    pack.items.filter((item) => item.kind === 'slice').map((item) => item.key),
  );
  const learn = useLearnList(pack.items.filter((item) => item.kind === 'slice').map((item) => item.key));
  // Whether each slice has health signals: asked apart from the pack, and only with Specify on.
  const health = useHealthSignals(version.id);
  return (
    <>
      <PageHeader title={`Release ${version.name}`} />
      <p className="muted">
        {version.released ? 'Released' : 'Not yet released'}
        {version.releaseDate ? `, ${version.releaseDate}` : ''}. A slice's evidence counts as complete in{' '}
        {pack.proveIn}. The flag is {pack.flagLevel}, and "{pack.darkLabel}" is the dark label.
      </p>
      {/* Open defects raised against this release: advice, asked beside the pack. */}
      <ReleaseOpenDefectsNote versionId={version.id} />
      {health !== null && health.notLookedAt > 0 && (
        <p>
          Health signals were not looked at for {plural(health.notLookedAt, 'slice')} of this release: only
          the slices read in full are. Nothing is known of theirs.
        </p>
      )}
      <p>
        {plural(count('proved'), 'ticket')} proved and ready, {count('dark')} dark and safe to ship,{' '}
        {count('attention')} {count('attention') === 1 ? 'needs' : 'need'} attention.
      </p>
      <div className="release-groups">
        {RELEASE_GROUPS.map((group) => (
          <Group
            key={group}
            group={group}
            proveIn={pack.proveIn}
            items={pack.items.filter((item) => item.group === group)}
            testers={testers}
            learn={learn}
            health={health?.slices}
          />
        ))}
      </div>
      {pack.notes.length > 0 && (
        <ul className="notice notice-warning">
          {pack.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {pack.changedAfterProof.length > 0 && (
        <Panel title="Examples changed after they were proved">
          <ul className="plain-list">
            {pack.changedAfterProof.map((slice) => (
              <li key={slice.key}>
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.title}:{' '}
                {slice.examples.join(', ')}.{' '}
                <span className="muted">The evidence for the old wording is void.</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {defects.known ? (
        (defects.fixed.length > 0 ||
          defects.open.length > 0 ||
          defects.deferred.length > 0 ||
          defects.deferredNotListed > 0) && (
          <Panel title="Defects">
            <Defects title="Fixed in this release" defects={defects.fixed} />
            <Defects title="In this release, still open" defects={defects.open} />
            <Defects title="Known and deferred" defects={defects.deferred} more={defects.deferredNotListed} />
          </Panel>
        )
      ) : (
        <p className="muted">Defects: n/a. The tracker is not set up to read defects.</p>
      )}
      <Panel title="Documents">
        <p className="muted">
          {pack.drawn
            ? `Drawn on ${pack.drawn.at.slice(0, 10)} at ${pack.drawn.at.slice(11, 16)} UTC from ${pack.drawn.from}. None is written by hand. ${
                pack.drawn.heldSeconds > 0
                  ? `A drawn copy is served again for up to ${pack.drawn.heldSeconds} seconds, so what is shown may be that much older than its source; nothing older is kept.`
                  : 'It is drawn again each time this page is read, and no copy is kept.'
              }`
            : 'Made from the tracker and source control each time this page is read. None is written by hand.'}
        </p>
        <DownloadPack pack={pack} file={`${stem}-release-pack.md`} />
        {DOCUMENTS.map(([field, title, name, about]) => (
          <Document
            key={field}
            title={title}
            about={about}
            text={pack.documents[field]}
            file={`${stem}-${name}.md`}
          />
        ))}
        {pack.bySubject && (
          <>
            <h3>Release notes of each release</h3>
            <p className="muted">
              The change log and the test summary above are of this deployment. Release notes are of a
              release: each is made from the slices of that release that are in this deployment, and is out
              once the release flag is on for customers.
              {pack.bySubject.inNoRelease.length > 0
                ? ` No release holds: ${pack.bySubject.inNoRelease.join(', ')}.`
                : ''}
            </p>
            {pack.bySubject.releases.map((release) => (
              <Document
                key={release.key}
                title={`Release notes: ${release.name}`}
                about={`${release.key}, ${release.slices.join(', ')}. ${
                  release.out === null
                    ? 'Nothing is recorded of its flag.'
                    : release.out
                      ? 'Customers can see it.'
                      : 'Customers cannot see it yet.'
                }`}
                text={release.releaseNotes}
                file={`${fileStem(release.name)}-release-notes.md`}
              />
            ))}
          </>
        )}
      </Panel>
      <Decision pack={pack} onDecided={onDecided} />
    </>
  );
}

function OneRelease({ id }: { id: string }) {
  const load = useCallback(() => releaseApi.getRelease(id), [id]);
  const { state, retry } = useLoad(load);
  /** What recording a decision answered with: newer than what was loaded. */
  const [decided, setDecided] = useState<{ id: string; pack: ReleasePackResponse } | null>(null);
  const pack = decided?.id === id ? decided.pack : state.status === 'loaded' ? state.data : null;
  usePageTitle(pack ? `Release ${pack.version.name}` : 'Release');
  if (pack) return <Pack pack={pack} onDecided={(next) => setDecided({ id, pack: next })} />;
  return (
    <>
      <PageHeader title="Release" />
      {state.status === 'loading' && <Loading>Reading the release</Loading>}
      {state.status === 'failed' && (
        <div className="notice notice-error" role="alert">
          <p>{state.error instanceof ApiError ? explainRelease(state.error) : 'Something went wrong'}</p>
          {state.error.code !== 'release_not_found' && (
            <button type="button" className="button" onClick={retry}>
              Retry
            </button>
          )}
        </div>
      )}
    </>
  );
}

function AllReleases() {
  const load = useCallback(() => releaseApi.listReleases(), []);
  const { state, retry } = useLoad(load);
  usePageTitle('Releases');
  return (
    <>
      <PageHeader title="Releases" />
      {state.status === 'loading' && <Loading>Reading the releases</Loading>}
      {state.status === 'failed' && (
        <div className="notice notice-error" role="alert">
          <p>{explainRelease(state.error)}</p>
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {state.status === 'loaded' && (
        <>
          {state.data.versions.length === 0 ? (
            <p className="muted">
              The tracker names no release that is not yet released or was released lately.
            </p>
          ) : (
            <ReleaseList versions={state.data.versions} />
          )}
          {state.data.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}
        </>
      )}
    </>
  );
}

/** One release as the tracker names it, or the list to choose from. Only with the release module on. */
export function ReleasesPage() {
  const { id } = useParams();
  const modules = useModules();
  return (
    <section className="page">
      <p className="back">
        <Link to="/release">The Release board</Link>
      </p>
      {modules === null ? null : modules.release !== true ? (
        <>
          <PageHeader title="Releases" />
          <p className="muted">Proof and release are switched off for this deployment (modules.release).</p>
        </>
      ) : id === undefined ? (
        <AllReleases />
      ) : (
        <OneRelease id={id} />
      )}
    </section>
  );
}
