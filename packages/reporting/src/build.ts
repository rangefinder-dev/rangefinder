import {
  columnSays,
  type Defect,
  type FlagLevel,
  type FlowColumn,
  type FlowMeasures,
  type Forecast,
  facesCustomers,
  isLinkUrl,
  isReleased,
  limitColumn,
  MAX_REPORT_LINES,
  MAX_REPORT_NOTES,
  MIN_SHARE_ITEMS,
  type ReleaseDecision,
  type ReleaseVersion,
  type Report,
  type ReportLine,
  type ReportRef,
  RUNG_WORDS,
  type Rung,
  type Slice,
  type SpecDecision,
  type SpecQuestion,
  type Stage,
  type StageHistory,
  stageIndex,
} from '@rangefinder-dev/core';

/**
 * The five-part report, made from what was read and nothing else. Pure: the server gathers, this
 * decides what is said. Every line is made by one rule, named on the line, from one slice, defect,
 * release or column, so each sentence can be traced to where it came from. No model is asked.
 *
 * People are named only where the tracker holds their name on a decision or a question, as it was
 * recorded. Nothing here is counted, ranked or listed by person.
 */

export interface ReportColumn {
  stage: FlowColumn;
  count: number;
  limit: number | null;
  state: 'under' | 'at' | 'over';
  /** How many of `count` are defects. */
  defects?: number | undefined;
}

export interface ReportBlocked {
  key: string;
  /** Untrusted. */
  title: string;
  stage: Stage;
  defect: boolean;
  url: string | null;
  /** What is in the way, the first first. Titles are untrusted. */
  blockers: ReadonlyArray<{ key: string | null; title: string }>;
  /** How many more blockers there are than are given. */
  more: number;
}

export interface ReportSpecify {
  /** The specifications that were read, by slice. */
  read: ReadonlyMap<string, { openQuestions: readonly SpecQuestion[]; decisions: readonly SpecDecision[] }>;
  /** How many slices' specifications were not read, to keep the cost bounded. */
  notRead: number;
  /** The slices whose specification is there and could not be read. */
  unreadable: readonly string[];
}

export interface ReportRelease {
  flagLevel: FlagLevel;
  /** Where the flag of each slice released in the period stands. Null: nothing is recorded. */
  rungs: ReadonlyMap<string, Rung | null | 'unreadable'>;
  /** The release decisions held on each slice that was read. */
  decisions: ReadonlyMap<string, readonly ReleaseDecision[]>;
  /** The releases not yet released that are due in the period ahead, and the slices each holds. */
  due: ReadonlyArray<{ version: ReleaseVersion; slices: readonly string[]; cut: boolean }>;
  notes: readonly string[];
}

export interface ReportInput {
  now: Date;
  /** From `since` up to, and not including, `until`. Already held to the window the history was read for. */
  period: { since: Date; until: Date };
  /** Set when that is not the period that was asked for: the report says so under its heading. */
  periodNote: string | null;
  /**
   * Set when nothing at all is known for the team asked about (no ticket carries its name, or the
   * history holds none of its tickets): why, and which teams there are. Parts 1 and 2 then say
   * that delivery and progress are not known. They never say that nothing happened.
   */
  unknown: string | null;
  /** What makes the figures less than whole (tickets left out or cut short): said beside them. */
  caveats: readonly string[];
  /** How many more are blocked than `blocked` lists. */
  blockedMore: number;
  /** How many more committed slices there are than the forecast is given for. */
  queueMore: number;
  team: string | null;
  /** The slices in flight, and those released lately. */
  slices: readonly Slice[];
  /** Each feature's title, by its key. */
  featureTitles: ReadonlyMap<string, string>;
  defects: readonly Defect[];
  /** Null when the history could not be read. */
  history: readonly StageHistory[] | null;
  flow: FlowMeasures | null;
  /** The forecast, and the slices it is for, in order. Null when there is no history. */
  forecast: { made: Forecast; queue: readonly string[] } | null;
  /** The Team board's counts against its limits. Null when they could not be read. */
  columns: readonly ReportColumn[] | null;
  countBy: 'task' | 'slice';
  /** What is blocked, as the morning summary lists it. */
  blocked: readonly ReportBlocked[];
  /** Whether this tracker reads defects at all. Where it does not, unplanned work cannot be told apart. */
  defectsRead: boolean;
  /**
   * The code base's own name for a stage, in the lower case it is said in mid-sentence. Handed in,
   * so that the report has no stage names of its own to fall out of step.
   */
  stageLabel(stage: Stage): string;
  /** Null when the Specify module is off. */
  specify: ReportSpecify | null;
  /** Null when the release module is off. */
  release: ReportRelease | null;
  /** Whatever could not be read at all. */
  missing: readonly string[];
}

