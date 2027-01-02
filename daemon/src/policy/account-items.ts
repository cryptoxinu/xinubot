import type { Tx } from '../store/index.ts';

/**
 * A signed end of a pause has done its work once the row of the account says so. An item that stayed would say "not
 * paused" of an account that is paused again.
 */
export function dropPauseItem(t: Tx, key: string): void {
  t.prepare("DELETE FROM policy_items WHERE kind = 'thing_setting' AND key = ?").run([key]);
}
