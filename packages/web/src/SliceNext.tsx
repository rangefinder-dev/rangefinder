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
export function nextAction(stage: Stage, blockers: readonly Blocker[]): NextAction {
  const upTo = (name: Stage) => stageIndex(stage) <= stageIndex(name);
  let action: NextAction;
  if (upTo('being-sliced')) {
    action = { title: 'Agree what the slice is for, and what is in and out', group: 'shape' };
  } else if (upTo('committed')) {
    action = { title: 'Put the slice in order, then a team claims it', group: 'order' };
  } else if (upTo('specifying')) {
    action = { title: 'Write the examples and name the tester', group: 'specify' };
  } else if (upTo('ready')) {
    action = { title: 'Agree how it will be built, and break it into tasks', group: 'plan' };
  } else if (upTo('in-review')) {
    action = { title: 'Build the tasks, and review the pull requests', group: 'build' };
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
