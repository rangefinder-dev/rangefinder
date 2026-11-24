import {
  compareRank,
  GROUP_MOVE_CAP,
  type IssueNow,
  isLinkUrl,
  isNotStarted,
  MAX_MOVE_CHOICES,
  MAX_MOVE_NAME,
  MAX_PRIORITY_NAME,
  type MoveChoice,
  type MoveRefusal,
  moveAllowed,
  rankOf,
  STAGES,
  type Stage,
  stageIndex,
} from '@rangefinder-dev/core';
import {
  type CallBudget,
  groupPlanDigest,
  type MoveDone,
  type MoveMember,
  MoveRefusedError,
  type MoveTo,
  type PersonCredential,
  PortUnavailableError,
  type RankSource,
  type TrackerAccount,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { JiraConfigError, type JiraTrackerConfig } from './config.js';
import { describeFailure, parseAnswer as parse, readJson } from './http.js';
import { JIRA_ID, type JiraNames } from './names.js';
import { apiTokenCredential } from './person-credential.js';
import { listed, type StoryGrouping } from './platform-stories.js';
import { RANK_FIELD_ID } from './rank-field.js';
import { LABEL_STAGES, type LabelStage, refineStage } from './stage-labels.js';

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

/**
 * What reading the stories afresh, to know which of them a slice is, counts for against a
 * person's bound on requests: it is made with the configured account and may take several
 * requests, so it is counted as this many, whatever it took.
 */
const GROUPING_COST = 10;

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
  'being-sliced': 'Being sliced',
  committed: 'Committed',
  closed: 'Closed',
};

type Kind = 'slice' | 'task' | 'defect';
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
  from: Stage | null;
  plan: Prepared | null;
  refused: MoveRefusedError | null;
}

/**
 * A person's credential for the length of one act, counting each request made with it against
 * the bound its caller keeps. A request past the bound is not made: it is refused here, before
 * the credential is even asked for. `reserve` takes what a run of writes needs in one go, before
 * the first of them, so that the bound can never stop a move half way.
 */
