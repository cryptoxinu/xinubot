import type { ErrorCode } from '@xinu/proto';
import type { WorkCame } from '../../policy/registries.ts';
import type { NotChecked, SaidWhy, SourceRow, StepRow } from '../plan-types.ts';
import type { TaskJson, TaskStep } from '../schema/types.ts';
import { actsNamed } from '../teach/bans.ts';
import { stepIds } from '../teach/keep-parts.ts';
import { type Proposed, doingOf } from './acts.ts';
import { type Progress, isInOrder, isOfSource, isSeen, stepInFront, stepsOf } from './order.ts';
import { hasPlace, isNamedIn } from './places.ts';

/** How far a run of a task is, as its row holds it: so a later leg and a new start of the daemon know the same. */
export interface Reached {
  steps: StepRow[];
  sources: SourceRow[];
  /** The id of the step at work. */
  at?: string;
}
type Of = Pick<TaskJson, 'steps' | 'sources' | 'exact' | 'rules'>;

/** The steps by their words, so that a step which comes or goes in the middle of a run moves none of the others. */
export function progressOf(task: Pick<TaskJson, 'steps'>, now: Reached): Progress {
  const ids = stepIds(task.steps);
  const nOf = (id: string | undefined): number | undefined =>
    id === undefined ? undefined : task.steps[ids.indexOf(id)]?.n;
  // A page may lead to another page of the same step. An action receipt ends that step.
  const at = now.steps.some((s) => s.id === now.at && s.action !== undefined) ? undefined : nOf(now.at);
  return {
    over: new Set(now.steps.flatMap((s) => nOf(s.id) ?? [])),
    closed: new Set(now.steps.flatMap((s) => (s.state === 'closed' ? (nOf(s.id) ?? []) : []))),
    ...(at === undefined ? {} : { at }),
  };
}

/** Why a place or a step came to nothing, by what the call for it said. Null: the call says nothing of the place. */
const WHY: Readonly<Partial<Record<ErrorCode, NotChecked>>> = {
  ...{ policy_blocked: 'blocked', provider_not_allowed: 'blocked', paused: 'blocked', challenge: 'blocked' },
  ...{ permission_missing: 'blocked', challenge_lost: 'blocked' },
  ...{ needs_sign_in: 'sign_in', provider_auth: 'sign_in', needs_device: 'sign_in' },
  ...{ unsupported: 'by_hand', needs_app: 'by_hand', timeout: 'timed_out', not_found: 'nothing_found' },
  ...{ host_busy: 'busy', provider_capacity: 'busy', provider_quota: 'budget' },
  ...{ unreachable: 'no_answer', tool_failed: 'no_answer', approval_expired: 'no_answer' },
};

/**
 * Which step a call is for: the one at work, else the first open one whose turn it is, else the first that is not done, so
 * that a place which led to nothing is tried again before a later step at the same place counts as begun.
 */
function stepFor(task: Of, now: Reached, p: Proposed, isAct: boolean): TaskStep | undefined {
  const { over, closed, at } = progressOf(task, now);
  const mine = stepsOf(task, p);
  const isItsTurn = (s: TaskStep): boolean =>
    task.steps.every((x) => x.n >= s.n || over.has(x.n) || !isSeen(task, x));
  // A fresh receipt belongs to an open step. Only the original action can settle an unknown one.
  if (isAct)
    return (
      mine.find((s) => !over.has(s.n) && (!isInOrder(task) || isItsTurn(s))) ??
      mine.find((s) => closed?.has(s.n))
    );
  const ids = stepIds(task.steps);
  const isDone = (s: TaskStep): boolean =>
    now.steps.some((x) => x.id === ids[task.steps.indexOf(s)] && x.state === 'done');
  return (
    mine.find((s) => s.n === at) ??
    mine.find((s) => !over.has(s.n) && isItsTurn(s)) ??
    mine.find((s) => !isDone(s)) ??
    mine.at(-1)
  );
}

const withRow = <T extends { id: string }>(rows: readonly T[], row: T): T[] =>
  rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [...rows, row];

/**
 * How far a run is after a call came back. A step is done only when its call has brought something: a page that was read,
 * or for an act the act itself. A place that could not be read closes its step with the reason, so the next one may
 * begin. An act that did not happen closes nothing, and one of which nobody knows closes its step as unknown.
 * `action`: whose end this is, as it can change once more when somebody looks it up. Null: nothing changes.
 */
