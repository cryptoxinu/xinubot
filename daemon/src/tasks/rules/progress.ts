import type { ErrorCode } from '@xinu/proto';
import type { WorkCame } from '../../policy/registries.ts';
import type { NotChecked, SourceRow, StepRow } from '../plan-types.ts';
import type { TaskJson, TaskStep } from '../schema/types.ts';
import { actsNamed } from '../teach/bans.ts';
import { stepIds } from '../teach/keep-parts.ts';
import { type Proposed, doingOf } from './acts.ts';
import { type Progress, isOfSource, isSeen, stepInFront, stepsOf } from './order.ts';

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
  const at = nOf(now.at);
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
function stepFor(task: Of, now: Reached, p: Proposed): TaskStep | undefined {
  const { over, at } = progressOf(task, now);
  const mine = stepsOf(task, p);
  const ids = stepIds(task.steps);
  const isDone = (s: TaskStep): boolean =>
    now.steps.some((x) => x.id === ids[task.steps.indexOf(s)] && x.state === 'done');
  const isItsTurn = (s: TaskStep): boolean =>
    task.steps.every((x) => x.n >= s.n || over.has(x.n) || !isSeen(task, x));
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
  // What was held back for its order has not been tried.
  if (known === undefined && stepInFront(task, progressOf(task, now), p) !== null) return null;
  const why = came.is === 'failed' ? WHY[came.code ?? 'tool_failed'] : undefined;
  const isAct = doingOf(p).is.length > 0;
  let next = now;
  const step = stepFor(task, now, p);
  const id = known?.id ?? (step === undefined ? undefined : ids[task.steps.indexOf(step)]);
  if (id !== undefined) {
    const was = now.steps.find((s) => s.id === id);
    // A look at the place of an act begins it and does not end it.
    const ends = known !== undefined || isAct || actsNamed(step?.text ?? '').length === 0;
    if (came.is !== 'failed') next = { ...next, at: id };
    if (ends && was?.state !== 'done') {
      const by = action === undefined ? {} : { action };
      if (came.is === 'done') next = { ...next, steps: withRow(next.steps, { id, state: 'done' }) };
      else if (came.is === 'unknown')
        next = { ...next, steps: withRow(next.steps, { id, state: 'unknown', ...by }) };
      else if (isAct) next = { ...next, steps: next.steps.filter((s) => s.id !== id) };
      else if (why !== undefined)
        next = { ...next, steps: withRow(next.steps, { id, state: 'closed', why }) };
    }
  }
  if (!isAct && came.is !== 'unknown')
    for (const s of task.sources) {
      if (!isOfSource(p, s, task.sources)) continue;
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
