import type { Reader } from '../engine/rows.ts';
import { epochOf } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { FIRST_BOT, heardFrom, hostRule } from './host-view.ts';
import { digestIn } from './signed-items.ts';

/** The key under which everything that was signed for a bot is closed at once. */
const allOf = (bot: string): string => `${bot}.*`;

/**
 * In the transaction that takes a rule away without a signature. Xinu Host remembers only what was signed, so without
 * this word it would go on taking the row of before for the newest when somebody puts it back.
 */
export function closeRule(t: Tx, kind: string, key: string): void {
  if (!leaves(t, kind, key, 'key = ?', [key])) return;
  t.prepare(
    `INSERT INTO host_rules (kind, key, epoch, revision, digest, removed, told, closed) VALUES (?, ?, ?, 0, '', 0, 0, 'rule')
     ON CONFLICT (kind, key) DO UPDATE SET removed = 0, told = 0, closed = ifnull(closed, 'rule')`,
  ).run([kind, key, epochOf(t)]);
}

/** The same for everything that the owner signed for a bot that goes, or that had the name of a new one. */
export function closeBot(t: Tx, bot: string): void {
  const isOf = 'substr(key, 1, ?) = ?';
  const of = [bot.length + 1, `${bot}.`];
  const known = (table: string, more: string): boolean =>
    t
      .prepare(`SELECT 1 AS n FROM ${table} WHERE kind = 'bot_permission' AND ${isOf} AND ${more} LIMIT 1`)
      .get(of) !== undefined;
  // Of most new bots nobody has ever heard.
  if (heardFrom(t) !== null && !known('policy_items', 'true') && !known('host_rules', 'closed IS NULL'))
    return;
  if (!leaves(t, 'bot_permission', allOf(bot), isOf, of)) return;
  t.prepare(
    `UPDATE host_rules SET told = 0, closed = 'bot' WHERE kind = 'bot_permission' AND ${isOf} AND removed = 0`,
  ).run(of);
  // By this Xinu Host is asked after the commit, also when it had not been told of any of them.
  t.prepare(
    `INSERT OR REPLACE INTO host_rules (kind, key, epoch, revision, digest, removed, told)
     VALUES ('bot_permission', ?, ?, 0, '', 1, 0)`,
  ).run([allOf(bot), epochOf(t)]);
  // Without a list the first bot has everything, so of that one it is closed that there is none.
  if (bot === FIRST_BOT)
    for (const list of ['spaces', 'tools.allow']) closeRule(t, 'bot_permission', `${bot}.${list}`);
}

/**
 * Takes the rows out of force, and leaves the word for Xinu Host in their place until it is told. A signed row that it
 * has not heard of is told first: later it would look like one that the owner has just signed. False: nobody is told.
 */
function leaves(t: Tx, kind: string, key: string, isOf: string, of: (string | number)[]): boolean {
  const all = [kind, ...of];
  if (heardFrom(t) === 'nobody') {
    t.prepare(`DELETE FROM policy_items WHERE kind = ? AND ${isOf}`).run(all);
    return false;
  }
  const rows = t
    .prepare(`SELECT id, key, signature FROM policy_items WHERE kind = ? AND ${isOf} AND state = 'in_force'`)
    .all(all);
  for (const { id, key: of, signature } of rows)
    t.prepare(
      signature !== null && !isTold(t, kind, String(of), signature)
        ? "UPDATE policy_items SET state = 'pending' WHERE id = ?"
        : 'DELETE FROM policy_items WHERE id = ?',
    ).run([id ?? null]);
  t.prepare(
    `INSERT OR REPLACE INTO policy_items (id, kind, key, value, state, created_at)
     VALUES (?, ?, ?, 'null', 'pending', (SELECT ifnull(max(created_at), 0) FROM policy_items))`,
  ).run([`closed:${kind}:${key}`, kind, key]);
  return true;
}

/** Whether Xinu Host has said of this very signature that it is the newest of its rule. */
export function isTold(r: Reader, kind: string, key: string, signature: unknown): boolean {
  const rule = hostRule(r, kind, key);
  return rule?.told === true && rule.closed === null && rule.digest === digestIn(signature);
}
