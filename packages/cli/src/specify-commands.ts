import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  changesWords,
  decisionLacksReason,
  type ReadyCondition,
  readyConditions,
  type Specification,
  type SpecOrigin,
  workKind,
} from '@rangefinder-dev/core';
import { shapeForReady } from '@rangefinder-dev/server';
import { readSpecification } from '@rangefinder-dev/specify';
import { InputError, type Lines } from './plan-commands.js';

/** Text from a ticket or a person, on one line of a terminal: no control characters, bounded. */
const shown = (text: string, max = 600): string => brief(text.replace(/[\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), max);
const day = (at: string): string => at.slice(0, 10);

async function specOf(deps: Deps, key: string) {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new InputError(`Slice ${brief(key, 60)} was not found.`);
  const kept = await readSpecification(deps.tracker, slice.key);
  // Ready means shaped and specified: the last two conditions are read from the slice's shape note.
  const shape = await shapeForReady(deps, slice.key);
  return { slice, kept, spec: kept.state === 'kept' ? kept.spec : null, shape };
}

function conditionLines(conditions: readonly ReadyCondition[]): string[] {
  return conditions.flatMap((condition) => [
    `  ${condition.met ? 'Met    ' : 'Not met'}  ${condition.reason}`,
    ...(condition.note ? [`           Note: ${condition.note}`] : []),
  ]);
}

function originWords(origin: SpecOrigin): string {
  if (origin.kind === 'description') return "from the ticket's description";
  if (origin.kind === 'person') return `written by ${shown(origin.by, 80)} on ${day(origin.at)}`;
  return `drafted by ${shown(origin.draftedBy, 80)}, accepted by ${shown(origin.acceptedBy, 80)} on ${day(origin.acceptedAt)}`;
}

/** The specification as a person reads it. A part that is empty is not printed. */
export function specLines(spec: Specification): string[] {
  const lines: string[] = [];
  if (spec.examples.length > 0) {
    lines.push('', 'Examples');
    for (const example of spec.examples) {
      lines.push(
        `  ${shown(example.id, 100)}${example.title ? `  ${shown(example.title, 120)}` : ''}  (${originWords(example.origin)})`,
        `    Given ${shown(example.given)}`,
        `    When ${shown(example.when)}`,
        `    Then ${shown(example.then)}`,
        ...(example.why ? [`    Why: ${shown(example.why, 300)}`] : []),
      );
    }
  }
  if (spec.outOfScope.length > 0) {
    lines.push('', 'Out of scope');
    for (const item of spec.outOfScope) {
      lines.push(
        `  - ${shown(item.text)}${item.laterSlice ? ` (later: ${shown(item.laterSlice, 100)})` : ''}`,
        ...(item.why ? [`    Why: ${shown(item.why, 300)}`] : []),
      );
    }
  }
  const open = spec.openQuestions.filter((question) => question.state === 'open');
  if (open.length > 0) {
    lines.push('', 'Open questions');
    for (const question of open) {
      lines.push(
        `  - ${question.id} ${shown(question.question)}`,
        `    Who would know: ${shown(question.whoKnows, 200) || 'not said'}. Its answer ${question.changesBuild ? 'would' : 'would not'} change what gets built.`,
      );
    }
  }
  if (spec.decisions.length > 0) {
    lines.push('', 'Decision log');
    for (const decision of spec.decisions) {
      const later = spec.decisions.find((one) => one.replaces === decision.id);
      lines.push(
        `  ${day(decision.at)}  ${shown(decision.what)}${decision.why ? ` Why: ${shown(decision.why)}` : ''}${decisionLacksReason(decision) ? ' No reason given.' : ''} (${shown(decision.by, 80)})${later ? ` [replaced on ${day(later.at)} by a later decision]` : ''}`,
      );
    }
  }
  if (spec.sessions.length > 0 || spec.activeSession) {
    lines.push('', 'Sessions');
    for (const session of spec.sessions) {
      const views = session.views;
      lines.push(
        `  ${day(session.endedAt)}  business ${shown(views.business, 80)}, technical ${shown(views.technical, 80)}, testing ${shown(views.testing, 80)}${views.design ? `, design ${shown(views.design, 80)}` : ''} (names as typed; recorded by ${[...new Set([session.startedBy, session.endedBy])].map((name) => shown(name, 80)).join(' and ')}): ${changesWords(session.changes) || 'no changes to the draft'}`,
        ...(session.sameReason
          ? [`    One person held more than one view: ${shown(session.sameReason, 300)}`]
          : []),
      );
    }
    if (spec.activeSession)
      lines.push(`  A session started on ${day(spec.activeSession.startedAt)} is still open.`);
  }
  return lines;
}

/** Prints a slice's specification and what the ready conditions say of it. Reads only. */
export async function specifyShowCommand(
  deps: Deps,
  sliceKey: string,
  options: { json: boolean },
): Promise<Lines> {
  const { slice, kept, spec, shape } = await specOf(deps, sliceKey);
  const conditions = readyConditions(spec, shape);
  if (options.json) {
    return {
      out: [JSON.stringify({ sliceKey: slice.key, specification: spec, conditions }, null, 2)],
      err: [],
    };
  }
  const key = brief(slice.key, 60);
  const head = spec
    ? [`Specification of ${key}: ${shown(slice.title, 200)}`, ...specLines(spec)]
    : [
        kept.state === 'other'
          ? `${key} holds a specification that is not its own: it names ${brief(kept.key, 60)}. It is not used and is never written over. Its examples are the ${slice.examples.length} in the ticket's description.`
          : kept.state === 'unreadable'
            ? `${key} has a comment marked as its specification that does not read as one, so it is not used. Its examples are the ${slice.examples.length} in the ticket's description.`
            : `${key} has no specification. Its examples are the ${slice.examples.length} in the ticket's description.`,
      ];
  return {
    out: [...head, '', 'Ready to build?', ...conditionLines(conditions)],
    err: [
      ...(kept.state === 'newer'
        ? [
            'Note: the specification on this ticket was kept by a newer version of Rangefinder, so it is not shown here.',
          ]
        : []),
      ...(kept.state === 'kept' ? kept.problems.map((problem) => `Note: ${shown(problem)}`) : []),
    ],
  };
}

/** The ready conditions for a slice, each with its reason. It advises; it changes nothing. */
export async function specifyCheckCommand(
  deps: Deps,
  sliceKey: string,
  options: { json: boolean },
): Promise<Lines> {
  const { slice, spec, shape } = await specOf(deps, sliceKey);
  const conditions = readyConditions(spec, shape);
  const unmet = conditions.filter((condition) => !condition.met).length;
  // A spike or enabling work is not held to the ready conditions: said first, so that eight
  // unmet conditions are not read as a failing.
  const kind = workKind(slice);
  if (options.json) {
    return {
      out: [
        JSON.stringify(
          { sliceKey: slice.key, kind, applies: kind === 'slice', ready: unmet === 0, conditions },
          null,
          2,
        ),
      ],
      err: [],
    };
  }
  const key = brief(slice.key, 60);
  return {
    out: [
      kind !== 'slice'
        ? `${key} is ${kind === 'spike' ? 'a spike' : 'enabling work'}, not a slice: the ready conditions do not apply to it. They are listed for reference.`
        : unmet === 0
          ? `${key} meets the ${conditions.length} ready conditions.`
          : `${key} is not ready to build: ${unmet} of the ${conditions.length} ready conditions ${unmet === 1 ? 'is' : 'are'} not met.`,
      ...conditionLines(conditions),
      'This advises. Nothing is blocked or moved by it.',
    ],
    err: [],
  };
}
