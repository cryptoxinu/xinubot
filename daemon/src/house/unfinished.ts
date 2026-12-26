import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** `add`: a device. `remove`: a device or a link. `forget`: the whole house. */
export type Doing = 'add' | 'remove' | 'forget';
export interface Unfinished {
  id: number;
  kind: Doing;
  ref: string | null;
}
/** Of a forgetting: the rows of the house have gone already, and what the program keeps has not. */
export const KEYS = 'keys';

/**
 * What was asked of the program and is not known to have ended. It is written before the program hears of it: after a stop
 * at any point the rows here, the program and its keys can then be brought to agree again (R-634).
 */
export function begin(t: Tx, kind: Doing, now: number, ref: string | null = null): number {
  const same = readUnfinished(t).find((d) => d.kind === kind && kind !== 'add' && d.ref === ref);
  if (same !== undefined) return same.id;
  const row = t
    .prepare('INSERT INTO house_doing (kind, ref, created_at) VALUES (?, ?, ?) RETURNING id')
    .get([kind, ref, now]);
  return Number(row?.['id']);
}
export const finish = (t: Tx, id: number): void =>
  void t.prepare('DELETE FROM house_doing WHERE id = ?').run([id]);

export const readUnfinished = (r: Reader): Unfinished[] =>
  r
    .prepare('SELECT id, kind, ref FROM house_doing ORDER BY id')
    .all([])
    .map((row) => ({
      ...{ id: Number(row['id']), kind: row['kind'] as Doing },
      ref: row['ref'] === null ? null : String(row['ref']),
    }));