const day = (at: string | number | Date): string => new Date(at).toISOString().slice(0, 10);
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
const link = (url: string | null | undefined): string | null => (url && isLinkUrl(url) ? url : null);
/** Cut to a bound by whole characters, so a cut never leaves half of one. */
const clip = (text: string, max: number): string =>
  text.length <= max ? text : Array.from(text).slice(0, max).join('').slice(0, max);

/** The first sentence of a slice's intent, as one line. Untrusted: it is only ever quoted. */
function firstSentence(intent: string): string {
  const line = intent.slice(0, 4000).replace(/\s+/g, ' ').trim();
  const end = line.search(/(?<=[.!?])\s/);
  return clip(end === -1 ? line : line.slice(0, end), 240);
}

const DECISION_WORDS = { release: 'release', 'do-not-release': 'do not release' } as const;
const RULE_ORDER = ['release-undecided', 'blocked', 'open-question'];
const MAX_SAYS = 600;
const MAX_QUOTE = 600;

/** A line with every piece of text held to the bound the report's shape gives it. */
function bounded(line: ReportLine): ReportLine {
  return {
    ...line,
    rule: clip(line.rule, 60),
    ref:
      line.ref === null
        ? null
        : { ...line.ref, key: clip(line.ref.key, 100) || '-', title: clip(line.ref.title, 300) },
    says: clip(line.says, MAX_SAYS),
    quoted: line.quoted.slice(0, 6).map((words) => clip(words, MAX_QUOTE)),
  };
}

