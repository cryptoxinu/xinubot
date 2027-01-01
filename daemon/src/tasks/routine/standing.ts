import { available, pathOfTask } from '../pick/available.ts';
import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import type { Audience } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Automation, type AutomationId, fileOf, parseAutomation } from '../../scheduler/automation.ts';
import { type TaskAutomation, isTaskOver, requireForm } from '../../scheduler/forms.ts';
import { stateAccount } from '../../scheduler/occurrences.ts';
import type { Tx } from '../../store/index.ts';
import type { Tool } from '../../tools/types.ts';
import { taskAt } from '../teach/files.ts';
import { type Fits, fits } from './fit.ts';

export interface StandingParts {
  home: () => HomeRepo;
  clock: Clock;
  tools: () => readonly Tool[];
}
/** The task that a routine was put in force for, and the change that left it as it fitted last. */
interface Pin {
  task: string;
  change: string;
}
/** A routine with its task. `asItWas`: the change up to which it goes by the task, for since then the two do not fit. */
export interface Standing extends Fits {
  asItWas?: string;
}

const STREAM = 'task';
export function pinOf(r: Reader, id: AutomationId): Pin | null {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([stateAccount(id), STREAM]);
  if (row === undefined) return null;
  const [task = '', change = ''] = String(row['position']).split(' ');
  return { task, change };
}
export function pin(p: StandingParts, t: Tx, id: AutomationId, a: TaskAutomation, task: string): void {
  const change = p.home().lastChange(t, pathOfTask(p.home().view(t), id.bot, a.task.name))?.changeId ?? '';
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([stateAccount(id), STREAM, `${task} ${change}`, p.clock.now()]);
}
/** Whether a routine has done this task since then. What code does of it alone is in no run of the task. */
export const hasFiredSince = (r: Reader, task: string, at: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM occurrences o JOIN cursors c
         ON c.account_id = 'aut:' || o.bot || '/' || o.automation AND c.stream = '${STREAM}'
       WHERE o.started_at IS NOT NULL AND (o.ended_at IS NULL OR o.ended_at >= ?2)
         AND substr(c.position, 1, instr(c.position, ' ') - 1) = ?1 LIMIT 1`,
    )
    .get([task, at]) !== undefined;

const fitsAt = (
  p: StandingParts,
  r: Reader,
  view: HomeView | null,
  bot: string,
  a: TaskAutomation,
  audience?: Audience,
) => fits(r, { view, bot, now: p.clock.now(), tools: p.tools(), audience }, a);

/** Whether the version in force may do its task as this view has it. A string says to the owner why it may not. */
function judged(
  p: StandingParts,
  r: Reader,
  view: HomeView | null,
  bot: string,
  a: TaskAutomation,
  audience?: Audience,
): { found: Fits | null } | { why: string; error: XinuError } {
  let found: Fits | null = null;
  try {
    found = fitsAt(p, r, view, bot, a, audience);
    if (found !== null) requireForm(a, found.form);
    return { found };
  } catch (e) {
    // A day that is behind us ends the routine, whichever version of the task it goes by.
    if (!(e instanceof XinuError) || isTaskOver(e)) throw e;
    const changed = e.details?.['changed'];
    const why =
      typeof changed === 'string'
        ? changed
        : found === null
          ? 'It is another task now than this routine was made for.'
          : `${found.reason} ${lacks(a)}`;
    return { why, error: e };
  }
}
/** Why one that code did alone cannot go on with a model. */
const lacks = (a: TaskAutomation): string =>
  a.task.watch !== undefined
    ? 'So a model would have to do it, and only code can compare it with the last time.'
    : a.budget.perRunMicro === 0
      ? 'So a model would have to do it each time, and this routine has no money for one.'
      : 'So a model would have to do it each time, and this routine runs more than once a day.';

/**
 * What a routine does now (R-707): its task as it is; or, when that does not fit it any more, the task as it fitted last.
 * A version that does other work than the one in force is held against the task as it is and nothing else. Null: its
 * task is gone, or another one has its name. `audience`: of the talk that is about to change it, else its own.
 */
export function standingOf(
  p: StandingParts,
  r: Reader,
  bot: string,
  a: TaskAutomation,
  audience?: Audience,
): Standing | null {
  const view = available(r, p.home());
  const id = { bot, slug: a.slug };
  const own = isInForce(view, id, a) ? pinOf(r, id) : null;
  if (own === null) return fitsAt(p, r, view, bot, a, audience);
  if (taskAt(view, bot, a.task.name)?.id !== own.task) return null;
  const now = judged(p, r, view, bot, a, audience);
  if ('found' in now) return now.found;
  const then = before(p, r, bot, a, own, audience);
  if (then === null) throw now.error;
  return then;
}
/** The version in force, or one that only comes at another time: it does the same work with the same tools. */
function isInForce(view: HomeView | null, id: AutomationId, a: TaskAutomation): boolean {
  const workOf = (x: Pick<Automation, 'task' | 'tools'>): string => JSON.stringify([x.task, x.tools]);
  const text = view?.read(fileOf(id)) ?? null;
  if (text === null) return false;
  try {
    return workOf(parseAutomation(text)) === workOf(a);
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
/** The task as it was when it fitted last. Null when nobody can read that any more, or something else has gone since. */
function before(
  p: StandingParts,
  r: Reader,
  bot: string,
  a: TaskAutomation,
  own: Pin,
  audience?: Audience,
): Standing | null {
  let view: HomeView;
  try {
    view = p.home().sides(r, own.change).after;
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
  const then = judged(p, r, available(r, p.home(), view), bot, a, audience);
  if (!('found' in then) || then.found?.task.id !== own.task) return null;
  return { ...then.found, asItWas: own.change };
}

/** How a routine in force stands to its task, for whoever holds it or asks about it. */
export type Stands =
  | { is: 'fits'; task: string }
  | { is: 'gone' }
  /** `goesOn`: by the task as it was. */
  | { is: 'changed'; why: string; title: string; goesOn: boolean };
export function standsNow(
  p: StandingParts,
  r: Reader,
  bot: string,
  a: TaskAutomation,
  own: { task: string; change: string } | null,
): Stands {
  const view = available(r, p.home());
  const task = taskAt(view, bot, a.task.name);
  if (task === null || (own !== null && own.task !== task.id)) return { is: 'gone' };
  try {
    const now = judged(p, r, view, bot, a);
    if ('found' in now) return now.found === null ? { is: 'gone' } : { is: 'fits', task: task.id };
    const goesOn = own !== null && before(p, r, bot, a, own) !== null;
    return { is: 'changed', why: now.why, title: task.title, goesOn };
  } catch (e) {
    if (isTaskOver(e)) return { is: 'fits', task: task.id };
    throw e;
  }
}
