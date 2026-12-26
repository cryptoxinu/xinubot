import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';

/** Six is the most that the owner is asked before they see a draft (rules 23 and 36). */
const MOST_ASKS = 6;
/** The key of its setting: by that a loaded skill is noted. */
const SKILL = 'skill:builtin:designing-a-bot';
const DAY_MS = 24 * 60 * 60_000;

/**
 * Refuses the seventh question on the way to a new bot. It counts in this chat from when the way to make one was loaded,
 * and begins anew with the next bot, or after a day.
 */
export function requireFewAsks(r: Reader, o: { threadId: string; now: number }): void {
  const made = r
    .prepare(
      `SELECT max(c.created_at) AS at FROM home_changes c JOIN runs r ON r.id = c.run_id
       WHERE r.thread_id = ? AND c.verb = 'create'`,
    )
    .get([o.threadId]);
  const since = Math.max(Number(made?.['at'] ?? 0), o.now - DAY_MS);
  const loaded = r
    .prepare(
      `SELECT min(l.created_at) AS at FROM skill_loads l JOIN runs r ON r.id = l.run_id
       WHERE r.thread_id = ? AND l.skill = ? AND l.created_at >= ?`,
    )
    .get([o.threadId, SKILL, since]);
  const from = loaded?.['at'];
  if (from === null || from === undefined) return;
  const asked = r
    .prepare("SELECT count(*) AS n FROM cards WHERE thread_id = ? AND kind = 'question' AND created_at >= ?")
    .get([o.threadId, from]);
  if (Number(asked?.['n']) >= MOST_ASKS)
    throw new XinuError(
      'policy_blocked',
      `you have asked ${MOST_ASKS} questions for this bot, and that is the most. Fill what is open with your best guess, show the draft, and let the owner correct it`,
      { reason: 'enough_asked' },
    );
}
