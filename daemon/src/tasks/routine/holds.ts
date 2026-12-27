import type { HomeView } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type AutomationId, fileOf, parseAutomation } from '../../scheduler/automation.ts';
import { type TaskAutomation, isOfTask, requireForm } from '../../scheduler/forms.ts';
import type { Holds } from '../../scheduler/holds.ts';
import { stateAccount } from '../../scheduler/occurrences.ts';
import { automationsWhere } from '../../scheduler/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { Fits } from './fit.ts';

export const TASK_HOLD = 'task';
/** The id of the task that it was put in force for. Another one of the same name is another task. */
const PINNED = 'task';

interface Parts {
  view: (r: Reader) => HomeView | null;
  clock: Clock;
  /** Null: this start has no scheduler. */
  holds: () => Holds | null;
  form: (r: Reader, bot: string, a: TaskAutomation) => Fits | null;
}
const TASK = /^bots\/([^/]+)\/skills\/([^/]+)\/(?:task\.json|SKILL\.md)$/;
const AUTOMATION = /^bots\/([^/]+)\/automations\/([^/]+)\/automation\.json$/;

/**
 * A task that is removed, or changed so that a routine asks for more than it has, holds its routines, with the one card that
 * any hold has (rule 43). It ends when the same task is back and fits, or when the routine is put in force anew.
 */
export class TaskHolds {
  readonly #p: Parts;
  constructor(p: Parts) {
    this.#p = p;
  }

  /** In the transaction of a change of `home/`. */
  changed(t: Tx, paths: readonly string[]): void {
    const names = (form: RegExp): Set<string> =>
      new Set(paths.flatMap((x) => (form.test(x) ? [x.replace(form, '$1/$2')] : [])));
    const [tasks, automations] = [names(TASK), names(AUTOMATION)];
    if (tasks.size + automations.size === 0) return;
    // The file of a new one is there before its row says that it is approved.
    for (const s of automationsWhere(t, '1')) {
      const isNew = automations.has(`${s.bot}/${s.slug}`);
      const a = this.#ofTask(t, s);
      // One that names no task any more keeps no hold of one.
      if (a === null) {
        if (isNew) this.#p.holds()?.end(t, s, TASK_HOLD);
      } else if (isNew || tasks.has(`${s.bot}/${a.task.name}`)) this.#settle(t, s, a, isNew);
    }
  }
  /** At a start: whatever changed while this was not here. */
  all(t: Tx): void {
    for (const s of automationsWhere(t, '1')) {
      const a = this.#ofTask(t, s);
      if (a !== null) this.#settle(t, s, a, false);
    }
  }

  #ofTask(r: Reader, s: AutomationId): TaskAutomation | null {
    const text = this.#p.view(r)?.read(fileOf(s)) ?? null;
    if (text === null) return null;
    try {
      const a = parseAutomation(text);
      return isOfTask(a) ? a : null;
    } catch (e) {
      if (e instanceof XinuError) return null;
      throw e;
    }
  }
  #settle(t: Tx, s: AutomationId, a: TaskAutomation, isNew: boolean): void {
    const holds = this.#p.holds();
    if (holds === null) return;
    const id = this.#idThatFits(t, s.bot, a);
    const pinned = isNew ? null : this.#pinned(t, s);
    if (id === null || (pinned !== null && pinned !== id)) return void holds.add(t, s, TASK_HOLD);
    if (pinned === null) this.#pin(t, s, id);
    holds.end(t, s, TASK_HOLD);
  }
  /** The id of the task when this may run it as it is now. */
  #idThatFits(r: Reader, bot: string, a: TaskAutomation): string | null {
    try {
      const found = this.#p.form(r, bot, a);
      if (found === null) return null;
      requireForm(a, found.form);
      return found.task.id;
    } catch (e) {
      if (e instanceof XinuError) return null;
      throw e;
    }
  }

  #pinned(r: Reader, s: AutomationId): string | null {
    const row = r
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([stateAccount(s), PINNED]);
    return row === undefined ? null : String(row['position']);
  }
  #pin(t: Tx, s: AutomationId, id: string): void {
    t.prepare(
      'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
    ).run([stateAccount(s), PINNED, id, this.#p.clock.now()]);
  }
}