export function buildReport(input: ReportInput): Report {
  const stageWords = input.stageLabel;
  const since = input.period.since.getTime();
  const until = input.period.until.getTime();
  /** In the period: from its first moment up to, and not including, its last. */
  const inPeriod = (at: string): boolean => {
    const ms = Date.parse(at);
    return ms >= since && ms < until;
  };
  const slices = new Map(input.slices.map((slice) => [slice.key, slice]));
  const refOf = (slice: Slice): ReportRef => ({
    kind: 'slice',
    key: slice.key,
    title: slice.title,
    url: link(slice.url),
  });
  const cut = (lines: ReportLine[], notes: string[]): ReportLine[] => {
    if (lines.length > MAX_REPORT_LINES) {
      notes.push(
        `${lines.length - MAX_REPORT_LINES} more are not listed: a part holds at most ${MAX_REPORT_LINES} lines.`,
      );
    }
    return lines.slice(0, MAX_REPORT_LINES).map(bounded);
  };
  const notesOf = (notes: readonly string[]): string[] =>
    [...new Set(notes)].slice(0, MAX_REPORT_NOTES).map((note) => clip(note, 600));
  const unknown = input.unknown;
  const history = unknown === null ? input.history : null;
  const blockedKeys = new Set(input.blocked.map((one) => one.key));

  // The day each release that is due is due, by the slices it holds: the date by which a decision
  // about one of those slices matters.
  const dueBy = new Map<string, string>();
  for (const { version, slices: held } of input.release?.due ?? []) {
    if (version.releaseDate === null) continue;
    for (const key of held) {
      const known = dueBy.get(key);
      if (known === undefined || version.releaseDate < known) dueBy.set(key, version.releaseDate);
    }
  }

  // --- 1. Delivered ---
  const deliveredNotes: string[] = [];
  const delivered: Array<{ feature: string | null; line: ReportLine }> = [];
  const unlisted: ReportLine[] = [];
  const flagged = input.release !== null && input.release.flagLevel !== 'none';
  const notSwitchedOn: ReportLine[] | null = input.release === null ? null : [];
  if (unknown !== null) {
    deliveredNotes.push(`What was delivered is not known for this team. ${unknown}`);
  } else if (history === null) {
    deliveredNotes.push(
      'Which slices were released in the period is not known: the history of the tracker could not be read.',
    );
  } else {
    const out = history
      .filter((item) => item.kind === 'slice')
      .flatMap((item) => {
        // Its release is the move that took it there: a ticket created already released shows none.
        const first = item.transitions.find((step, index) => index > 0 && isReleased(step.stage));
        return first && inPeriod(first.at) ? [{ key: item.key, at: first.at }] : [];
      })
      .sort((a, b) => byKey(a.key, b.key));
    // Created already released: there is no move into released to show, so it is not a delivery
    // this report can date. Said, with how many, and never counted in silence.
    const born = history
      .filter((item) => item.kind === 'slice' && item.partial !== true)
      .filter((item) => {
        const first = item.transitions[0];
        return first !== undefined && isReleased(first.stage) && inPeriod(first.at);
      })
      .map((item) => item.key)
      .sort(byKey);
    if (born.length > 0) {
      deliveredNotes.push(
        `${plural(born.length, 'ticket was', 'tickets were')} created already released in the period (${born
          .slice(0, 10)
          .map((key) => clip(key, 40))
          .join(
            ', ',
          )}${born.length > 10 ? ' and more' : ''}): ${born.length === 1 ? 'its history shows' : 'their histories show'} no release, so ${born.length === 1 ? 'it is' : 'they are'} not listed as delivered.`,
      );
    }
    for (const { key, at } of out) {
      const slice = slices.get(key);
      if (!slice) {
        // All that is known of it is its key and when: said, never only counted.
        unlisted.push({
          rule: 'delivered-unlisted',
          ref: { kind: 'slice', key, title: '', url: null },
          says: `Released on ${day(at)}. Known from the history alone: the tracker no longer lists it, so its title and feature are not known.`,
          quoted: [],
        });
        continue;
      }
      const intent = firstSentence(slice.intent);
      const base = { rule: 'delivered', ref: refOf(slice), quoted: intent === '' ? [] : [intent] };
      const feature =
        slice.featureKey === null ? null : (input.featureTitles.get(slice.featureKey) ?? slice.featureKey);
      if (!flagged) {
        delivered.push({ feature, line: { ...base, says: `Released on ${day(at)}.` } });
        continue;
      }
      const rung = input.release?.rungs.get(key) ?? null;
      if (rung !== null && rung !== 'unreadable' && facesCustomers(rung)) {
        delivered.push({
          feature,
          line: { ...base, says: `Released on ${day(at)}; its flag is recorded as ${RUNG_WORDS[rung]}.` },
        });
        continue;
      }
      const flag =
        rung === null
          ? 'nothing is recorded of its flag.'
          : rung === 'unreadable'
            ? 'the record of its flag could not be read.'
            : `its flag is recorded as ${RUNG_WORDS[rung]}.`;
      notSwitchedOn?.push({ ...base, rule: 'not-switched-on', says: `Released on ${day(at)}; ${flag}` });
    }
  }
  const features = [...new Set(delivered.map((one) => one.feature))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0,
  );
  if (features.length > MAX_REPORT_LINES) {
    deliveredNotes.push(`${features.length - MAX_REPORT_LINES} more features are not listed.`);
  }
  const groups = features.slice(0, MAX_REPORT_LINES).map((feature) => ({
    feature: feature === null ? null : clip(feature, 300),
    lines: cut(
      delivered.filter((one) => one.feature === feature).map((one) => one.line),
      deliveredNotes,
    ),
  }));

  // Rework for the same period, beside the output: the book says never to show one without the other.
  const build = stageIndex('in-build');
  const releasedAt = stageIndex('released');
  let rework: string;
  if (unknown !== null) rework = 'n/a: nothing is known for this team.';
  else if (history === null) rework = 'n/a: the history of the tracker could not be read.';
  else {
    let back = 0;
    let reopened = 0;
    let raised = 0;
    for (const item of history) {
      if (item.kind === 'defect') {
        const first = item.transitions[0];
        if (first && item.partial !== true && inPeriod(first.at)) raised += 1;
        continue;
      }
      if (item.kind !== 'slice') continue;
      let reopen = false;
      item.transitions.forEach((step, index) => {
        const before = item.transitions[index - 1];
        // A story joining a slice shown from several moved where it is shown: nothing went backwards.
        if (!before || step.joined === true || !inPeriod(step.at)) return;
        const from = stageIndex(before.stage);
        const to = stageIndex(step.stage);
        if (from >= build && to < from) back += 1;
        if (from >= releasedAt && to < releasedAt) reopen = true;
      });
      if (reopen) reopened += 1;
    }
    rework = [
      input.defectsRead
        ? `${plural(raised, 'defect')} raised`
        : 'defects raised n/a (this tracker reads no defects)',
      `${plural(back, 'move')} back to an earlier stage`,
      `${plural(reopened, 'slice')} reopened after release.`,
    ].join('; ');
  }

  // --- 2. In progress ---
  const progressNotes: string[] = [];
  const progress: ReportLine[] = [];
  if (unknown !== null) {
    progressNotes.push(`What is in progress is not known for this team. ${unknown}`);
  } else {
    if (input.columns === null)
      progressNotes.push("The board's counts against its limits could not be read.");
    for (const column of input.columns ?? []) {
      progress.push({ rule: 'column', ref: null, says: columnSays(column, input.countBy), quoted: [] });
    }

    // Unplanned work, as what happened: of what reached proved in the period, how much
    // was not planned. Nothing is set aside for it beforehand, so nothing is held against a reserve.
    // Each side of the share says what it counts: slices and defects that entered the stage, no tasks.
    const done = stageIndex('proved');
    const doneWords = stageWords('proved');
    let unplanned: string;
    if (history === null) unplanned = 'n/a: the history of the tracker could not be read.';
    else if (!input.defectsRead) {
      unplanned = 'n/a: this tracker reads no defects, so unplanned work cannot be told from planned.';
    } else {
      const reached = history.filter((item) => {
        // Slices and defects only: a task is part of a slice, and a spike or enabling work is counted apart.
        if (item.kind !== 'slice' && item.kind !== 'defect') return false;
        const first = item.transitions.find((step, index) => index > 0 && stageIndex(step.stage) >= done);
        return first !== undefined && inPeriod(first.at);
      });
      const defectsDone = reached.filter((item) => item.kind === 'defect').length;
      const slicesDone = reached.length - defectsDone;
      const share =
        reached.length >= MIN_SHARE_ITEMS
          ? ` (${Math.round((defectsDone / reached.length) * 100)}% of the ${reached.length})`
          : '';
      unplanned =
        reached.length === 0
          ? `n/a: nothing reached ${doneWords} in the period, so there is no share to give.`
          : `of the ${plural(slicesDone, 'slice')} and ${plural(defectsDone, 'defect')} that reached ${doneWords} in the period, ${
              defectsDone === 0
                ? 'none was unplanned'
                : `the ${plural(defectsDone, 'defect')} ${defectsDone === 1 ? 'was' : 'were'} unplanned${share}`
            }. Only defects can be counted as unplanned: the tracker carries no mark of urgency on a slice.`;
    }
    progress.push({ rule: 'unplanned', ref: null, says: `Unplanned work: ${unplanned}`, quoted: [] });

    const ages = new Map((input.flow?.ageing.items ?? []).map((item) => [item.key, item]));
    const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;
    const aged = (key: string, stage: Stage): string => {
      const age = ages.get(key);
      // An age is of the column the work is in: Planning is counted in the column Ready was.
      if (!age || age.stage !== limitColumn(stage)) return '.';
      const blocked =
        age.blockedDays !== null && age.blockedDays > 0 ? ` Blocked for ${age.blockedDays} of them.` : '';
      return age.over === true && age.p85 !== null
        ? ` for ${days(age.days)}: longer than 85 in a hundred finished stays there (${days(age.p85)}).${blocked}`
        : ` for ${days(age.days)}.${blocked}`;
    };
    const worked = input.slices
      .filter(
        (slice) =>
          stageIndex(slice.stage) >= stageIndex('in-build') &&
          stageIndex(slice.stage) <= stageIndex('in-testing'),
      )
      .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || byKey(a.key, b.key));
    for (const slice of worked) {
      progress.push({
        rule: 'in-flight',
        ref: refOf(slice),
        says: `${capital(stageWords(slice.stage))}${aged(slice.key, slice.stage)}`,
        quoted: [],
      });
    }
    // Waiting to start is where work sits unnoticed: what is ageing in planning is listed too.
    for (const slice of [...input.slices].sort((a, b) => byKey(a.key, b.key))) {
      // A slice a tracker still puts at Ready is read as at Planning.
      if (limitColumn(slice.stage) !== 'ready' || ages.get(slice.key)?.over !== true) continue;
      progress.push({
        rule: 'ageing-ready',
        ref: refOf(slice),
        says: `${capital(stageWords('planning'))}${aged(slice.key, 'planning')}`,
        quoted: [],
      });
    }
    const defects = new Map(input.defects.map((defect) => [defect.key, defect]));
    for (const age of input.flow?.ageing.items ?? []) {
      const defect = defects.get(age.key);
      if (age.kind !== 'defect' || age.over !== true || !defect) continue;
      progress.push({
        rule: 'defect-ageing',
        ref: { kind: 'defect', key: defect.key, title: defect.title, url: link(defect.url) },
        says: `A defect, ${stageWords(age.stage)}${aged(age.key, age.stage)}`,
        quoted: [],
      });
    }
  }

  // --- 3. Forecast ---
  const forecastLines: ReportLine[] = [];
  const forecastNotes: string[] = [];
  let basis = '';
  let why: string | null = null;
  if (unknown !== null) why = 'n/a: nothing is known for this team.';
  else if (input.forecast === null) {
    why = 'n/a: the history of the tracker could not be read, so there is no rate to forecast from.';
  } else {
    const { made, queue } = input.forecast;
    why = made.why;
    const whose =
      input.team === null
        ? "This is the rate of every team's weeks added together."
        : 'This is the rate of the team this report is for, from its own weeks.';
    basis =
      `A range worked out from the weeks that have been, not a commitment. From the slices released in each of the last ${made.weeksOfHistory} whole weeks (${made.released} in all), by ${made.trials.toLocaleString('en')} seeded trials: for each slice, half of the trials had released that many by the first date, and 85 in a hundred by the second. Each date is the end of a week. The week now under way is not counted, so a date may be up to a week late. It assumes the coming weeks will be like those, and that slices are much of a size. ${whose} ${made.smallSample === true ? `Small sample: only ${plural(made.released, 'slice')} ${made.released === 1 ? 'was' : 'were'} released in these ${made.weeksOfHistory} weeks, which is too few to read a narrow range from: read the range as wide, and do not plan to its first date.` : ''}`.trim();
    if (why === null) {
      queue.forEach((key, index) => {
        const slice = slices.get(key);
        const item = made.items[index];
        if (!slice || !item) return;
        const when =
          item.p50 === null
            ? 'no date within the horizon at this rate.'
            : item.p85 === null
              ? `from ${item.p50}, with no end within the horizon: fewer than 85 in a hundred trials got there.`
              : item.p50 === item.p85
                ? `by ${item.p50}. The history was too regular to give a range: half of the trials and 85 in a hundred end in the same week.`
                : `50% by ${item.p50}, 85% by ${item.p85}.`;
        forecastLines.push({
          rule: 'forecast',
          ref: refOf(slice),
          says: `Number ${item.position} in line, now ${stageWords(slice.stage)}${blockedKeys.has(key) ? ', blocked' : ''}: ${when}`,
          quoted: [],
        });
      });
      if (input.queueMore > 0) {
        forecastNotes.push(
          `${input.queueMore} more committed ${input.queueMore === 1 ? 'slice is' : 'slices are'} not forecast: the forecast is given for the first ${queue.length}.`,
        );
      }
    }
  }

  // --- 4. Decisions needed ---
  const neededNotes: string[] = [];
  const needed: ReportLine[] = [];
  const allDecisions = new Map<string, ReleaseDecision>();
  for (const held of input.release?.decisions.values() ?? []) {
    for (const one of held)
      allDecisions.set(`${one.versionId}\u0001${one.email.toLowerCase()}\u0001${one.at}`, one);
  }
  for (const { version, slices: held, cut: wasCut } of input.release?.due ?? []) {
    if (version.releaseDate === null) continue;
    if (held.length === 0) {
      neededNotes.push(
        `A release due on ${version.releaseDate} holds no slices that were read, so nothing is said of its decision.`,
      );
      continue;
    }
    if ([...allDecisions.values()].some((one) => one.versionId === version.id)) continue;
    const on =
      held.length === 1
        ? 'on its 1 slice'
        : `on ${held.length === 2 ? 'either' : 'any'} of its ${held.length} slices`;
    needed.push({
      rule: 'release-undecided',
      ref: { kind: 'release', key: version.id, title: version.name, url: null },
      says: `Due on ${version.releaseDate}. No decision to release, or not to, is recorded ${on}${wasCut ? ' that were read (it holds more tickets than are read)' : ''}.`,
      quoted: [],
      by: version.releaseDate,
    });
  }
  for (const blocked of input.blocked) {
    const first = blocked.blockers[0];
    if (!first) continue;
    const total = blocked.blockers.length + Math.max(0, blocked.more);
    const slice = blocked.defect ? undefined : slices.get(blocked.key);
    needed.push({
      rule: 'blocked',
      ref: {
        kind: blocked.defect ? 'defect' : 'slice',
        key: blocked.key,
        title: blocked.title,
        url: link(slice?.url ?? blocked.url),
      },
      says: `${blocked.defect ? 'A defect, blocked' : 'Blocked'} while ${stageWords(blocked.stage)}, by${total === 1 ? ':' : ` ${total} things. The first:`}`,
      quoted: [`${first.key ?? ''} ${first.title}`.trim()],
      by: dueBy.get(blocked.key) ?? null,
    });
  }
  if (input.blockedMore > 0) {
    neededNotes.push(
      `${input.blockedMore} more blocked ${input.blockedMore === 1 ? 'slice or defect is' : 'slices or defects are'} not listed here: the morning summary lists ${input.blocked.length || 10}.`,
    );
  }
  if (input.specify === null) {
    neededNotes.push(
      'The Specify module is off, so open questions and decisions in specifications are not read.',
    );
  } else {
    for (const [key, spec] of [...input.specify.read].sort(([a], [b]) => byKey(a, b))) {
      const slice = slices.get(key);
      if (!slice || isReleased(slice.stage)) continue;
      for (const asked of spec.openQuestions) {
        if (asked.state !== 'open' || !asked.changesBuild) continue;
        needed.push({
          rule: 'open-question',
          ref: refOf(slice),
          says: 'An open question whose answer would change what gets built.',
          quoted: [
            asked.question,
            `Who would know: ${asked.whoKnows.trim() === '' ? 'not said' : clip(asked.whoKnows, 400)}`,
          ],
          by: dueBy.get(key) ?? null,
        });
      }
    }
  }
  if (input.release === null) {
    neededNotes.push('The release module is off, so release decisions and release dates are not read.');
  }
  neededNotes.push(...(input.release?.notes ?? []));
  const order = (line: ReportLine): number => RULE_ORDER.indexOf(line.rule);
  needed.sort((a, b) => {
    if (a.by && b.by && a.by !== b.by) return a.by < b.by ? -1 : 1;
    if (Boolean(a.by) !== Boolean(b.by)) return a.by ? -1 : 1;
    return order(a) - order(b) || byKey(a.ref?.key ?? '', b.ref?.key ?? '');
  });

  // --- 5. What has changed ---
  const changedNotes: string[] = [];
  const changed: Array<{ at: string; line: ReportLine }> = [];
  for (const [key, spec] of input.specify?.read ?? []) {
    const slice = slices.get(key);
    if (!slice) continue;
    for (const made of spec.decisions) {
      if (!inPeriod(made.at)) continue;
      const reason = made.why.trim();
      // The log is only ever added to: a decision recorded in place of an earlier one names it,
      // and the earlier one is still there, as it was written.
      const earlier = spec.decisions.find((one) => one.id === made.replaces);
      const later = spec.decisions.find((one) => one.replaces === made.id);
      changed.push({
        at: made.at,
        line: {
          rule: earlier ? 'reversal' : 'decision',
          ref: refOf(slice),
          says: `Decided on ${day(made.at)}${earlier ? `, in place of the decision of ${day(earlier.at)}` : ''}${reason === '' ? ', with no reason recorded' : ''}.${later ? ` Replaced on ${day(later.at)} by a later decision.` : ''}`,
          quoted: [
            made.what,
            ...(reason === '' ? [] : [`Why: ${clip(reason, 500)}`]),
            ...(earlier ? [`In place of: ${clip(earlier.what, 500)}`] : []),
            `Recorded by ${clip(made.by, 200)}`,
          ],
        },
      });
    }
  }
  const byRelease = new Map<string, ReleaseDecision[]>();
  for (const one of allDecisions.values())
    byRelease.set(one.versionId, [...(byRelease.get(one.versionId) ?? []), one]);
  for (const [versionId, list] of byRelease) {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    list.forEach((made, index) => {
      if (!inPeriod(made.at)) return;
      const before = list[index - 1];
      const reversed = before !== undefined && before.decision !== made.decision;
      changed.push({
        at: made.at,
        line: {
          rule: reversed ? 'reversal' : 'release-decision',
          ref: { kind: 'release', key: versionId, title: made.release, url: null },
          says: reversed
            ? `Reversed on ${day(made.at)}: now ${DECISION_WORDS[made.decision]}, where it was ${DECISION_WORDS[before.decision]} on ${day(before.at)}.`
            : `Decided on ${day(made.at)}: ${DECISION_WORDS[made.decision]}.`,
          quoted: [made.reason, `Recorded by ${clip(made.by, 200)}`],
        },
      });
    });
  }
  changed.sort((a, b) =>
    a.at > b.at ? -1 : a.at < b.at ? 1 : byKey(a.line.ref?.key ?? '', b.line.ref?.key ?? ''),
  );
  if (input.specify !== null) {
    if (input.specify.notRead > 0) {
      const words = `${plural(input.specify.notRead, "slice's specification was", "slices' specifications were")} not read: only so many are, those nearest to release first.`;
      changedNotes.push(words);
      neededNotes.push(words);
    }
    if (input.specify.unreadable.length > 0) {
      const words = `The specification of ${plural(input.specify.unreadable.length, 'slice')} could not be read: ${input.specify.unreadable
        .slice(0, 10)
        .map((key) => clip(key, 40))
        .join(', ')}.`;
      changedNotes.push(words);
      neededNotes.push(words);
    }
    changedNotes.push(
      'A decision in a specification is told as a change only where it was recorded in place of an earlier one.',
    );
  }

  // What weakens the figures is said beside them, in each part that rests on the history.
  const caveats = unknown === null ? input.caveats : [];
  return {
    period: {
      since: input.period.since.toISOString(),
      until: input.period.until.toISOString(),
      note: input.periodNote === null ? null : clip(input.periodNote, 400),
    },
    team: input.team === null ? null : clip(input.team, 200),
    unknown: unknown === null ? null : clip(unknown, 600),
    generatedAt: input.now.toISOString(),
    delivered: {
      groups,
      notSwitchedOn: notSwitchedOn === null ? null : cut(notSwitchedOn, deliveredNotes),
      unlisted: cut(unlisted, deliveredNotes),
      rework: `Rework in the same period: ${rework}`,
      ...(unknown === null && history !== null
        ? {
            reworkLook:
              'If rework rises while output rises, look next at the reviews and the findings they decline. Rework is counted late and cannot say why.',
          }
        : {}),
      notes: notesOf([...deliveredNotes, ...caveats]),
    },
    inProgress: { lines: cut(progress, progressNotes), notes: notesOf([...progressNotes, ...caveats]) },
    forecast: {
      basis: clip(basis, 1200),
      why,
      lines: cut(forecastLines, forecastNotes),
      notes: notesOf([...forecastNotes, ...(why === null ? caveats : [])]),
    },
    decisionsNeeded: { lines: cut(needed, neededNotes), notes: notesOf(neededNotes) },
    changed: {
      lines: cut(
        changed.map((one) => one.line),
        changedNotes,
      ),
      notes: notesOf(changedNotes),
    },
    trends:
      unknown !== null
        ? []
        : (input.flow?.trends ?? []).map((trend) => ({
            label: trend.label,
            word: trend.word,
            says:
              trend.word === 'n/a'
                ? (trend.why ?? 'n/a')
                : `${trend.earlier} then ${trend.later}: ${trend.unit}.`,
          })),
    missing: notesOf(input.missing),
  };
}
