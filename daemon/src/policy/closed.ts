import type { SignedEarlier } from '@xinu/proto';
import { epochOf } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { ASK_FIRST, ownKey } from './access-items.ts';
import { earlierOf, isTold } from './earlier.ts';
import { FIRST_BOT, heardFrom } from './host-view.ts';

/** The key under which everything that was signed for a bot is closed at once. */
const allOf = (bot: string): string => `${bot}.*`;

/**
 * In the transaction that takes a rule away without a signature. Xinu Host remembers only what was signed, so without
 * this word it would go on taking the row of before for the newest when somebody puts it back.
 */
export function closeRule(t: Tx, kind: string, key: string): void {
  if (leaves(t, kind, key, 'key = ?', [key])) markClosed(t, kind, key);
}
function markClosed(t: Tx, kind: string, key: string): void {
  t.prepare(
    `INSERT INTO host_rules (kind, key, epoch, revision, digest, removed, told, closed) VALUES (?, ?, ?, 0, '', 0, 0, 'rule')
     ON CONFLICT (kind, key) DO UPDATE SET removed = 0, told = 0, closed = ifnull(closed, 'rule')`,
  ).run([kind, key, epochOf(t)]);
}

/**
 * Full access that a bot has by a choice of its own does not go to the next one of its name: in its place stands "Ask
 * first", which needs no signature, so that nobody misses a rule there (R-536).
 */
function endOwnAccess(t: Tx, bot: string): void {
  const [key, value] = [ownKey(bot), JSON.stringify(ASK_FIRST)];
  const isWide =
    t
      .prepare(
        "SELECT 1 AS n FROM policy_items WHERE kind = 'thing_setting' AND key = ? AND state = 'in_force' AND value <> ?",
      )
      .get([key, value]) !== undefined;
  if (!isWide) return;
  closeRule(t, 'thing_setting', key);
  t.prepare(
    `INSERT INTO policy_items (id, kind, key, value, state, created_at) VALUES ('ended:' || hex(randomblob(16)),
       'thing_setting', ?, ?, 'in_force', (SELECT ifnull(max(created_at), 0) FROM policy_items))`,
  ).run([key, value]);
}

/** The same for everything that the owner signed for a bot that goes, or that had the name of a new one. */
export function closeBot(t: Tx, bot: string): void {
  endOwnAccess(t, bot);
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
    .prepare(
      `SELECT id, key, value, signature, state FROM policy_items WHERE kind = ? AND ${isOf}
       ORDER BY created_at, rowid`,
    )
    .all(all);
  const earlier = earlierOf(t, kind, rows);
  for (const { id, key: of, signature } of rows.filter((x) => x['state'] === 'in_force'))
    t.prepare(
      signature !== null && !isTold(t, kind, String(of), signature)
        ? "UPDATE policy_items SET state = 'pending' WHERE id = ?"
        : 'DELETE FROM policy_items WHERE id = ?',
    ).run([id ?? null]);
  leaveWord(t, kind, key, earlier);
  return true;
}
/** Each closing has a word of its own: one that comes while Xinu Host answers the last is told as well. */
function leaveWord(t: Tx, kind: string, key: string, earlier: SignedEarlier): void {
  t.prepare(
    `INSERT INTO policy_items (id, kind, key, value, state, created_at) VALUES ('closed:' || hex(randomblob(16)),
       ?, ?, ?, 'pending', (SELECT ifnull(max(created_at), 0) FROM policy_items))`,
  ).run([kind, key, JSON.stringify(earlier)]);
}

/**
 * For a purge: the rule goes with what it says, and does not wait for Xinu Host. Of one that it knows, it goes on saying
 * that something was signed there. Of one that it has not heard of, a word stays that says no more than that, so what
 * counted before it does not come back.
 */
export function purgeRule(t: Tx, id: string): void {
  const row = t.prepare('SELECT * FROM policy_items WHERE id = ?').get([id]);
  if (row === undefined) return;
  const { signature } = row;
  const [kind, key] = [String(row['kind']), String(row['key'])];
  // Such a word holds nothing of the owner.
  if (signature === null && row['state'] === 'pending') return;
  const all = t
    .prepare(
      'SELECT id, value, signature FROM policy_items WHERE kind = ? AND key = ? ORDER BY created_at, rowid',
    )
    .all([kind, key]);
  t.prepare('DELETE FROM policy_items WHERE id = ?').run([id]);
  const isNewest = all.at(-1)?.['id'] === id;
  if (signature === null || !isNewest || heardFrom(t) === 'nobody' || isTold(t, kind, key, signature)) return;
  leaveWord(t, kind, key, earlierOf(t, kind, all));
  markClosed(t, kind, key);
}
