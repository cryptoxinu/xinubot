import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { type KeptSignature, noteSigned } from './signed-items.ts';

/** The keys of the items that name a primary bot, the last one first. */
export const primaryKeys = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT key FROM policy_items WHERE kind = 'bot_permission' AND key LIKE '%.primary' AND state = 'in_force'
       ORDER BY created_at DESC, rowid DESC`,
    )
    .all()
    .map((x) => String(x['key']));

/** Puts items of bots in force. Without a signature they count for nothing, which is all that an empty list says. */
export function putBotItems(
  t: Tx,
  items: readonly { key: string; value: Json }[],
  o: { newId: () => string; at: number; deviceId: string; signed: KeptSignature | null },
): void {
  for (const { key, value } of items) {
    dropItem(t, key);
    t.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
       VALUES (?, 'bot_permission', ?, ?, 'in_force', ?, ?, ?)`,
    ).run([
      ...[o.newId(), key, JSON.stringify(value), o.deviceId],
      ...[o.signed === null ? null : JSON.stringify(o.signed), o.at],
    ]);
    if (o.signed !== null) noteSigned(t, { kind: 'bot_permission', key, value }, o.signed.body);
  }
}
/** Takes one item of a bot out of force. */
export const dropItem = (t: Tx, key: string): void => {
  t.prepare("DELETE FROM policy_items WHERE kind = 'bot_permission' AND key = ?").run([key]);
};
/** Takes everything out of force that the owner signed for a bot. A slug has no character that LIKE knows. */
export const dropBotItems = (t: Tx, slug: string): void => {
  t.prepare("DELETE FROM policy_items WHERE kind = 'bot_permission' AND key LIKE ? || '.%'").run([slug]);
};
