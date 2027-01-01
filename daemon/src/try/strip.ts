import { randomBytes } from 'node:crypto';
import { type CopyFacts, readFacts } from '../backup/snapshot.ts';
import { withoutHealth } from '../backup/without-health.ts';
import { HELD_BY } from '../engine/rows.ts';
import type { SqlDriver } from '../store/driver.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { TRY_WANTED, forgottenIn } from './wanted.ts';

/**
 * What the copy of a try-out loses before anything starts on it: whatever opens a door, or could open one, somewhere else
 * (R-569, the third wall). A table with such a column that is not here fails `try.stripped`.
 */
export const GOES: Readonly<Record<string, { why: string; blob?: string }>> = {
  unlock_sessions: { why: 'an opening of the real app belongs to that installation alone' },
  push_tokens: { why: 'the addresses to which notices go' },
  pushes: { why: 'notices that are on their way' },
  alarms: { why: 'alarms the real daemon has set on a phone, for which the usual reminder is left out' },
  approvals: { why: 'what the owner has signed for the real bots' },
  leases: { why: 'what the real daemon holds' },
  mac_holds: { why: 'who held the real Mac of the bots' },
  desk_jobs: { why: 'programs and pending retries belong to the real guest alone' },
  desk_projects: { why: 'the folders and their network permissions stay in the real guest' },
  vault_files: { why: 'what is in the vault' },
  vault_kept: { why: 'what is in the vault' },
  vault_takes: { why: 'what is in the vault' },
  vault_uses: { why: 'what the real bots have used out of the vault' },
  purchases: { why: 'what the real bots have paid with a card of the owner’s' },
  vault_versions: { why: 'what is in the vault, sealed', blob: 'blob' },
  vault_items: { why: 'what is in the vault' },
  vault_keys: { why: 'what opens the vault, sealed for each device' },
  vault_asks: { why: 'who waits to be let into the vault' },
  cache: { why: 'fetched again, and here nothing is', blob: 'blob' },
  sign_ins: { why: 'sign-ins under way at the real daemon' },
  // A leave would let the try-out draw on the real plan the owner signed for, spending its turns; its day-count is that
  // plan's accounting at the real daemon. Both open a door somewhere else, so neither goes into a try-out (R-569).
  plan_leaves: { why: 'the owner’s signed leave to draw on the real plan' },
  plan_turns: { why: 'the real plan’s day-count against a leave' },
  exports: { why: 'files of the real daemon, and who may open them' },
  calls: { why: 'the sheets and calls of the real line, with what the owner signed' },
  call_sheets: { why: 'the phone service of the real line, with what the owner signed for it' },
  call_ins: { why: 'who has called the real line' },
  call_talks: { why: 'calls of the real line' },
  call_lines: { why: 'what was said in calls of the real line' },
  call_lines_now: { why: 'what is said in a call of the real line now' },
  call_promises: { why: 'what was promised on the real line, with what it takes to undo it' },
  call_callbacks: { why: 'where the owner is reached by phone, and a code that is on its way' },
  house_doing: { why: 'what the program of the real house has not answered yet' },
  house_waiting: { why: 'orders for a house elsewhere, whose Mac calls the real daemon alone' },
  house_whereabouts: { why: 'in which house a phone is, which it tells the real daemon alone' },
  house_presence: { why: 'who is at home, which the phones tell the real daemon alone' },
  host_state: { why: 'how this Mac is and what it was asked, which a try-out does not hear' },
  cursors: { why: 'places in the streams of accounts that are signed out here' },
  kept_files: { why: 'earlier versions of files that are not in the copy', blob: 'old_blob' },
  folders: { why: 'folders of the owner, which are not in the copy' },
  extensions: { why: 'plug-ins, whose files are not in the copy, and nothing here installs one' },
  import_parts: { why: 'what an import under way has said so far. It goes on at the real daemon alone' },
  online_reads: { why: 'what a talk has read at accounts that are signed out here, for a change there' },
  doc_edits: { why: 'changes of files that are not in the copy', blob: 'earlier' },
};
/**
 * Of `meta`: what this Mac has on its way, and by which it is known elsewhere. The ledger stays where it is, and one that
 * is not there is taken for lost while its numbers stand here.
 */
