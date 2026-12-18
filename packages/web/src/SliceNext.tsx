import { type Blocker, type Stage, stageIndex } from '@rangefinder-dev/core/model';
import { type ReactNode, useState } from 'react';

/** The parts of the slice page that are grouped by the work they belong to. */
export type SliceGroup = 'shape' | 'specify' | 'plan' | 'build' | 'prove' | 'order' | 'history';

export interface NextAction {
  /** What is for a person to do now, in a sentence. */
  title: string;
  /** The group that holds it: open on arrival. */
  group: SliceGroup | null;
}

/**
 * What a person would do next, from the slice's stage alone. It names the part of the page to look at
 * and nothing more: whether to wait, chase or go round a blocker stays a person's call.
 */
export interface WhatIsThere {
  /** The intent has words in it. */
  intent: boolean;
  examples: number;
  tasks: number;
  /** Tasks that are in build or later. */
  started: number;
}

export function nextAction(
  stage: Stage,
  blockers: readonly Blocker[],
  there: WhatIsThere = { intent: true, examples: 0, tasks: 0, started: 0 },
): NextAction {
  const upTo = (name: Stage) => stageIndex(stage) <= stageIndex(name);
  let action: NextAction;
  if (upTo('being-sliced')) {
    action = there.intent
      ? { title: 'Agree what is in and out of the slice', group: 'shape' }
      : { title: 'Say what the slice is for: it has no intent yet', group: 'shape' };
  } else if (upTo('committed')) {
    action = { title: 'Put the slice in order, then a team claims it', group: 'order' };
  } else if (upTo('shaping')) {
    action = {
      title:
        'Draw the screens and the solution design, and link them: the designer and technical lead are named on the card',
      group: 'specify',
    };
  } else if (upTo('specifying')) {
    action =
      there.examples === 0
        ? { title: 'Write the examples: none are agreed yet', group: 'specify' }
        : {
            title: `${there.examples} ${there.examples === 1 ? 'example is' : 'examples are'} agreed: name the tester and settle the specification`,
            group: 'specify',
          };
  } else if (upTo('ready')) {
    action =
      there.tasks === 0
        ? { title: 'Agree how it will be built, and break it into tasks', group: 'plan' }
        : {
            title: `${there.tasks} ${there.tasks === 1 ? 'task is' : 'tasks are'} made: start building`,
            group: 'build',
          };
  } else if (upTo('in-review')) {
    action =
      there.tasks === 0
        ? { title: 'A slice in build has no tasks: break it into tasks', group: 'plan' }
        : {
            title: `${there.started} of ${there.tasks} tasks started: build them, and review the pull requests`,
            group: 'build',
          };
  } else if (upTo('in-testing')) {
    action = { title: 'Prove it against the examples', group: 'prove' };
  } else if (upTo('released')) {
    action = { title: 'Get it out, then record what it showed', group: 'prove' };
  } else {
    action = { title: 'Closed: nothing more to do here', group: null };
  }
  return blockers.length > 0
    ? {
        ...action,
        title: `Blocked: ${blockers.length === 1 ? 'one thing is' : `${blockers.length} things are`} in the way. ${action.title}`,
      }
    : action;
}

/** One part of the slice, folded away unless it is where the work is. */
export function StageGroup({
  id,
  title,
  open,
  children,
}: {
  id: SliceGroup;
  title: string;
  open: boolean;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(open);
  return (
    <details
      className="slice-group"
      id={`group-${id}`}
      open={shown}
      onToggle={(event) => setShown(event.currentTarget.open)}
    >
      <summary>
        <h2>{title}</h2>
      </summary>
      <div className="slice-group-body">{children}</div>
    </details>
  );
}

/** The one thing to do now, above everything else. */
export function NextCard({ action }: { action: NextAction }) {
  return (
    <aside className="next-action" aria-label="What to do next">
      <p className="next-title">{action.title}</p>
      {action.group !== null && (
        <p>
          <a href={`#group-${action.group}`}>Go to it</a>
        </p>
      )}
    </aside>
  );
}
