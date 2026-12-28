import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** The row of `owner_state`: every device of the owner has it, also with no network. */
const KEY = 'noticing';

/** One switch for all that looks by itself. Without a word of the owner it is on. */
export const isNoticing = (r: Reader): boolean => {
  const row = r.prepare("SELECT value ->> 'on' AS is_on FROM owner_state WHERE key = ?").get([KEY]);
  return row === undefined || row['is_on'] !== 0;
};
export const setNoticing = (t: Tx, on: boolean, deviceId: string): void =>
  void t.putState({ key: KEY, deviceId, value: { on } });