class Metered implements PersonCredential {
  readonly #as: PersonCredential;
  readonly #budget: CallBudget | undefined;
  #reserved = 0;
  constructor(as: PersonCredential, budget: CallBudget | undefined) {
    this.#as = as;
    this.#budget = budget;
  }
  /** Counts so many requests now, to be made later or (for the reading of the stories) made otherwise. */
  spend(calls: number, keep = false): void {
    if (!this.#budget) return;
    if (!this.#budget.take(calls)) throw new MoveRefusedError('too_many_requests');
    if (keep) this.#reserved += calls;
  }
  reserve(calls: number): void {
    this.spend(calls, true);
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
   * With `tracker.platformStories`: what the tracker's grouping says of each of these keys, from
   * a reading of the stories made at that moment (`JiraTracker.storyGroupings`). It is the only
   * source of which stories a slice is: no caller of a move can name them. Without it, where the
   * config shows stories together, no story is moved or ranked at all.
   */
  groupings?: (keys: readonly string[]) => Promise<StoryGrouping[]>;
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
export class JiraMoves implements TrackerMoves {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #rank: () => Promise<RankSource>;
  readonly #names: () => Promise<JiraNames>;
  readonly #groupingsOf: ((keys: readonly string[]) => Promise<StoryGrouping[]>) | undefined;

  /** Refuses to be built unless the config switches moves on. */
  constructor(config: JiraTrackerConfig, options: JiraMovesOptions) {
    if (config.moves?.enabled !== true) {
      throw new JiraConfigError('Moving work is off: set tracker.moves.enabled to true to allow it.');
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#rank = options.rank;
    this.#names = options.names;
    this.#groupingsOf = options.groupings;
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
    const { issueTypes, defects } = this.#config;
    const kindOf = new Map<string, Kind>();
    for (const [id, name] of names.types) {
      if (same(name, issueTypes.slice)) kindOf.set(id, 'slice');
      else if (same(name, issueTypes.task)) kindOf.set(id, 'task');
      else if (defects && same(name, defects.issueType)) kindOf.set(id, 'defect');
    }
    return { stageOf, blocked, statusName: names.statuses, kindOf, priorityName: names.priorities };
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

  async moveToStage(key: string, to: MoveTo, as: PersonCredential, budget?: CallBudget): Promise<MoveDone> {
    const own = this.#ownKey(key);
    const target = to.stage;
    if (!(STAGES as readonly string[]).includes(target)) throw new MoveRefusedError('stage_not_on_board');
    const url = this.#browseUrl(own);
    if (to.transitionId !== undefined && !TRANSITION_ID.test(to.transitionId)) {
      throw new MoveRefusedError('no_such_move', { url });
    }
    const person = new Metered(as, budget);
    const site = await this.#site();
    const issue = await this.#issue(own, person);
    const kind = this.#movable(issue, site, url);
    if (kind === 'slice' && this.#config.platformStories) {
      // Which stories the slice is, is the tracker's to say, from a reading made now. Nothing
      // the request carries can add a story to it.
      const [grouping] = await this.#groupings([own], person);
      const stories = this.#storiesOf(own, grouping);
      const confirmed = (to.confirmMembers ?? []).map((name) => String(name).toUpperCase());
      // A slice of one story moves as any story does. But a confirmation made for another set
      // of stories is not one for this: the one there now is shown, to be confirmed afresh.
      const alone = stories.length === 1 && (confirmed.length === 0 || confirmed.join() === own);
      if (!alone) return this.#moveGroup(own, stories, issue, to, person, site);
    }
    const plan = await this.#prepare(own, issue, kind, target, to.transitionId, person, site, {
      current: null,
    });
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
    // Everything the writes and the reading back need is counted before the first write: the
    // bound on requests can refuse a move, but never leave one half made.
    person.reserve(writesOf(plan) + 1);
    const written = await this.#apply(own, plan, person);
    return this.#readBack(own, person, site, written.join(' '));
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
    const statusStage = this.#statusStage(issue, site);
    if (statusStage === undefined) throw new MoveRefusedError('unmapped_stage', { url });
    const labels = labelsOf(issue);
    const setting = kind === 'slice' ? this.#config.stageLabels : undefined;
    const current = refineStage(statusStage, labels, setting);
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
        fits(transition.stage),
      );
      // A status that is the stage itself is the move; one that only a label would finish is the fallback.
      const direct = offered.filter((transition) => transition.stage === target);
      const candidates = direct.length > 0 ? direct : offered;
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
      after = chosen.stage;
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
   * What the tracker's grouping says of these keys, from a reading of the stories made now with
   * the configured account. Counted against the person's bound, since it is their act that asks.
   */
  async #groupings(keys: readonly string[], person: Metered): Promise<StoryGrouping[]> {
    // Nothing to say which stories a slice is: no story is moved, as before there was any way to.
    if (!this.#groupingsOf) throw new MoveRefusedError('not_movable');
    person.spend(GROUPING_COST);
    let found: StoryGrouping[];
    try {
      found = await this.#groupingsOf(keys);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      throw new MoveRefusedError('grouping_unavailable', { why: whyOf(error) });
    }
    if (found.length !== keys.length) throw new MoveRefusedError('grouping_unavailable');
    return found;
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
   * Moves every story of a slice shown from several, together. A dry pass as the person over
   * every story first; no write unless every one can make the move and the list of changes was
   * confirmed as it stands now; then one story at a time in the order of their keys, stopping at
   * the first failure. Nothing is rolled back: a reverse transition may not exist, and making
   * one would be a second change nobody asked for.
   */
  async #moveGroup(
    slice: string,
    stories: Array<{ key: string; platform: string | null }>,
    lead: Issue,
    to: MoveTo,
    person: Metered,
    site: Site,
  ): Promise<MoveDone> {
    const target = to.stage;
    const keys = stories.map((story) => story.key);
    // A choice of transition for a ticket that is not one of these is not passed over: it is refused.
    const choices = new Map<string, string>();
    for (const [name, id] of Object.entries(to.transitions ?? {})) {
      const key = String(name).toUpperCase();
      if (!keys.includes(key)) throw new MoveRefusedError('bad_issue_key');
      choices.set(key, String(id));
    }

    // The dry pass: every story read as the person, and what its move comes to worked out.
    const dry: Dry[] = [];
    for (const story of stories) {
      const seen: { current: Stage | null } = { current: null };
      const url = this.#browseUrl(story.key);
      const entry: Dry = {
        key: story.key,
        platform: story.platform ?? '',
        from: null,
        plan: null,
        refused: null,
      };
      try {
        const issue = story.key === slice ? lead : await this.#issue(story.key, person);
        if (this.#movable(issue, site, url) !== 'slice') throw new MoveRefusedError('not_movable', { url });
        entry.plan = await this.#prepare(
          story.key,
          issue,
          'slice',
          target,
          choices.get(story.key),
          person,
          site,
          seen,
          true,
        );
      } catch (error) {
        // A dead credential and a spent bound are about the person, not this story: they end it all.
        if (
          !(error instanceof MoveRefusedError) ||
          error.code === 'reconnect_needed' ||
          error.code === 'too_many_requests'
        ) {
          throw error;
        }
        entry.refused = error;
      }
      entry.from = seen.current;
      dry.push(entry);
    }

    const listedAs = (entry: Dry): MoveMember => {
      const base = {
        key: entry.key,
        platform: entry.platform === '' ? null : entry.platform,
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
      if (entry.plan?.state !== 'move') return { ...base, outcome: 'already', reason: null };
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
    // One that cannot make the move at all: none is changed, and each is listed with its reason.
    if (dry.some((entry) => entry.refused && entry.refused.code !== 'choose_transition')) {
      throw new MoveRefusedError('group_refused', { members });
    }
    // Several ways for some: asked of the person, story by story, before anything else.
    if (dry.some((entry) => entry.refused)) throw new MoveRefusedError('choose_transition', { members });
    const movers = dry.filter((entry) => entry.plan?.state === 'move');
    if (movers.length === 0) throw new MoveRefusedError('stage_not_on_board');

    // What was confirmed must be exactly what there is now: the same tickets, and the same
    // changes to each. The keys sent are only ever compared; they select nothing.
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

    // Every write, and every reading back, counted before the first write.
    let needed = 0;
    for (const entry of movers) if (entry.plan?.state === 'move') needed += writesOf(entry.plan) + 1;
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
      try {
        const written = await this.#apply(entry.key, entry.plan, person);
        outcome[at] = { ...member, outcome: 'moved', written: written.join(' ') };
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
          // Jira did not answer the write: whether it was made is not known, and is said as that.
          outcome[at] = { ...member, outcome: 'unknown', reason: 'jira_unavailable', why: whyOf(error) };
          anyWritten = true;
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
    const stood = outcome.filter((member) => member.outcome === 'already').map((member) => member.key);
    const written = [
      `${listed(moved)} ${moved.length === 1 ? 'was' : 'were'} moved.`,
      ...(stood.length > 0 ? [`${listed(stood)} ${stood.length === 1 ? 'was' : 'were'} already there.`] : []),
    ]
      .join(' ')
      .slice(0, 400);
    let least: Stage | null = target;
    let leadNow: IssueNow | null = null;
    for (const key of moved) {
      const read = await this.#readBack(key, person, site, '');
      if (key === slice) leadNow = read.now;
      const stage = read.now?.stage ?? null;
      if (stage === null || least === null) least = null;
      else if (stageIndex(stage) < stageIndex(least)) least = stage;
    }
    // Where the slice stands is where the least advanced of its stories does. With one of them
    // not read back that is not known, and is not guessed.
    const now: IssueNow | null =
      least === null ? null : { ...(leadNow ?? this.#now(lead, site)), key: slice, stage: least };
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
    const source = await this.#rank();
    // Our own adapter's words on why, never Jira's: bounded all the same.
    if (source.from === null) {
      throw new MoveRefusedError('rank_unavailable', { why: oneLine(source.why, 200) });
    }
    if (!RANK_FIELD_ID.test(source.from)) throw new MoveRefusedError('rank_unavailable');
    const person = new Metered(as, budget);
    const site = await this.#site();
    // With stories shown together, a slice is reordered as all its stories, and stands where
    // they stand: which stories those are is the tracker's to say, from a reading made now.
    let mine = [own];
    let theirs = [other];
    const together = this.#config.platformStories !== undefined;
    if (together) {
      const [first, second] = await this.#groupings([own, other], person);
      mine = this.#storiesOf(own, first).map((story) => story.key);
      theirs = this.#storiesOf(other, second).map((story) => story.key);
      if (mine.some((story) => theirs.includes(story))) throw new MoveRefusedError('bad_issue_key');
    }
    // Every one is read as the person first, exactly as for a move: each must be there for them
    // to see, be the issue that was asked for, and be a slice that can be moved. Rank is the
    // order of slices; an epic, a defect or a task has no place in it here.
    const ranks = new Map<string, string | null>();
    for (const each of [...mine, ...theirs]) {
      const issue = await this.#issue(each, person, together ? source.from : undefined);
      if (this.#movable(issue, site, this.#browseUrl(each)) !== 'slice') {
        throw new MoveRefusedError('not_movable', { url: this.#browseUrl(each) });
      }
      ranks.set(each, rankOf(issue.fields[source.from]));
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
    const block = byRank(mine);
    const others = byRank(theirs);
    // Before a slice of several stories is before the best ranked of them, and after it is after
    // the worst: the block then lands wholly on the right side of every one.
    const before = 'before' in where;
    const anchor = (before ? others[0] : others[others.length - 1]) ?? other;
    person.reserve(2);
    const answer = await this.#ask(person, 'PUT', '/rest/agile/1.0/issue/rank', {
      issues: block,
      ...(before ? { rankBeforeIssue: anchor } : { rankAfterIssue: anchor }),
      rankCustomFieldId: Number(source.from.slice('customfield_'.length)),
    });
    // 207 is how the agile API says "not all of them": with one issue asked for, that is none.
    if (answer.status === 207) {
      if (block.length === 1) {
        throw new MoveRefusedError('jira_conflict', { url: this.#browseUrl(own), why: 'Jira answered 207' });
      }
      throw new MoveRefusedError('move_partial', {
        url: this.#browseUrl(own),
        why: 'Jira answered 207',
        wrote: true,
        partial: {
          done: 'Jira reordered some of the stories of this slice.',
          notDone: 'It did not reorder the others, and which they are is not known here.',
        },
      });
    }
    this.#done(answer, this.#browseUrl(own));
    const placed = before ? `just before ${other}` : `just after ${other}`;
    const written =
      block.length === 1
        ? `It was put ${placed} in the order of rank.`
        : `${listed(block)} were put ${placed} in the order of rank.`.slice(0, 400);
    return this.#readBack(own, person, site, written, source.from);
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
  async #issue(own: string, as: PersonCredential, rankField?: string): Promise<Issue> {
    const fields = ['issuetype', 'status', 'labels', 'priority', 'parent', ...(rankField ? [rankField] : [])];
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
    return type.success ? (site.kindOf.get(type.data.id) ?? null) : null;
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
    const setting = this.#kind(issue, site) === 'slice' ? this.#config.stageLabels : undefined;
    // The site's own name for the status: the one the config maps, whatever the person is shown.
    const id = statusIdOf(issue);
    const status = oneLine((id === null ? undefined : site.statusName.get(id)) ?? '', MAX_MOVE_NAME);
    return {
      key: issue.key.toUpperCase(),
      stage: statusStage === undefined ? null : refineStage(statusStage, labelsOf(issue), setting),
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
      // Why is not said: what a credential fails with may hold part of it.
      throw new MoveRefusedError('reconnect_needed');
    }
    if (typeof authorization !== 'string' || !AUTHORIZATION.test(authorization)) {
      throw new MoveRefusedError('reconnect_needed');
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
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
