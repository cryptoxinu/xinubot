import { metaOf, newInstallId, putMeta } from '../backup/claim.ts';
import { tellOnce } from '../backup/health.ts';
import { noteTold } from '../backup/known.ts';
import { endPlanLeavesIn } from '../runtime/plan-leaves.ts';
import { endForRestore } from '../export/rows.ts';
import { nextDue } from '../engine/jobs.ts';
import { EXPECTED_BACK, HELD_BY } from '../engine/rows.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { forget } from '../house/adopting.ts';
import { formerKeys } from '../gateway/meta.ts';
import { forgetComing } from '../installation/unused.ts';
import { forgetBundles } from '../connections/leftover.ts';
import type { Grants } from '../policy/types.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { hearAgain, unheardIn } from '../ledger/clients.ts';
import { afterRestore } from '../link/choice.ts';
import { emptyCache } from '../store/restore.ts';
import { restoreVault } from '../vault/restore.ts';
import { endUndo } from '../tools/files/kept.ts';
import type { AccountNote, Found, Journal } from './journal.ts';
import { endLostReplies } from '../voices/reply-to.ts';
import { endDrafts } from '../voices/restored.ts';
import { type Did, noteRestored, restoresIn, waitFor } from './restored.ts';

export interface CommitParts {
  store: Store;
  clock: Clock;
  audit: AuditSink;
  grants: Pick<Grants, 'suspendAll'>;
  /** L03: ends every run and settles what was in flight, without a look-up. */
  epochChanged: (t: Tx) => { expired: number; unconfirmed: string[] };
  /** The public half of the key that this Mac signs with now. */
  identityPub: string;
}

/**
 * The one transaction of a restore (rule 24): afterwards nothing of what was under way, approved, granted or paired is
 * in force, and nothing starts by itself. It is done once for a journal, whatever happens after it.
 */
export function commitRestore(p: CommitParts, j: Journal, f: Found): void {
  const { store, clock } = p;
  if (store.readTx(restoresIn).some((r) => r.startedAt === j.startedAt && r.set === j.set)) return;
  const at = clock.now();
  const atLeast = Math.max(Math.floor(at / 1000), 1 + Math.max(f.epoch, f.claimEpoch, j.minEpoch));
  store.bumpEpoch('restore', atLeast, (t, epoch) => {
    const zone = ownerZone(t);
    const { expired, unconfirmed } = p.epochChanged(t);
    const grants = ids(
      t,
      "SELECT id FROM grants WHERE state = 'in_force' AND scope = 'standing' ORDER BY id",
    );
    p.grants.suspendAll(t);
    const devices = j.kind === 'restore' ? endDevices(t, at) : [];
    const did: Did = {
      ...{ expired, unconfirmed, grantsSuspended: grants, devicesRevoked: devices.length },
      draftsExpired: endDrafts(t),
      automationsHeld: holdAutomations(t, at, zone),
      accountsToSignIn: j.kind === 'restore' ? endAccounts(t) : settleAccounts(t, j.accounts ?? null, at),
    };
    endLostReplies(t);
    closeCards(t);
    endForRestore(t, at);
    endPlanLeavesIn(t, { by: 'owner', now: at });
    restoreVault(t, j.kind, at);
    // What an automation has saved for its next look is no place in a stream of somebody else.
    t.prepare("DELETE FROM cursors WHERE account_id NOT LIKE 'aut:%'").run();
    t.prepare('DELETE FROM breakers').run();
    emptyCache(t);
    putMeta(t, EXPECTED_BACK, null, at);
    // Whoever held it when the set was made does so no more. It waits for the owner alone.
    t.prepare('DELETE FROM meta WHERE key GLOB ?').run([`${HELD_BY}*`]);
    putMeta(t, `${HELD_BY}owner`, 'restore', at);
    if (j.kind === 'restore') {
      endUndo(t);
      afterRestore(t, at);
      // Whoever keeps a list of installations knows this one by its former id until it has read the new one (L70).
      putMeta(t, 'restored_install', j.former ?? metaOf(t, 'install_id'), at);
      // The set may be of a day before the first word, or of one on which another copy was on its way.
      forgetComing(t, at);
      putMeta(t, 'install_id', newInstallId(), at);
      // Calls to the Xinu Host of the Mac that is gone, and what that Mac had copied.
      putMeta(t, 'host_calls', null, at);
      putMeta(t, 'ledger_synced', null, at);
      const keys = [...new Set([...formerKeys(t), ...f.keys])].filter((k) => k !== p.identityPub);
      putMeta(t, 'former_identity_keys', JSON.stringify(keys), at);
      // Without the ledger only the devices know what was purged after the set was made (S2). One that was made after
      // another restore can itself have waited for some.
      const unheard = unheardIn(t);
      waitFor(t, f.ledgerCopy === 'missing' ? [...devices, ...unheard] : unheard, at);
      hearAgain(t, at);
    }
    const facts = { epoch, setAt: f.setAt, auditN: f.auditHead.n };
    const files = { lost: f.lost.map((l) => l.plain), lostBefore: f.lostBefore };
    noteRestored(t, { kind: j.kind, set: j.set, startedAt: j.startedAt, at, ...facts, ...files }, did);
    p.audit.append(t, {
      kind: 'restore',
      body: { how: j.kind, set: j.set, setAt: f.setAt, from: f.auditHead.n, epoch },
    });
    t.append({ type: 'system.paused', payload: { by: 'restore' } });
    // What a way back changed is said by the update.
    if (j.kind === 'restore') tellOnce(t, 'restore_report', at, at);
    // The owner has read of these before they let the restore go on without them.
    const lacks = [...files.lost, ...files.lostBefore];
    noteTold(t, Object.fromEntries(lacks.map((name) => [name, 'lost' as const])), at);
  });
}

