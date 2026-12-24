import { purgeRows } from '../audit/purge.ts';
import { othersFirst } from '../clock.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Night, letGo } from './night.ts';

const SLICE = 200;

/** Calls `slice` in one transaction after another until it says that nothing is left. */
async function inSlices(n: Night, slice: (t: Tx) => boolean): Promise<void> {
  while (!n.stopping() && n.store().tx(slice)) await othersFirst();
}

/** What the policy noted of each decision, for whoever looks into one. The oldest rows come first. */
export const expirePolicyLog = (n: Night): Promise<void> =>
  inSlices(n, (t) => {
    const { changes } = t
      .prepare(
        `DELETE FROM policy_log WHERE rowid IN (SELECT rowid FROM policy_log ORDER BY rowid LIMIT ${SLICE}) AND at < ?`,
      )
      .run([n.before]);
    return changes === SLICE;
  });

/**
 * Leaves the chain, its times and its digests of what runs did, and takes the bodies. What the owner did about the
 * installation, its grants and its devices stays whole. The list is the one of the index `audit_log_of_runs`.
 */
export async function expireAudit(n: Night): Promise<void> {
  let after = 0;
  while (!n.stopping()) {
    const rows = n.store().readTx((r) =>
      r
        .prepare(
          `SELECT a.n, a.at, ifnull(r.ended_at < ?2, 0) AS due FROM audit_log a
           LEFT JOIN actions x ON x.id = json_extract(a.body, '$.actionId')
           LEFT JOIN runs r ON r.id = ifnull(json_extract(a.body, '$.runId'), x.run_id)
           WHERE a.n > ?1 AND a.salt <> '' AND a.kind IN (
             'decision', 'approval', 'dispatch', 'receipt', 'resolve', 'undo', 'send.reported', 'search')
           ORDER BY a.n LIMIT ${SLICE}`,
        )
        .all([after, n.before]),
    );
    const old = (row: Row): boolean => Number(row['at']) < n.before;
    const due = rows.flatMap((row) => (old(row) && row['due'] === 1 ? [Number(row['n'])] : []));
    if (due.length > 0) n.store().tx((t) => purgeRows(t, due, 'expired'));
    if (rows.length < SLICE || !rows.every(old)) return;
    after = Number(rows.at(-1)?.['n']);
    await othersFirst();
  }
}

/** A session with its fixed texts and its digest, once a later one has carried the conversation on for as long. */
export const expireSessions = (n: Night): Promise<void> =>
  inSlices(n, (t) => {
    const gone = t
      .prepare(
        `SELECT o.id, o.prefix_blob, o.observation_blob FROM sessions o
         WHERE EXISTS (
             SELECT 1 FROM sessions l WHERE l.thread_id = o.thread_id AND l.session_no > o.session_no AND l.started_at < ?
               AND EXISTS (SELECT 1 FROM steps x WHERE x.session_id = l.id))
           AND NOT EXISTS (
             SELECT 1 FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.session_id = o.id AND r.detail_gone_at IS NULL)
         LIMIT 50`,
      )
      .all([n.before]);
    for (const row of gone) {
      const id = String(row['id']);
      // The mark that stood for its steps.
      const marks = t.prepare('DELETE FROM steps WHERE session_id = ? RETURNING result_blob').all([id]);
      t.prepare('DELETE FROM sessions WHERE id = ?').run([id]);
      for (const file of [row['prefix_blob'], row['observation_blob'], ...marks.map((m) => m['result_blob'])])
        if (typeof file === 'string') letGo(t, n.blobs(), file);
    }
    return gone.length === 50;
  });