export function reachedAfter(
  task: Of,
  now: Reached,
  p: Proposed,
  came: WorkCame,
  action?: string,
): Reached | null {
  const ids = stepIds(task.steps);
  const known = action === undefined ? undefined : now.steps.find((s) => s.action === action);
  if (known?.state === 'done') return null;
  const isAct = doingOf(p).is.length > 0;
  if (isAct && p.effect === 'external_effect' && action === undefined) return null;
  // What was held back for its order has not been tried.
  if (known === undefined && stepInFront(task, progressOf(task, now), p) !== null) return null;
  const why = came.is === 'failed' ? WHY[came.code ?? 'tool_failed'] : undefined;
  let next = now;
  const step = stepFor(task, now, p, isAct);
  const id = known?.id ?? (step === undefined ? undefined : ids[task.steps.indexOf(step)]);
  if (id !== undefined) {
    const was = now.steps.find((s) => s.id === id);
    // A look at the place of an act begins it and does not end it.
    const ends = known !== undefined || isAct || actsNamed(step?.text ?? '').length === 0;
    if (came.is !== 'failed' && known === undefined) next = { ...next, at: id };
    if (ends && was?.state !== 'done') {
      const by = action === undefined ? {} : { action };
      if (came.is === 'done') next = { ...next, steps: withRow(next.steps, { id, state: 'done', ...by }) };
      else if (came.is === 'unknown')
        next = { ...next, steps: withRow(next.steps, { id, state: 'unknown', ...by }) };
      else if (isAct) next = { ...next, steps: next.steps.filter((s) => s.id !== id) };
      else if (why !== undefined)
        next = { ...next, steps: withRow(next.steps, { id, state: 'closed', why }) };
    }
  }
  if (!isAct && came.is !== 'unknown')
    for (const s of task.sources) {
      // Of a place without an address code knows only the name that the owner gave it.
      if (!isOfSource(p, s, task.sources) && (hasPlace(s) || !isNamedIn(p, s))) continue;
      const was = next.sources.find((x) => x.id === s.id);
      if (came.is === 'done')
        next = { ...next, sources: withRow(next.sources, { id: s.id, state: 'read', rows: was?.rows ?? 0 }) };
      else if (why !== undefined && was?.state !== 'read')
        next = {
          ...next,
          sources: withRow(next.sources, { id: s.id, state: 'not_checked', why, rows: 0 }),
        };
    }
  return JSON.stringify(next) === JSON.stringify(now) ? null : next;
}

/** The step that this act would do once more although nobody knows whether it was done. */
export function doneMaybe(task: Of, now: Reached, p: Proposed): TaskStep | null {
  if (doingOf(p).is.length === 0) return null;
  const ids = stepIds(task.steps);
  const stateOf = (s: TaskStep): StepRow['state'] | undefined =>
    now.steps.find((x) => x.id === ids[task.steps.indexOf(s)])?.state;
  const mine = stepsOf(task, p);
  if (mine.some((s) => stateOf(s) === undefined)) return null;
  return mine.find((s) => stateOf(s) === 'unknown') ?? null;
}

/** Why a word of the bot closes no step. */
export type NotClosed = 'done' | 'unknown' | 'too_early' | 'not_tried';
/**
 * The bot says that a step cannot be done, and why. It is a word and no proof, so it can only make less of a step: none
 * becomes done by it, an act that was done or may have been stays that, and a place has to be tried before it is given up.
 */
export function closedByWord(task: Of, now: Reached, step: TaskStep, why: SaidWhy): Reached | NotClosed {
  const ids = stepIds(task.steps);
  const id = ids[task.steps.indexOf(step)] ?? '';
  const stateOf = (x: string | undefined): StepRow['state'] | undefined =>
    now.steps.find((s) => s.id === x)?.state;
  const isAct = actsNamed(step.text).length > 0;
  if (stateOf(id) === 'unknown') return 'unknown';
  if (stateOf(id) === 'done' && isAct) return 'done';
  const isOpen = (s: TaskStep, i: number): boolean =>
    s.n < step.n && isSeen(task, s) && stateOf(ids[i]) === undefined;
  if (isInOrder(task) && task.steps.some(isOpen)) return 'too_early';
  const place = task.sources.find((s) => s.id === step.source);
  const was = now.sources.find((s) => s.id === step.source);
  const isTried =
    now.at === id || stateOf(id) !== undefined || (was !== undefined && was.state !== 'waiting');
  if (place !== undefined && hasPlace(place) && !isTried) return 'not_tried';
  const steps = withRow(now.steps, { id, state: 'closed', why, isSaid: true });
  // What another step has brought from the same place stays read.
  const isElsewhere = task.steps.some(
    (s, i) => s !== step && s.source === step.source && stateOf(ids[i]) === 'done',
  );
  if (place === undefined || isAct || isElsewhere || (was?.rows ?? 0) > 0) return { ...now, steps };
  const row: SourceRow = { id: place.id, state: 'not_checked', why, rows: 0 };
  return { ...now, steps, sources: withRow(now.sources, row) };
}
