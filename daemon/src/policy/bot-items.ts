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
    const kept = o.signed === null ? null : noteSigned(t, { kind: 'bot_permission', key, value }, o.signed);
    t.prepare(
      "DELETE FROM policy_items WHERE kind = 'bot_permission' AND key = ? AND state = 'in_force'",
    ).run([key]);
    t.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
       VALUES (?, 'bot_permission', ?, ?, 'in_force', ?, ?, ?)`,
    ).run([
      ...[o.newId(), key, JSON.stringify(value), o.deviceId],
      ...[kept === null ? null : JSON.stringify(kept), o.at],
    ]);
  }
}
