import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { type AutomationId, fileOf, parseAutomation } from '../../scheduler/automation.ts';
import { type TaskAutomation, isOfTask } from '../../scheduler/forms.ts';
import type { Holds } from '../../scheduler/holds.ts';
import { stateAccount } from '../../scheduler/occurrences.ts';
import { type Stored, automationsWhere } from '../../scheduler/rows.ts';
import type { Tx } from '../../store/index.ts';
import { behind, remember } from '../../tools/schedule/notices.ts';
import { type Stands, type StandingParts, pin, pinOf, standsNow } from './standing.ts';

export const TASK_HOLD = 'task';
/** The one question of a routine whose task was changed so that the two do not fit. */
export const TASK_CHANGED = 'automation_task_changed';
/** The card with that question. */
const ASKED = 'task_asked';

interface Parts extends StandingParts {
  /** Null: this start has no scheduler. */
  holds: () => Holds | null;
}
const TASK = /^bots\/([^/]+)\/skills\/([^/]+)\/(?:task\.json|SKILL\.md)$/;
const AUTOMATION = /^bots\/([^/]+)\/automations\/([^/]+)\/automation\.json$/;

/**
 * What becomes of the routines of a task when the owner changes it (rule 43, R-707). One that fits goes by the task as it is
 * now. One that does not fit any more goes on by the task as it was, and the owner is asked once, with what changed. Only
 * a task that is gone holds its routines, with the one card that any hold has, until the same task is back or the routine
 * is put in force anew.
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
    if (paths.some((path) => /^skills\/[^/]+\//u.test(path))) this.all(t);
    if (tasks.size + automations.size === 0) return;
    // The file of a new one is there before its row says that it is approved.
    for (const s of automationsWhere(t, '1')) {
      const isNew = automations.has(`${s.bot}/${s.slug}`);
      const a = this.#ofTask(t, s);
      // One that names no task any more keeps no hold of one, and no question about one.
      if (a === null) {
        if (!isNew) continue;
        this.#p.holds()?.end(t, s, TASK_HOLD);
        this.#ask(t, s, null);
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
  /** The answer to the question. "Go on" leaves it as it is; "Stop here" pauses the routine, as the owner does elsewhere. */
  answered(t: Tx, cardId: string, action: string): void {
    if (action !== 'go_on' && action !== 'stop_here')
      throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, cardId);
    if (id === null) throw new XinuError('conflict', 'it is not there any more');
    if (action === 'stop_here') this.#p.holds()?.add(t, id, 'owner');
  }

  #ofTask(r: Reader, s: AutomationId): TaskAutomation | null {
    const text = this.#p.home().view(r)?.read(fileOf(s)) ?? null;
    if (text === null) return null;
    try {
      const a = parseAutomation(text);
      return isOfTask(a) ? a : null;
    } catch (e) {
      if (e instanceof XinuError) return null;
      throw e;
    }
  }
  #settle(t: Tx, s: Stored, a: TaskAutomation, isNew: boolean): void {
    const holds = this.#p.holds();
    if (holds === null) return;
    const own = pinOf(t, s);
    let now = standsNow(this.#p, t, s.bot, a, isNew ? null : own);
    // Only its time was changed, say: it goes on by the task as it was.
    if (isNew && now.is === 'changed' && own !== null) now = standsNow(this.#p, t, s.bot, a, own);
    if (now.is === 'fits') pin(this.#p, t, s, a, now.task);
    if (now.is === 'gone' || (now.is === 'changed' && !now.goesOn)) holds.add(t, s, TASK_HOLD);
    else holds.end(t, s, TASK_HOLD);
    this.#ask(t, s, now.is === 'changed' && now.goesOn ? questionOf(a, now) : null);
  }

  /** One card at a time, and no second one with the same words. `text` null: there is nothing to ask any more. */
  #ask(t: Tx, s: Stored, text: string | null): void {
    const at = [stateAccount(s), ASKED];
    const last = t.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get(at);
    const card =
      last === undefined
        ? undefined
        : t
            .prepare("SELECT id, state, body ->> '$.text' AS text FROM cards WHERE id = ?")
            .get([String(last['position'])]);
    if (text !== null && card?.['text'] === text) return;
    if (card?.['state'] === 'open') t.updateCard(String(card['id']), { state: 'superseded' });
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run(at);
    if (text === null) return;
    const made = this.#p.holds()?.tell(t, s, TASK_CHANGED, text, ['go_on', 'stop_here', 'open']) ?? null;
    if (made === null) return;
    remember(t, this.#p.clock, s, made);
    t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
      ...at,
      made,
      this.#p.clock.now(),
    ]);
  }
}
const questionOf = (a: TaskAutomation, { why, title }: Extract<Stands, { is: 'changed' }>): string =>
  `“${title}” was changed, and “${a.name}” goes on by it as it was before. What changed: ${why} Shall it go on like this? To have it take up the change, say so in its chat.`;