const META = [
  ...['host_calls', 'former_identity_keys', 'update_offer', 'update_night', 'update_state'],
  ...['ledger_synced', 'ledger_n', 'ledger_last', 'ledger_switches', 'ledger_let_on'],
  // A try-out has no pause of its own: only a signature of the owner ends one, and none goes in.
  'expected_back_at',
  // Where the owner is, their phone says to the real bots alone.
  'owner_place',
  TRY_WANTED,
];

/** The keys of the devices are nobody's afterwards. `speaksAs` puts the one of a start in their place. */
export function strip(db: SqlDriver): void {
  // What is taken out is written over, and not only forgotten.
  db.exec('PRAGMA secure_delete = ON');
  // Before the files are listed, so that none with such a number is cloned.
  withoutHealth(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.transaction(() => {
    // Here a row may go that is never deleted elsewhere. What forbids it stands there again afterwards.
    const guards = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (SELECT value FROM json_each(?))",
      )
      .all([JSON.stringify(Object.keys(GOES))]);
    for (const { name } of guards) db.exec(`DROP TRIGGER ${String(name)}`);
    for (const [table, { blob }] of Object.entries(GOES)) {
      if (blob !== undefined)
        db.prepare(
          `UPDATE blobs SET refs = max(0, refs - (SELECT count(*) FROM ${table} WHERE ${blob} = blobs.sha256))
           WHERE sha256 IN (SELECT ${blob} FROM ${table})`,
        ).run();
      db.prepare(`DELETE FROM ${table}`).run();
    }
    for (const { sql } of guards) db.exec(String(sql));
    db.prepare('DELETE FROM blobs WHERE refs = 0').run();
    db.prepare('DELETE FROM meta WHERE key IN (SELECT value FROM json_each(?))').run([JSON.stringify(META)]);
    db.prepare('DELETE FROM meta WHERE key GLOB ?').run([`${HELD_BY}*`]);
    db.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run();
    // What the real bots are doing now is theirs. Here it would be done, and paid, a second time.
    db.prepare(
      `UPDATE runs SET state = 'cancelled', state_reason = 'try_out', needs = NULL, wait_ref = NULL,
         wait_until = NULL, lease_owner = NULL, lease_until = NULL, ended_at = created_at
       WHERE state IN ('queued', 'running', 'needs_owner')`,
    ).run();
    // So none of it keeps money back from what is said here. Nobody would ever let go of such a claim.
    db.prepare('UPDATE run_legs SET reserved_from = NULL WHERE reserved_from IS NOT NULL').run();
    const nobody = randomBytes(32).toString('hex');
    db.prepare('UPDATE devices SET sign_pub = ?1, sign_key_id = ?1, link_pub = NULL, host_tag = NULL').run([
      nobody,
    ]);
    // The public half stays: by it the try-out knows what the owner has signed already, such as which model may be asked. It
    // signs nothing. How each key came in was for Xinu Host.
    db.prepare('UPDATE approval_keys SET owner = NULL, offer = NULL').run();
    // The one of a model holds no key and says only which one a bot uses. It is asked through the door.
    db.prepare(
      `UPDATE accounts SET generation = generation + 1, identity_key = NULL,
         state = CASE WHEN state = 'ok' AND kind <> 'provider' THEN 'needs_sign_in' ELSE state END`,
    ).run();
  });
  db.exec('VACUUM');
}

export interface Stripped {
  facts: CopyFacts;
  forgotten: number;
}
/** Of a copy that nobody has open. It takes a while, so a thread of its own does it. */
export function stripCopy(database: string): Stripped {
  const db = openDatabase(database, { waitMs: 0 });
  try {
    strip(db);
    db.exec('PRAGMA journal_mode = DELETE');
    return { facts: readFacts(db), forgotten: forgottenIn(db) };
  } finally {
    db.close();
  }
}
