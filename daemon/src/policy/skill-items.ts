import type { Json } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { noteRule } from './rule-log.ts';
import { type KeptSignature, noteSigned } from './signed-items.ts';

/**
 * Puts the setting of a skill in force that stood on the card of a proposal which the owner has signed. Whether it did
 * is read from the signed text each time the setting is used (`signed-items.ts`).
 */
export function putSkillSetting(
  t: Tx,
  item: { key: string; value: Json },
  o: { id: string; at: number; deviceId: string; signed: KeptSignature },
): void {
  noteRule(t, {
    ...{ kind: 'thing_setting', key: item.key, after: item.value, deviceId: o.deviceId, at: o.at },
    loosens: true,
  });
  const kept = noteSigned(t, { kind: 'thing_setting', ...item }, o.signed);
  t.prepare("DELETE FROM policy_items WHERE kind = 'thing_setting' AND key = ? AND state = 'in_force'").run([
    item.key,
  ]);
  t.prepare(
    `INSERT INTO policy_items (id, kind, key, value, state, confirmed_by, signature, created_at)
     VALUES (?, 'thing_setting', ?, ?, 'in_force', ?, ?, ?)`,
  ).run([o.id, item.key, JSON.stringify(item.value), o.deviceId, JSON.stringify(kept), o.at]);
}
