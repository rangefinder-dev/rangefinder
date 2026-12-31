import {
  compareRank,
  GROUP_MOVE_CAP,
  groupMemberPart,
  type IssueNow,
  isLinkUrl,
  isNotStarted,
  MAX_MEMBER_TITLE,
  MAX_MOVE_CHOICES,
  MAX_MOVE_NAME,
  MAX_PRIORITY_NAME,
  type MoveChoice,
  type MoveRefusal,
  moveAllowed,
  type PlatformPrefixes,
  platformTitle,
  rankOf,
  STAGES,
  type Stage,
  sliceStage,
  stageIndex,
} from '@rangefinder-dev/core';
import {
  type AtlassianOAuth,
  type CallBudget,
  groupPlanDigest,
  type MoveDone,
  type MoveMember,
  MoveRefusedError,
  type MoveTo,
  PERSON_GATE_MARKER,
  type PersonCredential,
  PortUnavailableError,
  type RankSource,
  type TrackerAccount,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { textToAdf } from './adf.js';
import { atlassianGateway } from './atlassian-oauth.js';
import {
  isFeatureIssueType,
  isSliceIssueType,
  issueTypesOf,
  JiraConfigError,
  type JiraTrackerConfig,
  recognisedAs,
} from './config.js';
import { describeFailure, parseAnswer as parse, readJson } from './http.js';
import { JIRA_ID, type JiraNames } from './names.js';
import { noteMarkerLine } from './notes.js';
import { apiTokenCredential } from './person-credential.js';
import { listed, type StoryGrouping, type StoryGroupingAnswer } from './platform-stories.js';
import { RANK_FIELD_ID } from './rank-field.js';
import { LABEL_STAGES, type LabelStage, refineSliceStage } from './stage-labels.js';
import { StoryLocks } from './story-locks.js';

/*
 * The request and response shapes in this file are written from memory of Jira Cloud's REST API v3
 * and Jira Software's agile API 1.0. They have NOT been checked against a real Jira site. See
 * "Not yet proved" in docs/moves.md.
 */

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d{1,12}$/;
/** A transition's id as Jira gives it: digits, as far as is known. Anything else is passed over. */
const TRANSITION_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A priority's id, likewise. */
const PRIORITY_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** No workflow offers this many transitions from one status; a longer list is not looked through further. */
const MAX_TRANSITIONS = 200;
const MAX_PRIORITIES = 50;
const MAX_LABELS = 1000;
/** What a person's credential may put in the Authorization header: one line, of a scheme Jira takes. */
const AUTHORIZATION = /^(?:Basic|Bearer) [A-Za-z0-9+/=._~-]{1,8000}$/;
/** An answer to one of these requests is small; anything larger is not read. */
const MAX_ANSWER_BYTES = 2_000_000;

/** What Jira's rank route answers when it reordered only some of what it was asked to. From memory; not verified. */
const RankAnswerSchema = z.object({ entries: z.array(z.unknown()).max(1000) });
const RankEntrySchema = z.object({ issueKey: z.string().min(1).max(100), status: z.number().int() });

/** Something Jira names, known here by its id alone: the name it comes with is in the asker's language. */
const IdSchema = z.object({ id: z.string().regex(JIRA_ID) });
const IssueSchema = z.object({
  key: z.string().min(1).max(100),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;
const TransitionsSchema = z.object({ transitions: z.array(z.unknown()).default([]) });
const TransitionSchema = z.object({
  id: z.string().regex(TRANSITION_ID),
  name: z.string(),
  to: IdSchema,
  hasScreen: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});
const EditMetaSchema = z.object({ fields: z.record(z.string(), z.unknown()).default({}) });
const AllowedSchema = z.object({ allowedValues: z.array(z.unknown()).default([]) });
const PrioritySchema = z.object({ id: z.string().regex(PRIORITY_ID) });
const MyselfSchema = z.object({
  accountId: z.string().min(1).max(200),
  displayName: z.string().max(1000).default(''),
  emailAddress: z.string().max(320).optional(),
});

/** Text Jira sent, as one bounded line: only ever shown as text, and never a way to say something of ours. */
const oneLine = (text: string, max: number): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const STAGE_WORDS: Record<LabelStage, string> = {
  proposed: 'Proposed',
  'being-sliced': 'Selected',
  sliced: 'Sliced',
  committed: 'Committed',
  closed: 'Closed',
};

type Kind = 'slice' | 'task' | 'defect' | 'incident' | 'feature';
interface Transition {
  id: string;
  name: string;
  toStatus: string;
  /** The stage its status is mapped to: never a blocked status's. */
  stage: Stage;
  /** It asks for a screen or a field, which only Jira can show, or does not say that it asks for neither. */
  needsMore: boolean;
}
/** What the site calls things, as maps a move can ask by id: made from the configured account's reading. */
interface Site {
  /** The stage a status is mapped to, by the status's id. Never a blocked status's. */
  stageOf: ReadonlyMap<string, Stage>;
  blocked: ReadonlySet<string>;
  statusName: ReadonlyMap<string, string>;
  kindOf: ReadonlyMap<string, Kind>;
  /** The site's own name for each issue type, by its id. */
  typeName: ReadonlyMap<string, string>;
  priorityName: ReadonlyMap<string, string>;
}
interface Answer {
  status: number;
  body: unknown;
}
/** What one issue's move comes to, worked out before anything is written. */
type Prepared =
  /** Already at the stage: left alone. Only ever said of a story of a slice shown from several. */
  | { state: 'already' }
  | {
      state: 'move';
      target: Stage;
      /** The transition to make, when the status has to change. */
      chosen: Transition | undefined;
      operations: Array<{ add: string } | { remove: string }>;
      adds: string[];
      removes: string[];
      /** The label that says the target, when a label is what says it. */
      wanted: string | undefined;
    };
/** One story of a slice after the dry pass: what it would do, or why it cannot. */
interface Dry {
  key: string;
  platform: string;
  title: string | null;
  /** The site's own name for the status it was read in. */
  status: string | null;
  from: Stage | null;
  /** What the move means for it, once where every story stands is known. */
  part: 'will_move' | 'already' | 'left' | 'skipped' | null;
  plan: Prepared | null;
  refused: MoveRefusedError | null;
  /** What it was read as, to tell just before its write whether it is still that. */
  seen: string | null;
}

/**
 * A person's credential for the length of one act, counting each request made with it against
 * the bound its caller keeps. A request past the bound is not made: it is refused here, before
 * the credential is even asked for. `reserve` takes what a run of writes needs in one go, before
 * the first of them, so that the bound can never stop a move half way; `settle` gives back
 * whatever of that was then not used.
 */
/** The most a comment written as a person may hold. */
const MAX_COMMENT_CHARS = 4000;

class Metered implements PersonCredential {
  readonly #as: PersonCredential;
  readonly #budget: CallBudget | undefined;
  #reserved = 0;
  constructor(as: PersonCredential, budget: CallBudget | undefined) {
    this.#as = as;
    this.#budget = budget;
  }
  /** Counts so many requests made otherwise than with the credential: the reading of the stories. */
  spend(calls: number): void {
    if (!this.#budget || calls <= 0) return;
    if (!this.#budget.take(calls)) throw new MoveRefusedError('too_many_requests');
  }
  /** So many that were counted were not made. */
  refund(calls: number): void {
    if (calls > 0) this.#budget?.giveBack?.(calls);
  }
  reserve(calls: number): void {
    this.spend(calls);
    if (this.#budget) this.#reserved += calls;
  }
  /** The act is over: what was reserved and not used is given back. */
  settle(): void {
    this.refund(this.#reserved);
    this.#reserved = 0;
  }
  async authorization(): Promise<string> {
    if (this.#reserved > 0) this.#reserved -= 1;
    else this.spend(1);
    return this.#as.authorization();
  }
}

export interface JiraMovesOptions {
  fetch?: typeof fetch;
  /**
   * With `tracker.moves.oauth`: the client, built from the config file's own values. A request
   * made with its access token goes to Atlassian's gateway for the configured site, never to the
   * site's own address.
   */
  oauth?: AtlassianOAuth;
  /**
   * Whether rank can be relied on just now, and which field holds it: the tracker's own answer
   * (`Tracker.rankSource`), made from what it last read. Asking it sends nothing as the person.
   */
  rank: () => Promise<RankSource>;
  /**
   * The site's own names for its statuses, issue types and priorities, by id, as the configured
   * account reads them (`JiraTracker.names`). What a person's Jira sends is matched against
   * these by id: a name read as a person is in that person's language, and is never compared.
   */
  names: () => Promise<JiraNames>;
  /**
   * With `tracker.platformStories`: what the tracker's grouping says of each of these keys
   * (`JiraTracker.storyGroupings`): from a reading of the stories that began after it was asked
   * when `fresh`, and otherwise from the reading the boards already share. It is the only
   * source of which stories a slice is: no caller of a move can name them. Without it, where the
   * config shows stories together, no story is moved or ranked at all.
   */
  groupings?: (keys: readonly string[], options: { fresh: boolean }) => Promise<StoryGroupingAnswer>;
  /**
   * The stories being changed at this moment. Given, it is the one the writer of notes holds
   * too, so that a note is never written on a slice while it is being moved. Left out, moves
   * keep their own.
   */
  locks?: StoryLocks;
}

/**
 * Moves one issue of one Jira Cloud project, as the person whose credential each call is given.
 * It holds no credential of its own: the one in the config is never passed to it.
 *
 * It asks Jira for exactly these, and holds no code for any other:
 * (The site's own names and ids are read by the tracker, with the configured account: not here.)
 *   GET  /rest/api/3/myself                                  who is this credential?
 *   GET  /rest/api/3/issue/{key}?fields=...                  the issue, before and after
 *   GET  /rest/api/3/issue/{key}/transitions?expand=transitions.fields   what the workflow offers this person
 *   POST /rest/api/3/issue/{key}/transitions                 make one of them
 *   PUT  /rest/api/3/issue/{key}                             a stage's label on or off; a defect's priority
 *   GET  /rest/api/3/issue/{key}/editmeta                    the priorities this person may set
 *   PUT  /rest/agile/1.0/issue/rank                          put it before or after another
 * So it cannot create or delete anything, assign anyone, or edit a summary or a description. Every
 * address is the configured site's, made here from a checked key: nothing Jira sends is ever asked for.
 */
/**
 * A task's and a defect's Planning column has the id `ready`. A status a map puts at `planning` (the
 * starting map does) is in that column, so for them the two are one stage when a move is looked for.
 */
const taskStage = (stage: Stage): Stage => (stage === 'planning' ? 'ready' : stage);

export class JiraMoves implements TrackerMoves {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly oauth: AtlassianOAuth | null;
  /** The base for requests made with an OAuth access token. Fixed from the config, never from an answer. */
  readonly #rank: () => Promise<RankSource>;
  readonly #names: () => Promise<JiraNames>;
  readonly #groupingsOf: JiraMovesOptions['groupings'];
  /** The prefixes that make a title one platform's story, as the tracker groups by them. Null with the setting off. */
  readonly #platforms: PlatformPrefixes[] | null;
  /**
   * The stories being moved or reordered at this moment, by key: one move of a slice at a time.
   * In this process only; a deployment is one process.
   */
  readonly #moving: StoryLocks;

  /** Refuses to be built unless the config switches moves on. */
  constructor(config: JiraTrackerConfig, options: JiraMovesOptions) {
    if (config.moves?.enabled !== true) {
      throw new JiraConfigError('Moving work is off: set tracker.moves.enabled to true to allow it.');
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    const oauthConfig = config.moves.oauth;
    this.oauth = options.oauth && oauthConfig ? options.oauth : null;
    this.#rank = options.rank;
    this.#names = options.names;
    this.#groupingsOf = options.groupings;
    this.#moving = options.locks ?? new StoryLocks();
    this.#platforms = config.platformStories
      ? Object.entries(config.platformStories.platforms).map(([platform, { prefixes }]) => ({
          platform,
          prefixes,
        }))
      : null;
  }

  /**
   * Takes these stories for one move, or refuses at once when any of them is already being moved
   * or reordered: a second request never waits and never writes. Keys already held by this same
   * act (`mine`) are passed over. What was taken is added to `mine`, for `#free` to give up.
   */
  #take(keys: readonly string[], mine: string[]): void {
    if (!this.#moving.take(keys, mine)) throw new MoveRefusedError('slice_busy');
  }

  #free(mine: readonly string[]): void {
    this.#moving.free(mine);
  }

  /**
   * The config's names turned into ids, from the site's own list. Asked for each move: the list
   * behind it is kept by the tracker for a few minutes, and making these maps costs nothing.
   */
  async #site(): Promise<Site> {
    const names = await this.#names();
    const stages = new Map(
      Object.entries(this.#config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
    const blockedNames = new Set(this.#config.blockedStatuses.map((name) => name.toLowerCase()));
    const stageOf = new Map<string, Stage>();
    const blocked = new Set<string>();
    for (const [id, name] of names.statuses) {
      const stage = stages.get(name.toLowerCase());
      if (stage !== undefined) stageOf.set(id, stage);
      else if (blockedNames.has(name.toLowerCase())) blocked.add(id);
    }
    const { defects } = this.#config;
    const issueTypes = issueTypesOf(this.#config);
    const kindOf = new Map<string, Kind>();
    for (const [id, name] of names.types) {
      // A spike or enabling work of a type of its own is moved as a slice is.
      if (isSliceIssueType(this.#config, name)) kindOf.set(id, 'slice');
      else if (same(name, issueTypes.task)) kindOf.set(id, 'task');
      else if (isFeatureIssueType(this.#config, name)) kindOf.set(id, 'feature');
      else if (defects && same(name, defects.issueType)) kindOf.set(id, 'defect');
    }
    return {
      stageOf,
      blocked,
      statusName: names.statuses,
      kindOf,
      typeName: names.types,
      priorityName: names.priorities,
    };
  }

  tokenCredential(account: { email: string; token: string }): PersonCredential {
    return apiTokenCredential(account.email, account.token);
  }

  async whoAmI(as: PersonCredential): Promise<TrackerAccount> {
    const answer = await this.#ask(as, 'GET', '/rest/api/3/myself');
    // Jira saying no to this, in either way, is Jira not taking the credential.
    if (answer.status === 401 || answer.status === 403) throw new MoveRefusedError('reconnect_needed');
    const myself = parse(MyselfSchema, this.#ok(answer).body);
    return {
      accountId: myself.accountId,
      displayName: oneLine(myself.displayName, 200) || 'your Jira account',
      email: myself.emailAddress === undefined || myself.emailAddress === '' ? null : myself.emailAddress,
    };
  }

  /**
   * One comment on the issue, as the person: POST /rest/api/3/issue/{key}/comment, the text as
   * plain paragraphs. Like the rest of this file, written from memory of Jira Cloud's REST API.
   */
  async addComment(key: string, text: string, as: PersonCredential): Promise<void> {
    const own = this.#ownKey(key);
    const url = this.#browseUrl(own);
    const answer = await this.#ask(as, 'POST', `/rest/api/3/issue/${encodeURIComponent(own)}/comment`, {
      body: textToAdf(text.slice(0, MAX_COMMENT_CHARS)),
    });
    // Jira answers a comment it made with 201.
    if (answer.status === 201) return;
    this.#done(answer, url);
  }

  /**
   * The person's own gate note: one more comment on the issue, as the person, whose last line
   * is the marker it is found again by. Only ever added, so nothing is read first.
   */
  async addGateNote(key: string, text: string, as: PersonCredential): Promise<void> {
    await this.addComment(
      key,
      `${text.slice(0, MAX_COMMENT_CHARS - 40)}\n\n${noteMarkerLine(PERSON_GATE_MARKER)}`,
      as,
    );
  }

  async moveToStage(key: string, to: MoveTo, as: PersonCredential, budget?: CallBudget): Promise<MoveDone> {
    const own = this.#ownKey(key);
    const target = to.stage;
    if (!(STAGES as readonly string[]).includes(target)) throw new MoveRefusedError('stage_not_on_board');
    const url = this.#browseUrl(own);
    if (to.transitionId !== undefined && !TRANSITION_ID.test(to.transitionId)) {
      throw new MoveRefusedError('no_such_move', { url });
    }
    const person = new Metered(as, budget);
    const mine: string[] = [];
    try {
      // One move of an issue at a time: held from here, before anything is asked or worked out,
      // to the last write, so whoever asked first is the one that goes on. With stories shown
      // together, every story of the slice is taken as well, once it is known which they are.
      this.#take([own], mine);
      const site = await this.#site();
      if (to.claim && !this.#config.owningTeamField) throw new MoveRefusedError('not_movable', { url });
      const issue = await this.#issue(own, person, undefined, to.claim !== undefined);
      const kind = this.#movable(issue, site, url);
      if (to.claim) {
        if (kind !== 'slice') throw new MoveRefusedError('not_movable', { url });
        // Shown from several stories, a story already started is only passed over (a claim made
        // again after part of it was made), so it is the group's own pass that asks whether each
        // is claimable. Alone, the story is asked as it stands.
        if (!this.#platforms) this.#claimable(issue, site, url);
        this.#claimCheck(issue, to.claim, url);
      }
      if (kind === 'slice') {
        if (this.#platforms) {
          const stories = await this.#storiesFor(own, issue, person);
          this.#take(
            stories.map((story) => story.key),
            mine,
          );
          const confirmed = (to.confirmMembers ?? []).map((name) => String(name).toUpperCase());
          // A slice of one story moves as any story does. But a confirmation made for another set
          // of stories is not one for this: the one there now is shown, to be confirmed afresh.
          const alone = stories.length === 1 && (confirmed.length === 0 || confirmed.join() === own);
          if (!alone) return await this.#moveGroup(own, stories, issue, to, person, site);
        }
      }
      // A slice's stages are the book's: a move to the name Ready is a move to planning, and so on.
      const plan = await this.#prepare(
        own,
        issue,
        kind,
        kind === 'slice' ? sliceStage(target) : kind === 'feature' ? target : taskStage(target),
        to.transitionId,
        person,
        site,
        {
          current: null,
        },
      );
      if (plan.state !== 'move') throw new MoveRefusedError('stage_not_on_board');
      if (plan.operations.length > 0 && to.confirmLabels !== true) {
        throw new MoveRefusedError('confirm_labels', {
          url,
          labels: {
            add: plan.adds.map((name) => oneLine(name, 255)),
            remove: plan.removes.map((name) => oneLine(name, 255)),
          },
        });
      }
      // Held: every check was made and every question asked, and this is where it would be made.
      if (to.hold === true) throw new MoveRefusedError('comment_needed', { url });
      // Everything the writes and the reading back need is counted before the first write: the
      // bound on requests can refuse a move, but never leave one half made.
      person.reserve(writesOf(plan) + 1 + (to.claim ? 6 : 0));
      let claimed: string[] = [];
      if (to.claim) {
        // Read again just before the writes: another team may have set the field since the first
        // reading, and what it set is never written over.
        const fresh = await this.#issue(own, person, undefined, true);
        this.#claimable(fresh, site, url);
        this.#claimCheck(fresh, to.claim, url);
        claimed = await this.#claimWrite(own, fresh, to.claim, person);
      }
      let written: string[];
      try {
        written = await this.#apply(own, plan, person);
      } catch (error) {
        if (claimed.length === 0 || (error instanceof MoveRefusedError && error.wrote)) throw error;
        throw new MoveRefusedError('move_partial', {
          url,
          why: whyOf(error),
          wrote: true,
          partial: {
            done: claimed.join(' '),
            notDone: 'The status was not changed, so the slice has not moved on.',
          },
        });
      }
      return await this.#readBack(own, person, site, [...claimed, ...written].join(' '));
    } finally {
      this.#free(mine);
      person.settle();
    }
  }

  /** The team the owning team field holds, in whichever shape its type gives it. */
  #teamOf(issue: Issue): string | null {
    const field = this.#config.owningTeamField;
    if (!field) return null;
    const raw = issue.fields[field];
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (typeof first === 'string') return first.trim() || null;
    if (first && typeof first === 'object') {
      const named = first as { name?: unknown; value?: unknown; title?: unknown };
      for (const one of [named.name, named.value, named.title]) {
        if (typeof one === 'string' && one.trim()) return one.trim();
      }
    }
    return null;
  }

  /**
   * Before anything is written: another team's setting is shown and never written over. Only the
   * field itself is read: a comment, whoever wrote it, says nothing of who owns the slice.
   */
  #claimCheck(issue: Issue, claim: { team: string; owner: string }, url: string | null): void {
    const held = this.#teamOf(issue);
    if (held !== null && held.toLowerCase() !== claim.team.toLowerCase()) {
      throw new MoveRefusedError('owning_team_taken', {
        url,
        taken: { team: oneLine(held, 200), by: null, at: null },
      });
    }
  }

  /**
   * A claim is of a slice not yet started: one already claimed or in flight is not claimed again.
   * Where another team holds it, that team is named, because it is the answer to "whose is it".
   */
  #claimable(issue: Issue, site: Site, url: string | null): void {
    const status = this.#statusStage(issue, site);
    if (status === undefined) throw new MoveRefusedError('unmapped_stage', { url });
    const stage = refineSliceStage(status, labelsOf(issue), this.#config.stageLabels);
    if (isNotStarted(stage)) return;
    const held = this.#teamOf(issue);
    throw new MoveRefusedError('not_claimable', {
      url,
      ...(held === null ? {} : { taken: { team: oneLine(held, 200), by: null, at: null } }),
    });
  }

  /**
   * Whether this person has already said this owner in a comment of this issue (a claim being made
   * again after part of it was): one bounded read of the newest comments, and who the person is.
   * Only a comment by the signed-in account counts; what anyone else wrote says nothing.
   */
  async #ownerSaid(
    own: string,
    claim: { team: string; owner: string },
    person: PersonCredential,
    url: string | null,
  ): Promise<boolean> {
    const me = (await this.whoAmI(person)).accountId;
    const answer = await this.#ask(
      person,
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(own)}/comment?orderBy=-created&maxResults=50`,
    );
    const list = parse(
      z.object({
        comments: z
          .array(
            z.object({
              author: z.object({ accountId: z.string().optional() }).optional(),
              body: z.unknown(),
            }),
          )
          .default([]),
      }),
      this.#ok(answer, url).body,
    );
    const line = `Slice owner: ${oneLine(claim.owner, 200)}`;
    return list.comments.some(
      (one) => one.author?.accountId === me && JSON.stringify(one.body ?? '').includes(line),
    );
  }

  /**
   * The claim's writes, as the person: the owning team (unless it is already this team), and the
   * owner, in the owner field or a comment. Rejects before any write when the field does not offer
   * the team. Answers with a sentence for each thing written.
   */
  async #claimWrite(
    own: string,
    issue: Issue,
    claim: { team: string; owner: string },
    person: PersonCredential,
  ): Promise<string[]> {
    const url = this.#browseUrl(own);
    const field = this.#config.owningTeamField;
    if (!field) throw new MoveRefusedError('not_movable', { url });
    const ownerField = this.#config.sliceOwnerField;
    const fields: Record<string, unknown> = {};
    const written: string[] = [];
    if (this.#teamOf(issue) === null) {
      const meta = parse(
        EditMetaSchema,
        this.#ok(await this.#ask(person, 'GET', `/rest/api/3/issue/${encodeURIComponent(own)}/editmeta`), url)
          .body,
      );
      const entry = meta.fields[field];
      if (entry === undefined) throw new MoveRefusedError('not_movable', { url });
      const allowed = parse(AllowedSchema, entry).allowedValues;
      if (allowed.length === 0) {
        // Jira's own Team field offers no values and takes a team's id; a text field takes the name.
        const known = Object.entries(this.#config.teamIds).find(
          ([name]) => name.toLowerCase() === claim.team.toLowerCase(),
        );
        fields[field] = known ? known[1] : claim.team;
      } else {
        const wanted = claim.team.toLowerCase();
        const found = allowed.find((one) => {
          const named = one as { id?: unknown; name?: unknown; value?: unknown; title?: unknown };
          return [named.name, named.value, named.title].some(
            (name) => typeof name === 'string' && name.toLowerCase() === wanted,
          );
        }) as { id?: unknown } | undefined;
        if (!found || typeof found.id !== 'string' || found.id === '')
          throw new MoveRefusedError('not_movable', { url });
        fields[field] = { id: found.id };
      }
      written.push(`The owning team was set to ${oneLine(claim.team, 200)}.`);
    }
    // An owner already named is not written over.
    const named = ownerField ? issue.fields[ownerField] : null;
    const ownerSet = typeof named === 'string' ? named.trim() !== '' : named !== null && named !== undefined;
    if (ownerField && !ownerSet) {
      fields[ownerField] = oneLine(claim.owner, 200);
      written.push(`The slice owner was set to ${oneLine(claim.owner, 200)}.`);
    }
    if (Object.keys(fields).length > 0) {
      this.#done(
        await this.#ask(person, 'PUT', `/rest/api/3/issue/${encodeURIComponent(own)}`, { fields }),
        url,
      );
    }
    if (!ownerField && !(await this.#ownerSaid(own, claim, person, url))) {
      try {
        await this.addComment(
          own,
          `Slice owner: ${oneLine(claim.owner, 200)}\nTeam: ${oneLine(claim.team, 200)}`,
          person,
        );
      } catch (error) {
        // Nothing was written before it: an ordinary failure. After the team was set: part of a claim.
        if (written.length === 0) throw error;
        throw new MoveRefusedError('move_partial', {
          url,
          why: whyOf(error),
          wrote: true,
          partial: {
            done: written.join(' '),
            notDone: 'The slice owner was not said in a comment, and the status was not changed.',
          },
        });
      }
      written.push(`The slice owner ${oneLine(claim.owner, 200)} was said in a comment.`);
    }
    return written;
  }

  /**
   * What moving one issue to a stage comes to, with nothing written: the transition to make, if
   * the status has to change, and the labels to add and take off. Rejects with the refusal when
   * the move cannot be made as asked. `seen.current` is set to where the issue stands as soon as
   * that is known, so that a refusal can still say where it was.
   */
  async #prepare(
    own: string,
    issue: Issue,
    kind: Kind,
    target: Stage,
    transitionId: string | undefined,
    person: PersonCredential,
    site: Site,
    seen: { current: Stage | null },
    /** One of the stories of a slice shown from several: being at the stage already is then no refusal. */
    together = false,
  ): Promise<Prepared> {
    const url = this.#browseUrl(own);
    const read = this.#statusStage(issue, site);
    if (read === undefined) throw new MoveRefusedError('unmapped_stage', { url });
    // A slice's stages are the book's: a status mapped to Ready, In review or Handover stands for
    // planning, in build or in testing. A task's and a defect's are what the status map says.
    // A feature (an epic) is read by its own status as a slice's stage is, and with the same labels.
    const asKind = (stage: Stage): Stage =>
      kind === 'slice' ? sliceStage(stage) : kind === 'feature' ? stage : taskStage(stage);
    const statusStage = asKind(read);
    const labels = labelsOf(issue);
    const setting = kind === 'slice' || kind === 'feature' ? this.#config.stageLabels : undefined;
    const current =
      kind === 'slice' || kind === 'feature' ? refineSliceStage(statusStage, labels, setting) : statusStage;
    seen.current = current;
    if (together && current === target) return { state: 'already' };
    // By the kind of issue as well as the stages: a task is not moved where only slices go.
    if (!moveAllowed(current, target, kind)) throw new MoveRefusedError('stage_not_on_board');

    // The label that says the target, where one is configured: for a story only.
    const label = (LABEL_STAGES as readonly Stage[]).includes(target)
      ? setting?.[target as LabelStage]
      : undefined;
    /** Whether, in a status of this stage, the right labels alone would show the target. */
    const fits = (stage: Stage): boolean => {
      if (stage === target) return true;
      if (label === undefined) return false;
      if (target === 'closed') return stage === 'released';
      return isNotStarted(stage) && stageIndex(stage) <= stageIndex(target);
    };

    let after = statusStage;
    let chosen: Transition | undefined;
    // A blocked status is shown at a stage it is not really at: leaving it is always a transition.
    if (!fits(statusStage) || this.#isBlocked(issue, site)) {
      const offered = (await this.#transitions(own, person, site)).filter((transition) =>
        fits(asKind(transition.stage)),
      );
      // A status that is the stage itself is the move; one that only a label would finish is the fallback.
      const direct = offered.filter((transition) => asKind(transition.stage) === target);
      // One whose status is the stage by its own name is preferred to one that only reads as it
      // (a slice's In review reads as in build): a site that has both is not asked to choose.
      const exact = direct.filter((transition) => transition.stage === target);
      const candidates = exact.length > 0 ? exact : direct.length > 0 ? direct : offered;
      const doable = candidates.filter((transition) => !transition.needsMore);
      if (transitionId !== undefined) {
        chosen = candidates.find((transition) => transition.id === transitionId);
        if (!chosen) throw new MoveRefusedError('no_such_move', { url });
        if (chosen.needsMore) throw new MoveRefusedError('move_in_jira', { url });
      } else {
        if (candidates.length === 0) throw new MoveRefusedError('no_such_move', { url });
        if (doable.length === 0) throw new MoveRefusedError('move_in_jira', { url });
        if (doable.length > 1) {
          throw new MoveRefusedError('choose_transition', {
            url,
            choices: doable.slice(0, MAX_MOVE_CHOICES).map(
              (transition): MoveChoice => ({
                id: transition.id,
                name: transition.name,
                toStatus: transition.toStatus,
              }),
            ),
          });
        }
        chosen = doable[0];
      }
      if (!chosen) throw new MoveRefusedError('no_such_move', { url });
      after = asKind(chosen.stage);
    }

    // Labels have a say only on a story that has not started, or is released (see refineStage):
    // anywhere else they are left exactly as they are. Worked out before anything is written, so
    // that the person is shown exactly which labels the move changes and says to go ahead.
    const wanted = after === target ? undefined : label;
    const operations: Array<{ add: string } | { remove: string }> = [];
    if (setting !== undefined && (isNotStarted(after) || after === 'released')) {
      const carried = new Map(labels.map((name) => [name.toLowerCase(), name]));
      if (wanted !== undefined && !carried.has(wanted.toLowerCase())) operations.push({ add: wanted });
      for (const stage of LABEL_STAGES) {
        const other = setting[stage];
        if (other === undefined || (wanted !== undefined && same(other, wanted))) continue;
        // Removed by the name it is carried under: Jira's labels keep their letter case.
        const held = carried.get(other.toLowerCase());
        if (held !== undefined) operations.push({ remove: held });
      }
    }
    const adds = operations.flatMap((op) => ('add' in op ? [op.add] : []));
    const removes = operations.flatMap((op) => ('remove' in op ? [op.remove] : []));
    return { state: 'move', target, chosen, operations, adds, removes, wanted };
  }

  /**
   * Makes what `#prepare` worked out for one issue: the transition, then the labels. Answers
   * with what was written, a sentence for each change. Rejects as soon as Jira refuses one; when
   * that is the label step after the status has changed, with exactly what was done and what not.
   */
  async #apply(
    own: string,
    plan: Extract<Prepared, { state: 'move' }>,
    person: PersonCredential,
  ): Promise<string[]> {
    const url = this.#browseUrl(own);
    const { chosen, operations, adds, removes, wanted, target } = plan;
    const written: string[] = [];
    if (chosen) {
      const answer = await this.#ask(
        person,
        'POST',
        `/rest/api/3/issue/${encodeURIComponent(own)}/transitions`,
        {
          transition: { id: chosen.id },
        },
      );
      // A 400 here is the workflow itself saying no: a condition or a validator of the transition.
      if (answer.status === 400) {
        throw new MoveRefusedError('workflow_refused', { url, why: 'Jira answered 400' });
      }
      this.#done(answer, url);
      written.push(`The status was changed to "${chosen.toStatus}".`);
    }
    if (operations.length > 0) {
      try {
        this.#done(
          await this.#ask(person, 'PUT', `/rest/api/3/issue/${encodeURIComponent(own)}`, {
            update: { labels: operations },
          }),
          url,
        );
      } catch (error) {
        if (!(error instanceof MoveRefusedError) && !(error instanceof PortUnavailableError)) throw error;
        // Nothing was changed before this, so it is an ordinary refusal.
        if (!chosen) throw error;
        throw new MoveRefusedError('move_partial', {
          url,
          why: whyOf(error),
          wrote: true,
          partial: {
            done: `The status was changed to "${chosen.toStatus}".`,
            notDone:
              wanted !== undefined && (LABEL_STAGES as readonly Stage[]).includes(target)
                ? `The label that says ${STAGE_WORDS[target as LabelStage]} was not set, so the boards do not show it there yet.`
                : 'The labels that say another stage were not taken off, so the boards may still show it there.',
          },
        });
      }
      for (const name of adds) written.push(`The label ${oneLine(name, 255)} was added.`);
      for (const name of removes) written.push(`The label ${oneLine(name, 255)} was taken off.`);
    }
    return written;
  }

  /**
   * What the tracker's grouping says of these keys, read with the configured account. Counted
   * against the person's bound by what it took, since it is their act that asks: one request is
   * taken before it is asked for, so that a spent bound asks for nothing, and the rest (or the
   * one back, when what was already held served) once it is known.
   */
  async #groupings(keys: readonly string[], person: Metered, fresh: boolean): Promise<StoryGrouping[]> {
    // Nothing to say which stories a slice is: no story is moved, as before there was any way to.
    if (!this.#groupingsOf) throw new MoveRefusedError('not_movable');
    person.spend(1);
    let found: StoryGroupingAnswer;
    try {
      found = await this.#groupingsOf(keys, { fresh });
    } catch (error) {
      person.refund(1);
      if (!(error instanceof PortUnavailableError)) throw error;
      throw new MoveRefusedError('grouping_unavailable', { why: whyOf(error) });
    }
    const took = Number.isInteger(found.requests) && found.requests > 0 ? found.requests : 0;
    if (took === 0) person.refund(1);
    else person.spend(took - 1);
    if (found.groupings.length !== keys.length) throw new MoveRefusedError('grouping_unavailable');
    return found.groupings;
  }

  /** Whether a story's title, as Jira has it now, is one platform's story by the tracker's own rule. */
  #namesPlatform(issue: Issue): boolean {
    // The title exactly as Jira gave it, as the tracker reads it: not the line made of it for showing.
    const title = issue.fields.summary;
    return platformTitle(typeof title === 'string' ? title : '', this.#platforms ?? []) !== null;
  }

  /**
   * The stories a move or a reordering of this story acts on, where stories are shown together:
   * itself, or every story of the slice it is shown as.
   *
   * A title that names no platform is in no slice of several stories, whatever any reading of
   * the stories says: the tracker puts stories together by exactly this rule
   * (`platformTitle`, with the same configured prefixes) and by nothing else, and the title
   * here is the issue's own, just read as the person, which is newer than any search. So such a
   * story needs no fresh reading. What it is still asked is whether the boards show it at all
   * (the tracker's scope), and that is asked of the reading the boards already share.
   *
   * A title that does name a platform is asked about afresh, always.
   */
  async #storiesFor(
    own: string,
    issue: Issue,
    person: Metered,
  ): Promise<Array<{ key: string; platform: string | null }>> {
    if (this.#namesPlatform(issue)) {
      const [grouping] = await this.#groupings([own], person, true);
      return this.#storiesOf(own, grouping);
    }
    const [held] = await this.#groupings([own], person, false);
    return this.#storiesOf(own, held === undefined || this.#shown(held) ? { kind: 'single' } : held);
  }

  /** For a story whose title names no platform: whether the reading held says the boards show it. */
  #shown(held: StoryGrouping): boolean {
    return held.kind === 'single' || held.kind === 'group' || held.kind === 'member';
  }

  /**
   * The stories a move or a reordering of this key acts on: itself, or every story of the slice
   * it is shown as. Refused for a story that is one of another slice's, one the reading of the
   * stories does not hold, a slice of more stories than the cap, and when the reading cannot be had.
   */
  #storiesOf(
    own: string,
    grouping: StoryGrouping | undefined,
  ): Array<{ key: string; platform: string | null }> {
    const url = this.#browseUrl(own);
    if (grouping === undefined) throw new MoveRefusedError('grouping_unavailable');
    switch (grouping.kind) {
      case 'single':
        return [{ key: own, platform: null }];
      case 'member':
        throw new MoveRefusedError('move_the_slice');
      case 'unknown':
        // The boards do not show it (out of scope, say): there is no card to move it from.
        throw new MoveRefusedError('not_movable', { url });
      case 'unavailable':
        throw new MoveRefusedError('grouping_unavailable', { why: oneLine(grouping.why, 200) });
      case 'busy':
        throw new MoveRefusedError('grouping_busy');
      case 'group': {
        // Over the cap nothing is asked about any of its stories: the change is made in Jira.
        if (grouping.members.length > GROUP_MOVE_CAP) throw new MoveRefusedError('group_too_large', { url });
        const stories: Array<{ key: string; platform: string | null }> = [];
        for (const member of grouping.members) {
          // Each is checked as any key is before anything is asked of Jira about it.
          stories.push({ key: this.#ownKey(member.key), platform: oneLine(member.platform, 30) });
        }
        return stories;
      }
    }
  }

  /**
   * Moves the stories of a slice shown from several, together. A dry pass as the person over
   * every story first; no write unless every story that is to move can, and the list of changes
   * was confirmed as it stands now; then one story at a time in the order of their keys,
   * stopping at the first failure. Nothing is rolled back: a reverse transition may not exist,
   * and making one would be a second change nobody asked for.
   *
   * Which stories are to move goes by the direction of the person's act (`groupMemberPart`): no
   * story is ever moved against it, and one that stands where this move cannot be made from is
   * passed over without stopping the rest.
   */
  async #moveGroup(
    slice: string,
    stories: Array<{ key: string; platform: string | null }>,
    lead: Issue,
    to: MoveTo,
    person: Metered,
    site: Site,
  ): Promise<MoveDone> {
    // A slice's stages are the book's: a move to the name Ready is a move to planning, and so on.
    const target = sliceStage(to.stage);
    const keys = stories.map((story) => story.key);
    // A choice of transition for a ticket that is not one of these is not passed over: it is refused.
    const choices = new Map<string, string>();
    for (const [name, id] of Object.entries(to.transitions ?? {})) {
      const key = String(name).toUpperCase();
      if (!keys.includes(key)) throw new MoveRefusedError('bad_issue_key');
      choices.set(key, String(id));
    }
    /** A dead credential and a spent bound are about the person, not one story: they end it all. */
    const ofOneStory = (error: unknown): error is MoveRefusedError =>
      error instanceof MoveRefusedError &&
      error.code !== 'reconnect_needed' &&
      error.code !== 'too_many_requests';

    // The dry pass, first part: every story read as the person, and where each one stands.
    const dry: Dry[] = [];
    const read = new Map<string, Issue>();
    for (const story of stories) {
      const url = this.#browseUrl(story.key);
      const entry: Dry = {
        key: story.key,
        platform: story.platform ?? '',
        title: null,
        status: null,
        from: null,
        part: null,
        plan: null,
        refused: null,
        seen: null,
      };
      try {
        const issue =
          story.key === slice
            ? lead
            : await this.#issue(story.key, person, undefined, to.claim !== undefined);
        read.set(story.key, issue);
        entry.title = titleOf(issue);
        entry.status = this.#statusName(issue, site);
        entry.seen = fingerprint(issue);
        if (this.#movable(issue, site, url) !== 'slice') throw new MoveRefusedError('not_movable', { url });
        const statusStage = this.#statusStage(issue, site);
        if (statusStage === undefined) throw new MoveRefusedError('unmapped_stage', { url });
        entry.from = refineSliceStage(statusStage, labelsOf(issue), this.#config.stageLabels);
      } catch (error) {
        if (!ofOneStory(error)) throw error;
        entry.refused = error;
      }
      dry.push(entry);
    }
    // Where the slice is shown is where the least advanced of its stories stands: that, against
    // the stage asked for, is the direction of the move.
    let shown: Stage | null = null;
    for (const entry of dry) {
      if (entry.from !== null && (shown === null || stageIndex(entry.from) < stageIndex(shown))) {
        shown = entry.from;
      }
    }
    const allRead = dry.every((entry) => entry.refused === null);
    // The act itself has to be a move some board has: from where the slice stands to the stage.
    if (allRead && shown !== null && shown !== target && !moveAllowed(shown, target, 'slice')) {
      throw new MoveRefusedError('stage_not_on_board');
    }
    // Second part: for each story that is to move, what its move comes to. A story left as it
    // is, or passed over, is asked nothing more.
    for (const entry of dry) {
      const issue = read.get(entry.key);
      if (entry.refused || entry.from === null || shown === null || !issue) continue;
      entry.part = groupMemberPart(shown, entry.from, target);
      if (entry.part !== 'will_move') continue;
      try {
        // Only a story that is to move is claimed: one already started (a retry after a part
        // was claimed, or a story that was ahead) is passed over, as any move passes it over.
        if (to.claim) {
          this.#claimCheck(issue, to.claim, this.#browseUrl(entry.key));
          this.#claimable(issue, site, this.#browseUrl(entry.key));
        }
        entry.plan = await this.#prepare(
          entry.key,
          issue,
          'slice',
          target,
          choices.get(entry.key),
          person,
          site,
          { current: null },
          true,
        );
      } catch (error) {
        if (!ofOneStory(error)) throw error;
        entry.refused = error;
      }
    }

    const listedAs = (entry: Dry): MoveMember => {
      const base = {
        key: entry.key,
        platform: entry.platform === '' ? null : entry.platform,
        title: entry.title,
        status: entry.status,
        from: entry.from,
        to: target,
        why: null,
        written: '',
        url: this.#browseUrl(entry.key),
        choices: [],
        labels: null,
      };
      if (entry.refused) {
        return {
          ...base,
          outcome: 'refused',
          reason: entry.refused.code,
          why: entry.refused.why,
          choices: entry.refused.choices,
        };
      }
      if (entry.plan?.state !== 'move') {
        const part = entry.part === 'left' || entry.part === 'skipped' ? entry.part : 'already';
        return { ...base, outcome: part, reason: null };
      }
      const { adds, removes } = entry.plan;
      return {
        ...base,
        outcome: 'will_move',
        reason: null,
        labels:
          adds.length + removes.length === 0
            ? null
            : {
                add: adds.map((name) => oneLine(name, 255)),
                remove: removes.map((name) => oneLine(name, 255)),
              },
      };
    };
    const members = dry.map(listedAs);
    // One that is to move and cannot: none is changed, and each is listed with its reason.
    if (dry.some((entry) => entry.refused && entry.refused.code !== 'choose_transition')) {
      throw new MoveRefusedError('group_refused', { members });
    }
    // Several ways for some: asked of the person, story by story, before anything else.
    if (dry.some((entry) => entry.refused)) throw new MoveRefusedError('choose_transition', { members });
    const movers = dry.filter((entry) => entry.plan?.state === 'move');
    // Every ticket is already there or is left as it is: said, with each one, and nothing written.
    if (movers.length === 0) throw new MoveRefusedError('nothing_to_move', { members });

    // What was confirmed must be exactly what there is now: the same tickets, and the same
    // changes to each, those left and passed over included. The keys sent are only ever
    // compared; they select nothing.
    const plan = groupPlanDigest(
      dry.map((entry, at) => ({
        key: entry.key,
        from: entry.from,
        to: target,
        outcome: members[at]?.outcome ?? 'refused',
        transitionId: entry.plan?.state === 'move' ? (entry.plan.chosen?.id ?? null) : null,
        labels: entry.plan?.state === 'move' ? { add: entry.plan.adds, remove: entry.plan.removes } : null,
      })),
    );
    const confirmed = [...new Set((to.confirmMembers ?? []).map((name) => String(name).toUpperCase()))];
    const sameTickets =
      to.confirmMembers !== undefined &&
      confirmed.length === keys.length &&
      keys.every((key) => confirmed.includes(key));
    if (!sameTickets || to.confirmPlan !== plan) {
      throw new MoveRefusedError('confirm_group', { members, plan });
    }
    // Held: the list was confirmed as it stands, and this is where its first ticket would be changed.
    if (to.hold === true) throw new MoveRefusedError('comment_needed', { members, plan });

    // For each ticket: reading it again, every write, and reading it back, counted before the first write.
    let needed = 0;
    for (const entry of movers)
      if (entry.plan?.state === 'move') needed += writesOf(entry.plan) + 2 + (to.claim ? 5 : 0);
    person.reserve(needed);

    const outcome = members.map(
      (member): MoveMember =>
        member.outcome === 'will_move' ? { ...member, outcome: 'not_attempted' } : member,
    );
    let anyWritten = false;
    let stopped = false;
    for (const [at, entry] of dry.entries()) {
      const member = outcome[at];
      if (entry.plan?.state !== 'move' || !member) continue;
      // Just before its write the ticket is read again, as the person. Somebody may have moved
      // it since the list was shown: at the stage, it counts as done and is not sent again;
      // anything else that is not what the list was made from stops the move here.
      let sent = false;
      try {
        const now = await this.#issue(entry.key, person, undefined, to.claim !== undefined);
        const statusStage = this.#statusStage(now, site);
        const stage =
          statusStage === undefined
            ? null
            : refineSliceStage(statusStage, labelsOf(now), this.#config.stageLabels);
        if (stage === target) {
          outcome[at] = {
            ...member,
            outcome: 'already',
            written: 'It was already there when its turn came.',
          };
          continue;
        }
        if (fingerprint(now) !== entry.seen) throw new MoveRefusedError('changed_meanwhile');
        // The owning team as it is now, not as the list was made: never written over.
        if (to.claim) this.#claimCheck(now, to.claim, this.#browseUrl(entry.key));
        sent = true;
        const claimed = to.claim ? await this.#claimWrite(entry.key, now, to.claim, person) : [];
        let written: string[];
        try {
          written = await this.#apply(entry.key, entry.plan, person);
        } catch (error) {
          if (claimed.length === 0 || (error instanceof MoveRefusedError && error.wrote)) throw error;
          throw new MoveRefusedError('move_partial', {
            why: whyOf(error),
            wrote: true,
            partial: { done: claimed.join(' '), notDone: 'The status was not changed.' },
          });
        }
        outcome[at] = { ...member, outcome: 'moved', written: [...claimed, ...written].join(' ') };
        anyWritten = true;
      } catch (error) {
        if (error instanceof MoveRefusedError) {
          outcome[at] = error.wrote
            ? {
                ...member,
                outcome: 'partial',
                reason: 'move_partial',
                why: error.why,
                written: error.partial?.done ?? '',
              }
            : { ...member, outcome: 'failed', reason: error.code, why: error.why };
          anyWritten ||= error.wrote;
        } else if (error instanceof PortUnavailableError) {
          if (sent) {
            // Jira did not answer the write: whether it was made is not known, and is said as that.
            outcome[at] = { ...member, outcome: 'unknown', reason: 'jira_unavailable', why: whyOf(error) };
            anyWritten = true;
          } else {
            // It could not be read again, so nothing was sent for it: it is not changed.
            outcome[at] = { ...member, outcome: 'failed', reason: 'jira_unavailable', why: whyOf(error) };
          }
        } else throw error;
        stopped = true;
        break;
      }
    }
    if (stopped) {
      // Stopped at the first failure, with nothing put back. With nothing written it is a plain
      // refusal; otherwise it is part of a move, and the board has to be read again.
      throw new MoveRefusedError(anyWritten ? 'move_partial' : 'group_refused', {
        members: outcome,
        wrote: anyWritten,
      });
    }

    // Jira accepted every change. Whatever becomes of reading them back, the move was made.
    const moved = outcome.filter((member) => member.outcome === 'moved').map((member) => member.key);
    const stood = outcome.filter((member) => member.outcome !== 'moved').map((member) => member.key);
    const written = [
      ...(moved.length > 0 ? [`${listed(moved)} ${moved.length === 1 ? 'was' : 'were'} moved.`] : []),
      ...(stood.length > 0
        ? [
            `${listed(stood)} ${stood.length === 1 ? 'was' : 'were'} left as ${stood.length === 1 ? 'it was' : 'they were'}.`,
          ]
        : []),
    ]
      .join(' ')
      .slice(0, 400);
    // Where the slice stands is where the least advanced of its stories does: those moved, as
    // read back, and the others as they were read. With one not read back that is not known,
    // and is not guessed.
    let least: Stage | null = null;
    let known = true;
    let leadNow: IssueNow | null = null;
    for (const [at, entry] of dry.entries()) {
      let stage: Stage | null = outcome[at]?.outcome === 'already' ? target : entry.from;
      if (outcome[at]?.outcome === 'moved') {
        const back = await this.#readBack(entry.key, person, site, '');
        if (entry.key === slice) leadNow = back.now;
        stage = back.now?.stage ?? null;
      }
      if (stage === null) known = false;
      else if (least === null || stageIndex(stage) < stageIndex(least)) least = stage;
    }
    const now: IssueNow | null =
      !known || least === null ? null : { ...(leadNow ?? this.#now(lead, site)), key: slice, stage: least };
    return { now, written, members: outcome };
  }

  async rank(
    key: string,
    where: { before: string } | { after: string },
    as: PersonCredential,
    budget?: CallBudget,
  ): Promise<MoveDone> {
    const own = this.#ownKey(key);
    const other = this.#ownKey('before' in where ? where.before : where.after);
    if (other === own) throw new MoveRefusedError('bad_issue_key');
    const person = new Metered(as, budget);
    const mine: string[] = [];
    try {
      // One move or reordering of a slice at a time: both are held, the one reordered and the
      // one it goes before or after, from here (before anything is asked) to the write.
      this.#take([own, other], mine);
      const source = await this.#rank();
      // Our own adapter's words on why, never Jira's: bounded all the same.
      if (source.from === null) {
        throw new MoveRefusedError('rank_unavailable', { why: oneLine(source.why, 200) });
      }
      if (!RANK_FIELD_ID.test(source.from)) throw new MoveRefusedError('rank_unavailable');
      const rankField = source.from;
      const site = await this.#site();
      const together = this.#platforms !== null;
      // Every one is read as the person first, exactly as for a move: each must be there for
      // them to see, be the issue that was asked for, and be a slice that can be moved. Rank is
      // the order of slices; an epic, a defect or a task has no place in it here.
      const ranks = new Map<string, string | null>();
      const reading = async (each: string): Promise<Issue> => {
        const issue = await this.#issue(each, person, together ? rankField : undefined);
        if (this.#movable(issue, site, this.#browseUrl(each)) !== 'slice') {
          throw new MoveRefusedError('not_movable', { url: this.#browseUrl(each) });
        }
        ranks.set(each, rankOf(issue.fields[rankField]));
        return issue;
      };
      const first = await reading(own);
      const second = await reading(other);
      // With stories shown together, a slice is reordered as all its stories, and stands where
      // they stand: which stories those are is the tracker's to say. Afresh when either title
      // names a platform; see `#storiesFor` for why a title that names none needs no fresh reading.
      let block = [own];
      let others = [other];
      if (together) {
        const fresh = this.#namesPlatform(first) || this.#namesPlatform(second);
        const [mineIs, theirsIs] = await this.#groupings([own, other], person, fresh);
        const storiesOf = (each: string, issue: Issue, found: StoryGrouping | undefined): string[] =>
          this.#storiesOf(
            each,
            !this.#namesPlatform(issue) && found !== undefined && this.#shown(found)
              ? { kind: 'single' }
              : found,
          ).map((story) => story.key);
        block = storiesOf(own, first, mineIs);
        others = storiesOf(other, second, theirsIs);
        if (block.some((story) => others.includes(story))) throw new MoveRefusedError('bad_issue_key');
        this.#take([...block, ...others], mine);
        for (const each of [...block, ...others]) if (!ranks.has(each)) await reading(each);
      }
      const byRank = (keys: string[]): string[] => {
        if (keys.length === 1) return keys;
        // Their order among themselves is kept, so every one of them has to have a place in it.
        if (keys.some((story) => (ranks.get(story) ?? null) === null)) {
          throw new MoveRefusedError('rank_unavailable', { why: 'a story of the slice has no rank' });
        }
        return [...keys].sort(
          (a, b) => compareRank(ranks.get(a) ?? null, ranks.get(b) ?? null) || (a < b ? -1 : 1),
        );
      };
      block = byRank(block);
      others = byRank(others);
      // Before a slice of several stories is before the best ranked of them, and after it is
      // after the worst: the block then lands wholly on the right side of every one.
      const before = 'before' in where;
      const anchor = (before ? others[0] : others[others.length - 1]) ?? other;
      person.reserve(2);
      const answer = await this.#ask(person, 'PUT', '/rest/agile/1.0/issue/rank', {
        issues: block,
        ...(before ? { rankBeforeIssue: anchor } : { rankAfterIssue: anchor }),
        rankCustomFieldId: Number(rankField.slice('customfield_'.length)),
      });
      // 207 is how the agile API says "not all of them": with one issue asked for, that is none.
      if (answer.status === 207) {
        if (block.length === 1) {
          throw new MoveRefusedError('jira_conflict', {
            url: this.#browseUrl(own),
            why: 'Jira answered 207',
          });
        }
        throw this.#partlyRanked(own, block, answer.body);
      }
      this.#done(answer, this.#browseUrl(own));
      const placed = before ? `just before ${other}` : `just after ${other}`;
      const written =
        block.length === 1
          ? `It was put ${placed} in the order of rank.`
          : `${listed(block)} were put ${placed} in the order of rank.`.slice(0, 400);
      return await this.#readBack(own, person, site, written, rankField);
    } finally {
      this.#free(mine);
      person.settle();
    }
  }

  /**
   * What Jira's answer that it reordered only some of a block comes to. Its entries are read
   * for a key and a status and nothing else (never its words). Only when every story of the
   * block is accounted for, once, is it said which were reordered and which were not; anything
   * less and it is said that it is not known which, or whether any.
   */
  #partlyRanked(own: string, block: readonly string[], body: unknown): MoveRefusedError {
    const url = this.#browseUrl(own);
    const why = 'Jira answered 207';
    const unknown = new MoveRefusedError('move_partial', {
      url,
      why,
      wrote: true,
      partial: {
        done: 'Jira answered that it did not reorder every story of this slice.',
        notDone: 'It is not known which were reordered, or whether any was.',
      },
    });
    const answer = RankAnswerSchema.safeParse(body);
    if (!answer.success) return unknown;
    const said = new Map<string, boolean>();
    for (const raw of answer.data.entries) {
      const entry = RankEntrySchema.safeParse(raw);
      if (!entry.success) return unknown;
      const key = entry.data.issueKey.toUpperCase();
      if (!block.includes(key) || said.has(key)) return unknown;
      said.set(key, entry.data.status >= 200 && entry.data.status < 300);
    }
    if (said.size !== block.length) return unknown;
    const ranked = block.filter((key) => said.get(key) === true);
    const not = block.filter((key) => said.get(key) !== true);
    // Jira says none of them was: nothing was changed.
    if (ranked.length === 0) return new MoveRefusedError('jira_conflict', { url, why });
    // It answered 207 and yet lists every one as reordered: it does not add up, so nothing is claimed.
    if (not.length === 0) return unknown;
    const were = (keys: readonly string[], verb: string) =>
      `${listed(keys)} ${keys.length === 1 ? 'was' : 'were'} ${verb}.`;
    return new MoveRefusedError('move_partial', {
      url,
      why,
      wrote: true,
      partial: { done: were(ranked, 'reordered'), notDone: were(not, 'not') },
    });
  }

  async priorities(
    key: string,
    as: PersonCredential,
  ): Promise<{ current: string | null; allowed: string[] }> {
    const own = this.#ownKey(key);
    const site = await this.#site();
    const issue = await this.#defect(own, as, site);
    const allowed = await this.#allowedPriorities(own, as, site);
    return { current: priorityOf(issue, site), allowed: allowed.map((priority) => priority.name) };
  }

  async setPriority(key: string, priority: string, as: PersonCredential): Promise<MoveDone> {
    const own = this.#ownKey(key);
    const site = await this.#site();
    await this.#defect(own, as, site);
    // One of the site's own names, whose id is among those Jira lists for this issue and this
    // person: or nothing is sent. The name the person's Jira shows for it is not looked at.
    const chosen =
      typeof priority === 'string'
        ? (await this.#allowedPriorities(own, as, site)).find((allowed) => allowed.name === priority)
        : undefined;
    if (!chosen) throw new MoveRefusedError('priority_not_allowed');
    this.#done(
      await this.#ask(as, 'PUT', `/rest/api/3/issue/${encodeURIComponent(own)}`, {
        fields: { priority: { id: chosen.id } },
      }),
      this.#browseUrl(own),
    );
    return this.#readBack(own, as, site, `The priority was set to "${chosen.name}".`);
  }

  /**
   * The issue read again after Jira accepted a write. A read that fails here, in any way, does
   * not undo what was written and is never a refusal: the move was made, and this says so.
   */
  async #readBack(
    own: string,
    as: PersonCredential,
    site: Site,
    written: string,
    rankField?: string,
  ): Promise<MoveDone> {
    try {
      return { now: this.#now(await this.#issue(own, as, rankField), site, rankField), written };
    } catch (error) {
      if (error instanceof MoveRefusedError || error instanceof PortUnavailableError)
        return { now: null, written };
      throw error;
    }
  }

  /**
   * The kind of issue, when it is one that is moved from the boards: a story, a sub-task or a
   * defect, by the id of its type. Refused otherwise, and for a story that `tracker.scope` leaves
   * off the boards. Where stories are shown together as one slice, which stories a move then
   * acts on is asked of the tracker's grouping: see `#storiesOf`.
   */
  #movable(issue: Issue, site: Site, url: string | null): Kind {
    const kind = this.#kind(issue, site);
    if (kind === null) throw new MoveRefusedError('not_movable', { url });
    if (kind === 'slice' && !this.#inScope(issue)) throw new MoveRefusedError('not_movable', { url });
    return kind;
  }

  /**
   * The parts of `tracker.scope` that one issue can be asked about from what was just read of it:
   * the label and the features. A scope clause of JQL, and a scope by sprints, cannot be asked of
   * one issue without a search of their own, and are not applied here. For a story only: the
   * scope narrows the list of slices, and never defects.
   */
  #inScope(issue: Issue): boolean {
    const scope = this.#config.scope;
    if (!scope) return true;
    if (scope.label !== undefined && !labelsOf(issue).some((label) => same(label, scope.label ?? ''))) {
      return false;
    }
    if (scope.features !== undefined) {
      const parent = z.object({ key: z.string() }).safeParse(issue.fields.parent);
      if (!parent.success || !scope.features.includes(parent.data.key.toUpperCase())) return false;
    }
    return true;
  }

  /** The key in Jira's own letter case. One that is not a key of the configured project is refused here. */
  #ownKey(key: unknown): string {
    const match = typeof key === 'string' ? key.match(KEY) : null;
    if (!match || !same(match[1] ?? '', this.#config.projectKey)) throw new MoveRefusedError('bad_issue_key');
    return (key as string).toUpperCase();
  }

  #browseUrl(key: string): string | null {
    let url: string;
    try {
      url = new URL(`/browse/${encodeURIComponent(key)}`, this.#config.baseUrl).toString();
    } catch {
      return null;
    }
    return isLinkUrl(url) ? url : null;
  }

  /** The issue as the person sees it. One Jira answers for under another key was moved: it is not ours. */
  async #issue(own: string, as: PersonCredential, rankField?: string, claiming = false): Promise<Issue> {
    const fields = [
      'issuetype',
      'status',
      'labels',
      'priority',
      'parent',
      // The title says whether it is one platform's story: asked for only where that matters.
      ...(this.#platforms ? ['summary'] : []),
      ...(rankField ? [rankField] : []),
      ...(claiming && this.#config.owningTeamField ? [this.#config.owningTeamField] : []),
      ...(claiming && this.#config.sliceOwnerField ? [this.#config.sliceOwnerField] : []),
    ];
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}?fields=${encodeURIComponent(fields.join(','))}`;
    const issue = parse(IssueSchema, this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own)).body);
    if (issue.key.toUpperCase() !== own) throw new MoveRefusedError('issue_not_found');
    return issue;
  }

  async #defect(own: string, as: PersonCredential, site: Site): Promise<Issue> {
    const issue = await this.#issue(own, as);
    if (this.#kind(issue, site) !== 'defect') throw new MoveRefusedError('not_a_defect');
    return issue;
  }

  /** By the id of its type, against the site's own list: the name it comes with is the asker's Jira's. */
  #kind(issue: Issue, site: Site): Kind | null {
    const type = IdSchema.safeParse(issue.fields.issuetype);
    if (!type.success) return null;
    // An incident or a toil item is that and nothing else, by the one decision every list goes
    // by (`recognisedAs`): an incident is moved as itself, and a toil item is not moved from here.
    const name = site.typeName.get(type.data.id);
    const as = name === undefined ? null : recognisedAs(this.#config, name, issue.fields.labels);
    if (as === 'incident') return 'incident';
    if (as === 'toil') return null;
    return site.kindOf.get(type.data.id) ?? null;
  }

  /** The site's own name for the issue's status, as one bounded line. Null when it has none the site lists. */
  #statusName(issue: Issue, site: Site): string | null {
    const id = statusIdOf(issue);
    const name = oneLine((id === null ? undefined : site.statusName.get(id)) ?? '', MAX_MOVE_NAME);
    return name === '' ? null : name;
  }

  #isBlocked(issue: Issue, site: Site): boolean {
    const id = statusIdOf(issue);
    return id !== null && site.blocked.has(id);
  }

  /** As the tracker reads it: the mapped stage, or the one stage a blocked status is shown at. */
  #statusStage(issue: Issue, site: Site): Stage | undefined {
    const id = statusIdOf(issue);
    if (id === null) return undefined;
    return site.stageOf.get(id) ?? (site.blocked.has(id) ? this.#config.blockedStage : undefined);
  }

  /** What the workflow offers this person from where the issue is, to a status that is mapped. */
  async #transitions(own: string, as: PersonCredential, site: Site): Promise<Transition[]> {
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}/transitions?expand=transitions.fields`;
    const answer = this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own));
    const listed = parse(TransitionsSchema, answer.body).transitions.slice(0, MAX_TRANSITIONS);
    const found: Transition[] = [];
    for (const entry of listed) {
      const transition = TransitionSchema.safeParse(entry);
      if (!transition.success) continue;
      // Only a status the status map names, found by its id: a blocked status stands for no
      // place in the flow, and the name the person is shown for a status is never compared.
      const stage = site.stageOf.get(transition.data.to.id);
      if (stage === undefined) continue;
      const fields = Object.values(transition.data.fields ?? {});
      found.push({
        id: transition.data.id,
        // The transition's own name, in the person's words: it is theirs to choose by, and only shown.
        name: oneLine(transition.data.name, MAX_MOVE_NAME),
        toStatus: oneLine(site.statusName.get(transition.data.to.id) ?? '', MAX_MOVE_NAME),
        stage,
        // Any required field counts, whether or not it has a default: what the screen would ask
        // is not ours to answer. And a transition Jira lists without saying either way is not
        // taken to need nothing.
        needsMore:
          transition.data.hasScreen !== false ||
          transition.data.fields === undefined ||
          fields.some((field) => (field as { required?: unknown } | null)?.required === true),
      });
    }
    return found;
  }

  /** The priorities Jira lets this person set on the issue, each by its id and the site's own name for it. */
  async #allowedPriorities(
    own: string,
    as: PersonCredential,
    site: Site,
  ): Promise<Array<{ id: string; name: string }>> {
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}/editmeta`;
    const meta = parse(EditMetaSchema, this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own)).body);
    // No priority among what this person may edit: nothing is allowed.
    const field = AllowedSchema.safeParse(meta.fields.priority);
    if (!field.success) return [];
    const allowed: Array<{ id: string; name: string }> = [];
    for (const entry of field.data.allowedValues.slice(0, MAX_PRIORITIES)) {
      const priority = PrioritySchema.safeParse(entry);
      if (!priority.success) continue;
      // An id the site's own list does not have is not one that can be named, so not one to offer.
      const name = site.priorityName.get(priority.data.id);
      if (
        name === undefined ||
        name.length > MAX_PRIORITY_NAME ||
        oneLine(name, MAX_PRIORITY_NAME) !== name
      ) {
        continue;
      }
      allowed.push({ id: priority.data.id, name });
    }
    return allowed;
  }

  #now(issue: Issue, site: Site, rankField?: string): IssueNow {
    const statusStage = this.#statusStage(issue, site);
    const isSlice = this.#kind(issue, site) === 'slice';
    const setting = isSlice ? this.#config.stageLabels : undefined;
    // The site's own name for the status: the one the config maps, whatever the person is shown.
    const id = statusIdOf(issue);
    const status = oneLine((id === null ? undefined : site.statusName.get(id)) ?? '', MAX_MOVE_NAME);
    return {
      key: issue.key.toUpperCase(),
      stage:
        statusStage === undefined
          ? null
          : isSlice
            ? refineSliceStage(statusStage, labelsOf(issue), setting)
            : statusStage,
      status: status === '' ? null : status,
      priority: priorityOf(issue, site),
      rank: rankField ? rankOf(issue.fields[rankField]) : null,
    };
  }

  /** A read that worked, or the refusal its status stands for. */
  #ok(answer: Answer, url: string | null = null): Answer {
    if (answer.status === 200) return answer;
    throw this.#refused(answer.status, url);
  }

  /** A write that worked: Jira answers these with 204, and sometimes 200. */
  #done(answer: Answer, url: string | null): void {
    if (answer.status === 204 || answer.status === 200) return;
    throw this.#refused(answer.status, url);
  }

  /**
   * What a failing status means, in our words. Nothing Jira wrote is read for this: its text is
   * about its own workflow and fields, and is not ours to show.
   */
  #refused(status: number, url: string | null): Error {
    const why = `Jira answered ${status}`;
    const code: MoveRefusal | null =
      status === 401
        ? 'reconnect_needed'
        : status === 403
          ? 'not_allowed_by_jira'
          : status === 404
            ? 'issue_not_found'
            : status === 400 || status === 409 || status === 422
              ? 'jira_conflict'
              : // Too many requests: Jira did not do what was asked, and says to come back.
                status === 429
                ? 'jira_busy'
                : null;
    if (code === null) return new PortUnavailableError('tracker', new Error(why));
    return new MoveRefusedError(code, { url, why });
  }

  /**
   * One request to the configured site, as the person. The address is the configured origin and a
   * path made in this file; redirects are refused, so the credential cannot be sent on elsewhere.
   */
  async #ask(
    as: PersonCredential,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<Answer> {
    let authorization: string;
    try {
      authorization = await as.authorization();
    } catch (error) {
      // The bound on requests, said by our own wrapper: nothing of a credential is in it.
      if (error instanceof MoveRefusedError && error.code === 'too_many_requests') throw error;
      // Atlassian could not be asked to refresh: not the same as the credential being refused.
      if (error instanceof PortUnavailableError) throw error;
      // Why is not said: what a credential fails with may hold part of it.
      throw new MoveRefusedError('reconnect_needed');
    }
    if (typeof authorization !== 'string' || !AUTHORIZATION.test(authorization)) {
      throw new MoveRefusedError('reconnect_needed');
    }
    let response: Response;
    try {
      // An OAuth access token goes to the gateway for the configured site; a pasted token to the site.
      const base =
        authorization.startsWith('Bearer ') && this.oauth !== null
          ? atlassianGateway(await this.oauth.cloudId())
          : this.#config.baseUrl;
      response = await this.#fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The person's credential goes to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status === 207) {
      // "Not all of them": which is in the body, read within the same bound. One that cannot be
      // read is no answer to that, and is treated as none.
      try {
        return { status: 207, body: await readJson(response, MAX_ANSWER_BYTES) };
      } catch {
        return { status: 207, body: undefined };
      }
    }
    if (response.status !== 200) {
      // Whatever came with it is not read: a failure's text is Jira's, and a success here has none.
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, body: undefined };
    }
    return { status: 200, body: await readJson(response, MAX_ANSWER_BYTES) };
  }
}

/** How many writes a prepared move makes: the transition, and the labels. */
const writesOf = (plan: Extract<Prepared, { state: 'move' }>): number =>
  (plan.chosen ? 1 : 0) + (plan.operations.length > 0 ? 1 : 0);

const statusIdOf = (issue: Issue): string | null => {
  const status = IdSchema.safeParse(issue.fields.status);
  return status.success ? status.data.id : null;
};

/** The issue's own title as one bounded line, or null when it has none. Only ever shown as text, and read for its prefix. */
function titleOf(issue: Issue): string | null {
  const title = issue.fields.summary;
  if (typeof title !== 'string') return null;
  const line = oneLine(title, MAX_MEMBER_TITLE);
  return line === '' ? null : line;
}

/** What a move's plan for an issue was made from: its status and its labels. Changed, and the plan is not for it. */
function fingerprint(issue: Issue): string {
  return JSON.stringify([statusIdOf(issue), [...labelsOf(issue)].sort()]);
}

function labelsOf(issue: Issue): string[] {
  const labels = issue.fields.labels;
  if (!Array.isArray(labels)) return [];
  return labels.slice(0, MAX_LABELS).filter((label): label is string => typeof label === 'string');
}

/** The site's own name for the issue's priority, by its id. Null when it has none, or one the site does not list. */
function priorityOf(issue: Issue, site: Site): string | null {
  const priority = IdSchema.safeParse(issue.fields.priority);
  if (!priority.success) return null;
  const name = oneLine(site.priorityName.get(priority.data.id) ?? '', MAX_PRIORITY_NAME);
  return name === '' ? null : name;
}

/** Our own few words on why a request failed: a status, or that Jira could not be reached. */
function whyOf(error: unknown): string | null {
  if (error instanceof MoveRefusedError) return error.why;
  if (error instanceof PortUnavailableError && error.cause instanceof Error) {
    return oneLine(error.cause.message, 200);
  }
  return null;
}
