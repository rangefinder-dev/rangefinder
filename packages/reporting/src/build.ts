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
  period: { since: Date; until: Date };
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

/** The first sentence of a slice's intent, as one line. Untrusted: it is only ever quoted. */
function firstSentence(intent: string): string {
  const line = intent.replace(/\s+/g, ' ').trim();
  const end = line.search(/(?<=[.!?])\s/);
  return Array.from(end === -1 ? line : line.slice(0, end))
    .slice(0, 240)
    .join('');
}

const DECISION_WORDS = { release: 'release', 'do-not-release': 'do not release' } as const;
const RULE_ORDER = ['release-undecided', 'blocked', 'open-question'];

export function buildReport(input: ReportInput): Report {
  const stageWords = input.stageLabel;
  const since = input.period.since.getTime();
  const until = input.period.until.getTime();
  const inPeriod = (at: string): boolean => {
    const ms = Date.parse(at);
    return ms >= since && ms <= until;
  };
  const slices = new Map(input.slices.map((slice) => [slice.key, slice]));
  const refOf = (slice: Slice): ReportRef => ({
    kind: 'slice',
    key: slice.key.slice(0, 100),
    title: slice.title.slice(0, 300),
    url: link(slice.url),
  });
  const cut = (lines: ReportLine[], notes: string[]): ReportLine[] => {
    if (lines.length <= MAX_REPORT_LINES) return lines;
    notes.push(
      `${lines.length - MAX_REPORT_LINES} more are not listed: a part holds at most ${MAX_REPORT_LINES} lines.`,
    );
    return lines.slice(0, MAX_REPORT_LINES);
  };
  const bounded = (notes: string[]): string[] =>
    notes.slice(0, MAX_REPORT_NOTES).map((note) => note.slice(0, 600));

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
  const flagged = input.release !== null && input.release.flagLevel !== 'none';
  const notSwitchedOn: ReportLine[] | null = input.release === null ? null : [];
  if (input.history === null) {
    deliveredNotes.push(
      'Which slices were released in the period is not known: the history of the tracker could not be read.',
    );
  } else {
    const unlisted: string[] = [];
    const out = input.history
      .filter((item) => item.kind === 'slice')
      .flatMap((item) => {
        const first = item.transitions.find((step) => isReleased(step.stage));
        return first && inPeriod(first.at) ? [{ key: item.key, at: first.at }] : [];
      })
      .sort((a, b) => byKey(a.key, b.key));
    for (const { key, at } of out) {
      const slice = slices.get(key);
      if (!slice) {
        unlisted.push(key);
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
    if (unlisted.length > 0) {
      deliveredNotes.push(
        `${plural(unlisted.length, 'slice')} released in the period ${unlisted.length === 1 ? 'is' : 'are'} not in the list the tracker gave: ${unlisted.slice(0, 10).join(', ')}${unlisted.length > 10 ? ' and more' : ''}.`,
      );
    }
  }
  const features = [...new Set(delivered.map((one) => one.feature))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0,
  );
  const groups = features.slice(0, MAX_REPORT_LINES).map((feature) => ({
    feature: feature === null ? null : feature.slice(0, 300),
    lines: cut(
      delivered.filter((one) => one.feature === feature).map((one) => one.line),
      deliveredNotes,
    ),
  }));

  // --- 2. In progress ---
  const progressNotes: string[] = [];
  const progress: ReportLine[] = [];
  if (input.columns === null) progressNotes.push("The board's counts against its limits could not be read.");
  for (const column of input.columns ?? []) {
    progress.push({ rule: 'column', ref: null, says: columnSays(column, input.countBy), quoted: [] });
  }
  // Unplanned work, as what happened: of what the team finished in the period, how much was
  // not planned. Nothing is set aside for it beforehand, so nothing is compared with a reserve.
  const done = stageIndex('ready-for-release');
  const doneWords = stageWords('ready-for-release');
  let unplanned: string;
  if (input.history === null) unplanned = 'n/a: the history of the tracker could not be read.';
  else if (!input.defectsRead) {
    unplanned = 'n/a: this tracker reads no defects, so unplanned work cannot be told from planned.';
  } else {
    const finished = input.history.filter((item) => {
      if (item.kind === 'task') return false;
      const first = item.transitions.find((step) => stageIndex(step.stage) >= done);
      return first !== undefined && inPeriod(first.at);
    });
    const defectsDone = finished.filter((item) => item.kind === 'defect').length;
    unplanned =
      finished.length === 0
        ? `n/a: nothing reached ${doneWords} in the period, so there is no share to give.`
        : `${defectsDone} of the ${finished.length} items the team finished in the period${
            finished.length >= MIN_SHARE_ITEMS
              ? ` (${Math.round((defectsDone / finished.length) * 100)}%)`
              : ''
          } ${defectsDone === 1 ? 'was a defect' : 'were defects'}. Finished means reaching ${doneWords}. Only defects can be counted as unplanned: the tracker carries no mark of urgency on a slice.`;
  }
  progress.push({ rule: 'unplanned', ref: null, says: `Unplanned work: ${unplanned}`, quoted: [] });

  const ages = new Map((input.flow?.ageing.items ?? []).map((item) => [item.key, item]));
  const aged = (key: string, stage: Stage): string => {
    const age = ages.get(key);
    if (!age || age.stage !== stage) return '.';
    const length = `${age.days} ${age.days === 1 ? 'day' : 'days'}`;
    return age.over === true
      ? ` for ${length}: longer than 85 in a hundred finished stays there (${age.p85} days).`
      : ` for ${length}.`;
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
  const defects = new Map(input.defects.map((defect) => [defect.key, defect]));
  for (const age of input.flow?.ageing.items ?? []) {
    const defect = defects.get(age.key);
    if (age.kind !== 'defect' || age.over !== true || !defect) continue;
    progress.push({
      rule: 'defect-ageing',
      ref: {
        kind: 'defect',
        key: defect.key.slice(0, 100),
        title: defect.title.slice(0, 300),
        url: link(defect.url),
      },
      says: `A defect, ${stageWords(age.stage)}${aged(age.key, age.stage)}`,
      quoted: [],
    });
  }

  // --- 3. Forecast ---
  const forecastLines: ReportLine[] = [];
  let basis = '';
  let why: string | null = null;
  if (input.forecast === null) {
    why = 'n/a: the history of the tracker could not be read, so there is no rate to forecast from.';
  } else {
    const { made, queue } = input.forecast;
    why = made.why;
    basis = `From the slices released in each of the last ${made.weeksOfHistory} whole weeks (${made.released} in all), by ${made.trials.toLocaleString('en')} seeded trials. For each slice, the first date is the end of the week by which half of the trials had released that many, and the second the end of the week by which 85 in a hundred had. It assumes the coming weeks will be like those, and that slices are much of a size.`;
    if (why === null) {
      queue.forEach((key, index) => {
        const slice = slices.get(key);
        const item = made.items[index];
        if (!slice || !item) return;
        const when =
          item.p50 === null
            ? 'no date within the horizon at this rate.'
            : `50% by ${item.p50}, ${item.p85 === null ? 'and no 85% date within the horizon' : `85% by ${item.p85}`}.`;
        forecastLines.push({
          rule: 'forecast',
          ref: refOf(slice),
          says: `Number ${item.position} in line, now ${stageWords(slice.stage)}: ${when}`,
          quoted: [],
        });
      });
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
      ref: { kind: 'release', key: version.id, title: version.name.slice(0, 300), url: null },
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
        key: blocked.key.slice(0, 100),
        title: blocked.title.slice(0, 300),
        url: link(slice?.url ?? blocked.url),
      },
      says: `Blocked while ${stageWords(blocked.stage)}, by${total === 1 ? ':' : ` ${total} things. The first:`}`,
      quoted: [`${first.key ?? ''} ${first.title}`.trim().slice(0, 600)],
      by: dueBy.get(blocked.key) ?? null,
    });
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
            `Who would know: ${asked.whoKnows.trim() === '' ? 'not said' : asked.whoKnows}`,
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
      changed.push({
        at: made.at,
        line: {
          rule: 'decision',
          ref: refOf(slice),
          says: `Decided on ${day(made.at)}${reason === '' ? ', with no reason recorded' : ''}.`,
          quoted: [made.what, ...(reason === '' ? [] : [`Why: ${reason}`]), `Recorded by ${made.by}`],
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
          ref: { kind: 'release', key: versionId, title: made.release.slice(0, 300), url: null },
          says: reversed
            ? `Reversed on ${day(made.at)}: now ${DECISION_WORDS[made.decision]}, where it was ${DECISION_WORDS[before.decision]} on ${day(before.at)}.`
            : `Decided on ${day(made.at)}: ${DECISION_WORDS[made.decision]}.`,
          quoted: [made.reason.slice(0, 600), `Recorded by ${made.by}`],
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
      const words = `The specification of ${plural(input.specify.unreadable.length, 'slice')} could not be read: ${input.specify.unreadable.slice(0, 10).join(', ')}.`;
      changedNotes.push(words);
      neededNotes.push(words);
    }
    changedNotes.push(
      'A reversal is told for release decisions only: a decision in a specification does not say which earlier one it replaces.',
    );
  }

  return {
    period: { since: input.period.since.toISOString(), until: input.period.until.toISOString() },
    team: input.team === null ? null : input.team.slice(0, 200),
    generatedAt: input.now.toISOString(),
    delivered: {
      groups,
      notSwitchedOn: notSwitchedOn === null ? null : cut(notSwitchedOn, deliveredNotes),
      notes: bounded(deliveredNotes),
    },
    inProgress: { lines: cut(progress, progressNotes), notes: bounded(progressNotes) },
    forecast: { basis, why, lines: cut(forecastLines, []), notes: [] },
    decisionsNeeded: { lines: cut(needed, neededNotes), notes: bounded(neededNotes) },
    changed: {
      lines: cut(
        changed.map((one) => one.line),
        changedNotes,
      ),
      notes: bounded(changedNotes),
    },
    trends: (input.flow?.trends ?? []).map((trend) => ({
      label: trend.label,
      word: trend.word,
      says:
        trend.word === 'n/a' ? (trend.why ?? 'n/a') : `${trend.earlier} then ${trend.later}: ${trend.unit}.`,
    })),
    missing: bounded([...input.missing]),
  };
}
