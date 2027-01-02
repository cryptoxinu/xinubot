import { type Reader, meta } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { handleOf } from './case.ts';
import type { ContactsSent, Correspondents } from './types.ts';

/** How far back the Sent folder is read, and for how many addresses (contracts, section 11). */
const IMPORT_MS = 366 * 24 * 60 * 60_000;
export const MAX_IMPORTED = 2_000;

/** Whether the owner has written there, by one of the three proofs, at the account as it is connected now. */
export function isKnown(r: Reader, account: string, handle: string): boolean {
  const row = r
    .prepare(
      `SELECT 1 AS n FROM contacts_sent c JOIN accounts a ON a.id = c.account_id AND a.binding = c.binding
       WHERE c.account_id = ? AND c.handle = ?
         AND coalesce(c.sent_import_at, c.owner_send_at, c.owner_confirmed_at) IS NOT NULL`,
    )
    .get([account, handleOf(handle)]);
  return row !== undefined;
}

/** Whether the owner's word is all that says so, which they can take back. */
export function isOnTheirWord(r: Reader, account: string, handle: string): boolean {
  const row = r
    .prepare(
      `SELECT 1 AS n FROM contacts_sent c JOIN accounts a ON a.id = c.account_id AND a.binding = c.binding
       WHERE c.account_id = ? AND c.handle = ? AND c.owner_confirmed_at IS NOT NULL
         AND coalesce(c.sent_import_at, c.owner_send_at) IS NULL`,
    )
    .get([account, handleOf(handle)]);
  return row !== undefined;
}

/** The one of these addresses that the owner wrote to last, by the same proofs. Null when none of them is known. */
export function writtenLast(r: Reader, account: string, handles: readonly string[]): string | null {
  const row = r
    .prepare(
      `SELECT h.value AS handle FROM json_each(?) h
       JOIN contacts_sent c ON c.handle = h.value
       JOIN accounts a ON a.id = c.account_id AND a.binding = c.binding
       WHERE c.account_id = ? AND coalesce(c.sent_import_at, c.owner_send_at, c.owner_confirmed_at) IS NOT NULL
       ORDER BY max(ifnull(c.sent_import_at, 0), ifnull(c.owner_send_at, 0), ifnull(c.owner_confirmed_at, 0)) DESC
       LIMIT 1`,
    )
    .get([JSON.stringify(handles.map(handleOf)), account]);
  return handles.find((h) => handleOf(h) === row?.['handle']) ?? null;
}

/** True when the owner never wrote there, unless that address wrote in the thread that this answers (R-024). */
export function isFirstContact(
  r: Reader,
  account: string,
  handle: string,
  repliedTo: readonly string[],
): boolean {
  const given = handleOf(handle);
  if (repliedTo.some((h) => handleOf(h) === given)) return false;
  return !isKnown(r, account, given);
}

type Proof = 'sent_import_at' | 'owner_send_at' | 'owner_confirmed_at' | 'bot_send_at';
/** Adds one proof and leaves the others as they are. */
function prove(t: Tx, proof: Proof, account: string, handle: string, at: number): void {
  t.prepare(
    `INSERT INTO contacts_sent
       (account_id, binding, handle, ${proof}, first_confirmed_at, last_confirmed_at, count, created_at)
     SELECT id, binding, :handle, :at, :at, :at, 1, :at FROM accounts WHERE id = :account
     ON CONFLICT (account_id, binding, handle) DO UPDATE SET count = count + 1,
       ${proof} = max(ifnull(${proof}, 0), :at),
       first_confirmed_at = min(first_confirmed_at, :at), last_confirmed_at = max(last_confirmed_at, :at)`,
  ).run({ account, handle: handleOf(handle), at });
}

const importedKey = (r: Reader, account: string): string => {
  const row = r.prepare('SELECT binding FROM accounts WHERE id = ?').get([account]);
  return `sent_imported:${account}:${String(row?.['binding'] ?? '')}`;
};
/** Whether the Sent folder of this account was read once, as it is connected now. */
export const isImported = (r: Reader, account: string): boolean => meta(r, importedKey(r, account)) !== null;

/** Whom the owner has written to. A row by itself says nothing: only the proof in it does. */
export class StoredCorrespondents implements ContactsSent, Correspondents {
  readonly #store: () => Store;
  readonly #clock: Clock;

  constructor(store: () => Store, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  isFirstContact(account: string, handle: string, repliedTo: string[]): boolean {
    return this.#store().readTx((r) => isFirstContact(r, account, handle, repliedTo));
  }

  known(account: string, binding: number, handle: string): boolean {
    return this.#store().readTx((r) => {
      const now = r
        .prepare('SELECT 1 AS n FROM accounts WHERE id = ? AND binding = ?')
        .get([account, binding]);
      return now !== undefined && isKnown(r, account, handle);
    });
  }

  record(t: Tx, account: string, handle: string, at: number, by: 'owner' | 'bot' = 'bot'): void {
    prove(t, by === 'owner' ? 'owner_send_at' : 'bot_send_at', account, handle, at);
  }

  confirm(t: Tx, account: string, handle: string): void {
    prove(t, 'owner_confirmed_at', account, handle, this.#clock.now());
  }

  unconfirm(t: Tx, account: string, handle: string): void {
    t.prepare('UPDATE contacts_sent SET owner_confirmed_at = NULL WHERE account_id = ? AND handle = ?').run([
      account,
      handleOf(handle),
    ]);
  }

  importSent(t: Tx, account: string, rows: { handle: string; at: number; byBot: boolean }[]): void {
    const now = this.#clock.now();
    const newest = new Map<string, number>();
    for (const { handle, at, byBot } of rows) {
      if (byBot || at > now || at < now - IMPORT_MS) continue;
      const plain = handleOf(handle);
      newest.set(plain, Math.max(newest.get(plain) ?? 0, at));
    }
    const first = [...newest].sort((a, b) => b[1] - a[1]).slice(0, MAX_IMPORTED);
    for (const [handle, at] of first) prove(t, 'sent_import_at', account, handle, at);
    t.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING').run([
      importedKey(t, account),
      String(now),
      now,
    ]);
  }

  purge(t: Tx, account: string, handle: string): void {
    t.prepare('DELETE FROM contacts_sent WHERE account_id = ? AND handle = ?').run([
      account,
      handleOf(handle),
    ]);
  }
}
