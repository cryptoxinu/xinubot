import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/**
 * The keys of the settings of one thing: of the thing itself, and of everything whose key goes on behind it with `:`.
 * What they say is read with `findItem`, which looks at the signature.
 */
export const settingKeysOf = (r: Reader, thing: string): string[] =>
  r
    .prepare(
      `SELECT DISTINCT key FROM policy_items WHERE kind = 'thing_setting' AND (key = ? OR substr(key, 1, ?) = ?)
       ORDER BY key`,
    )
    .all([thing, thing.length + 1, `${thing}:`])
    .map((x) => String(x['key']));
/**
 * For the part of Xinu Bot that owns these keys, when what they speak of is gone or is kept elsewhere: it never asks
 * less because of it, since without a setting such a thing is as it was before the owner signed.
 */
export function dropSettings(t: Tx, keys: readonly string[]): void {
  const drop = t.prepare("DELETE FROM policy_items WHERE kind = 'thing_setting' AND key = ?");
  for (const key of keys) drop.run([key]);
}