const ids = (r: Reader, sql: string, p: (string | number)[] = []): string[] =>
  r
    .prepare(sql)
    .all(p)
    .map((row) => String(row['id']));

/** No line of the ledger: a device that pairs again brings its signing key along, and one that was revoked never does. */
function endDevices(t: Tx, at: number): string[] {
  const enrolled = ids(t, "SELECT id FROM devices WHERE state = 'enrolled' ORDER BY id");
  t.prepare(
    "UPDATE devices SET state = 'revoked', revoked_at = ?, host_tag = NULL WHERE state = 'enrolled'",
  ).run([at]);
  t.prepare(
    "UPDATE approval_keys SET state = 'retired', retired_at = ?, retired_why = 'revoked' WHERE state <> 'retired'",
  ).run([at]);
  // A restored Mac has a new identity. Its old links can never become local devices.
  for (const { id } of t.prepare('SELECT id FROM house_links WHERE home IS NOT NULL').all([]))
    forget(t, String(id));
  t.prepare('DELETE FROM house_rooms WHERE home IS NOT NULL').run([]);
  t.prepare('DELETE FROM house_doing WHERE home IS NOT NULL').run([]);
  t.prepare('DELETE FROM house_homes').run([]);
  t.prepare('DELETE FROM push_tokens').run();
  return enrolled;
}

function closeCards(t: Tx): void {
  const open = t
    .prepare(
      `SELECT id, kind FROM cards WHERE state = 'open'
         AND kind IN ('approval', 'question', 'screen_help', 'redact_review', 'file_handoff', 'draft', 'sign_in',
           'challenge', 'files', 'secret_form')
       ORDER BY id`,
    )
    .all();
  for (const { id, kind } of open)
    t.updateCard(String(id), { state: kind === 'challenge' ? 'lost' : 'expired' });
}

