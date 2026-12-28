import { sentByEngine } from '../../engine/registry.ts';
import { type Reader, meta } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { WORK } from '../../policy/asks.ts';
import type { WorkRules } from '../../policy/registries.ts';
import type { Tx } from '../../store/index.ts';
import { rowsAtWork } from './at-work.ts';
import { cameOf } from './work.ts';

const OWED = 'work_owed';
const UNREAD = '.unread';
const SAYS =
  'what the owner has said of how this work is done cannot be read just now, so nothing of it is done. Do not try it another way. Say so in your answer';

/** Of a rule of `UNREAD_RULES`, and of none that the owner gave. */
export const isUnread = (ruleId: string): boolean => ruleId.startsWith(WORK) && ruleId.endsWith(UNREAD);

/**
 * In the place of the owner's rules for a work while nobody can read them (R-665): not to know them is not to have none.
 * So nothing is done for a work that was taught, nor in its chat right after it. What the owner sends by their own hand asks.
 */
export const UNREAD_RULES: WorkRules = {
  holds: (r, runId, now) => rowsAtWork(r, runId, now).length > 0,
  of(r, a, now) {
    const [first] = rowsAtWork(r, a.runId, now);
    if (first === undefined) return null;
    return { answer: sentByEngine(a) ? 'ask' : 'block', ruleIds: [`${WORK}${first.row.id}${UNREAD}`] };
  },
  wordsOf: (_r, ruleId) => (isUnread(ruleId) ? { work: 'this work', sentence: SAYS } : null),
  came: () => undefined,
  stands: () => null,
};

const owedIn = (r: Reader): string[] => JSON.parse(meta(r, OWED) ?? '[]') as string[];
/** Whether an action is over of which no step has heard yet. */
export const isWorkOwed = (r: Reader): boolean => owedIn(r).length > 0;
function put(t: Tx, ids: readonly string[], now: number): void {
  if (ids.length === 0) return void t.prepare('DELETE FROM meta WHERE key = ?').run([OWED]);
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([OWED, JSON.stringify(ids), now]);
}

/**
 * An action of such a work that ends now may have been one of its steps. It is written down, so that nobody does that step
 * a second time. One that was refused was not done.
 */
export function oweAction(t: Tx, a: Action, now: number): void {
  if (!['confirmed', 'unconfirmed', 'failed'].includes(a.state) || cameOf(a) === undefined) return;
  if (!rowsAtWork(t, a.runId, now).some((x) => !x.isLater)) return;
  put(t, [...new Set([...owedIn(t), a.id])], now);
}

/** Before anything works. What cannot be told is owed on, and the work of it stands still until then. */
export function payActions(
  t: Tx,
  now: number,
  tell: (id: string) => void,
  failed: (e: unknown) => void,
): void {
  const left = owedIn(t).filter((id) => {
    try {
      t.savepoint(() => {
        tell(id);
      });
      return false;
    } catch (e) {
      failed(e);
      return true;
    }
  });
  put(t, left, now);
}
