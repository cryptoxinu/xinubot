import { keyIdOf } from '@xinu/proto/keys';
import type { SqlDriver } from '../store/driver.ts';

/**
 * What the copy of a try-out loses before anything starts on it: whatever opens a door, or could open one, somewhere else
 * (R-569, the third wall). A table with such a column that is not here fails `try.stripped`.
 */
export const GOES: Readonly<Record<string, { why: string; blob?: string }>> = {
  push_tokens: { why: 'the addresses to which notices go' },
  pushes: { why: 'notices that are on their way' },
  approval_keys: { why: 'nobody signs in a try-out, so nothing can be approved there' },
  approvals: { why: 'what the owner has signed for the real bots' },
  leases: { why: 'what the real daemon holds' },
  vault_files: { why: 'what is in the vault' },
  vault_kept: { why: 'what is in the vault' },
  vault_takes: { why: 'what is in the vault' },
  vault_versions: { why: 'what is in the vault, sealed', blob: 'blob' },
  vault_items: { why: 'what is in the vault' },
  cache: { why: 'fetched again, and here nothing is', blob: 'blob' },
  cursors: { why: 'places in the streams of accounts that are signed out here' },
  kept_files: { why: 'earlier versions of files that are not in the copy', blob: 'old_blob' },
  doc_edits: { why: 'changes of files that are not in the copy', blob: 'earlier' },
};
/** Of `meta`: what this Mac has on its way, and by which it is known elsewhere. */
const META = ['host_calls', 'ledger_synced', 'former_identity_keys', 'update_offer', 'update_night'];

/** `devicePub`: the key by which the real daemon speaks to the try-out for each device of the owner. */
export function strip(db: SqlDriver, o: { devicePub: string }): void {
  // What is taken out is written over, and not only forgotten.
  db.exec('PRAGMA secure_delete = ON');
  db.exec('PRAGMA foreign_keys = OFF');
  db.transaction(() => {
    for (const [table, { blob }] of Object.entries(GOES)) {
      if (blob !== undefined)
        db.prepare(
          `UPDATE blobs SET refs = max(0, refs - (SELECT count(*) FROM ${table} WHERE ${blob} = blobs.sha256))
           WHERE sha256 IN (SELECT ${blob} FROM ${table})`,
        ).run();
      db.prepare(`DELETE FROM ${table}`).run();
    }
    db.prepare('DELETE FROM blobs WHERE refs = 0').run();
    db.prepare('DELETE FROM meta WHERE key IN (SELECT value FROM json_each(?))').run([JSON.stringify(META)]);
    db.prepare('UPDATE devices SET sign_pub = ?, sign_key_id = ?, link_pub = NULL, host_tag = NULL').run([
      o.devicePub,
      keyIdOf(o.devicePub),
    ]);
    db.prepare(
      `UPDATE accounts SET generation = generation + 1, identity_key = NULL,
         state = CASE state WHEN 'ok' THEN 'needs_sign_in' ELSE state END`,
    ).run();
  });
  db.exec('VACUUM');
}