/** They stay switched on and approved, so that one signature of the owner ends the hold and nothing else. */
function holdAutomations(t: Tx, at: number, zone: string): number {
  t.prepare("UPDATE occurrences SET state = 'skipped' WHERE state IN ('due', 'running')").run();
  // None of them asks for its run any more.
  t.prepare("DELETE FROM cursors WHERE account_id GLOB 'aut:*' AND stream GLOB 'wake:*'").run();
  const jobs = t.prepare('SELECT name, schedule FROM system_jobs').all();
  for (const { name, schedule } of jobs)
    t.prepare('UPDATE system_jobs SET next_due_at = ?, last_run_at = NULL WHERE name = ?').run([
      ...[nextDue(String(schedule), at, zone), String(name)],
    ]);
  t.prepare('UPDATE automations SET next_due_at = NULL').run();
  return t
    .prepare(
      `UPDATE automations SET holds = json_insert(holds, '$[#]', json_object('cause', 'restore', 'since', ?))
       WHERE NOT EXISTS (SELECT 1 FROM json_each(holds) WHERE json_extract(value, '$.cause') = 'restore')`,
    )
    .run([at]).changes;
}

/** The part of a suite comes back with its suite. */
const WHOLE = "json_extract(config, '$.connection.suite') IS NULL";

/** The secrets were on the Mac that is gone. A pause of the owner stays. */
function endAccounts(t: Tx): string[] {
  const those = ids(t, `SELECT id FROM accounts WHERE state <> 'removing' AND ${WHOLE} ORDER BY id`);
  t.prepare(
    `UPDATE accounts SET generation = generation + 1,
       state = CASE state WHEN 'ok' THEN 'needs_sign_in' ELSE state END`,
  ).run();
  return those;
}

/**
 * After a rollback the secrets are as they were a moment ago, and the rows are older. So what L33 noted decides (rule
 * 42), and nothing here ends anything at a service.
 */
function settleAccounts(t: Tx, notes: AccountNote[] | null, at: number): string[] {
  const set = (id: string, path: string, value: string | number): void =>
    void t
      .prepare('UPDATE accounts SET config = json_set(config, ?, json(?)) WHERE id = ?')
      .run([...[path, String(value), id]]);
  const rows = t.prepare('SELECT id, paused, config FROM accounts ORDER BY id').all();
  if (notes === null) {
    for (const { id } of rows) set(String(id), '$.connection.slotsUnknown', 'true');
    return endAccounts(t);
  }
  const noted = new Map(notes.map((n) => [n.id, n]));
  for (const { id: rowId, config } of rows) {
    const id = String(rowId);
    const n = noted.get(id);
    if (n !== undefined) {
      t.prepare(
        `UPDATE accounts SET state = ?, paused = max(paused, ?), binding = ?, generation = ? WHERE id = ?`,
      ).run([...[n.state, n.paused ? 1 : 0, n.binding, n.generation + 1, id]]);
      if (n.inForce !== undefined) set(id, '$.connection.inForce', n.inForce);
      if (n.localOnly === true) set(id, '$.connection.localOnly', 'true');
      continue;
    }
    const { connection } = JSON.parse(String(config)) as { connection?: { suite?: string } };
    const suite = connection?.suite === undefined ? undefined : noted.get(connection.suite);
    // A part that was taken out of a suite that stays: its bundle is that of the suite.
    if (suite !== undefined && suite.state !== 'removing')
      t.prepare('DELETE FROM accounts WHERE id = ?').run([id]);
    else {
      t.prepare("UPDATE accounts SET state = 'removing', generation = generation + 1 WHERE id = ?").run([id]);
      set(id, '$.connection.localOnly', 'true');
    }
  }
  const here = new Set(rows.map((row) => String(row['id'])));
  const since = notes.filter((n) => !here.has(n.id));
  // A part has no bundle of its own: with its suite it goes too, and of one that stays the bundle stays.
  forgetBundles(
    t,
    since.filter((n) => n.suite === undefined).map((n) => n.id),
    at,
  );
  const isNew = new Set(since.map((n) => n.id));
  const mustSignIn = (n: AccountNote): boolean =>
    isNew.has(n.id)
      ? n.state !== 'removing' && (n.suite === undefined || !isNew.has(n.suite))
      : n.state === 'needs_sign_in' && n.suite === undefined;
  return notes.filter(mustSignIn).map((n) => n.id);
}
