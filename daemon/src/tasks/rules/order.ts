import type { TaskJson, TaskSource, TaskStep } from '../schema/types.ts';
import { actsNamed } from '../teach/bans.ts';
import { type Proposed, doingOf } from './acts.ts';
import { hasPlace, isAt, isConnected, placesOf } from './places.ts';

/** How far the steps of a run are. A step is over when it is done, or closed with a reason. */
export interface Progress {
  over: ReadonlySet<number>;
  /** Those of them whose place could not be read: it may be tried again at any time. */
  closed?: ReadonlySet<number>;
  /** The step at work: a second page of it is still the same step. */
  at?: number;
}
export const NOT_BEGUN: Progress = { over: new Set() };

type Ordered = Pick<TaskJson, 'steps' | 'sources' | 'exact' | 'rules'>;
export const isInOrder = (task: Pick<TaskJson, 'exact' | 'rules'>): boolean =>
  task.exact || task.rules.some((r) => r.check?.kind === 'in_order');

const placeOf = (task: Ordered, step: TaskStep) => task.sources.find((s) => s.id === step.source);
/** Whether code can see that a step is done: it has a place, or it is an act. No other step holds up the ones behind it. */
export const isSeen = (task: Ordered, step: TaskStep): boolean => {
  const place = placeOf(task, step);
  return (place !== undefined && hasPlace(place)) || actsNamed(step.text).length > 0;
};
/** Whether a call goes to a place of the task itself: to its pages, or to it as a connected service. */
export const isOfSource = (p: Proposed, source: TaskSource, all: readonly TaskSource[]): boolean => {
  const { origin } = source;
  const places = placesOf(p, all).filter(({ by }) => by !== 'search' && by !== 'frame');
  return isConnected(p, source) || (origin !== undefined && places.some((x) => isAt(x, origin)));
};
/** The steps that a call can belong to, by where it goes and what it does. */
export function stepsOf(task: Ordered, p: Proposed): TaskStep[] {
  const { is } = doingOf(p);
  return task.steps.filter((step) => {
    const place = placeOf(task, step);
    const acts = actsNamed(step.text);
    if (is.length > 0) return acts.some((act) => is.includes(act));
    // "Book it on Kestrel" is not done by a look at Kestrel, but it begins with one.
    return place !== undefined && isOfSource(p, place, task.sources);
  });
}
/** The step that has to be over before this call: the first one in front of it that is still open. Null: it may go on. */
export function stepInFront(task: Ordered, { over, closed, at }: Progress, p: Proposed): TaskStep | null {
  if (!isInOrder(task)) return null;
  const mine = stepsOf(task, p);
  if (mine.some((s) => s.n === at || closed?.has(s.n) === true)) return null;
  const next = mine.find((s) => !over.has(s.n));
  if (next === undefined) return null;
  return task.steps.find((s) => s.n < next.n && !over.has(s.n) && isSeen(task, s)) ?? null;
}
