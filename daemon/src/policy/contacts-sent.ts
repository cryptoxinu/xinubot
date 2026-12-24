import type { Reader } from '../engine/rows.ts';
import type { Store, Tx } from '../store/index.ts';
import { handleOf } from './case.ts';
import type { ContactsSent } from './types.ts';

/** True when nothing was ever sent there, unless that address wrote in the thread that this answers (R-024). */
export function isFirstContact(
  r: Reader,
  account: string,
  handle: string,
  repliedTo: readonly string[],
): boolean {
  const given = handleOf(handle);
  if (repliedTo.some((h) => handleOf(h) === given)) return false;
  const row = r
    .prepare('SELECT 1 AS n FROM contacts_sent WHERE account_id = ? AND handle = ?')
    .get([account, given]);
  return row === undefined;
}

/** Whom the owner has written to. Nothing but a send that was confirmed or reported makes a row. */
export class StoredContactsSent implements ContactsSent {
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }

  isFirstContact(account: string, handle: string, repliedTo: string[]): boolean {
    return this.#store().readTx((r) => isFirstContact(r, account, handle, repliedTo));
  }

  record(t: Tx, account: string, handle: string, at: number): void {
    t.prepare(
      `INSERT INTO contacts_sent (account_id, handle, first_confirmed_at, last_confirmed_at, count, created_at)
       VALUES (:account, :handle, :at, :at, 1, :at)
       ON CONFLICT (account_id, handle) DO UPDATE SET count = count + 1,
         first_confirmed_at = min(first_confirmed_at, :at), last_confirmed_at = max(last_confirmed_at, :at)`,
    ).run({ account, handle: handleOf(handle), at });
  }

  purge(t: Tx, account: string, handle: string): void {
    t.prepare('DELETE FROM contacts_sent WHERE account_id = ? AND handle = ?').run([
      account,
      handleOf(handle),
    ]);
  }
}
