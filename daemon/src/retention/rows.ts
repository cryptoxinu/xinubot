import { purgeRows } from '../audit/purge.ts';
import { othersFirst } from '../clock.ts';
import type { Row } from '../store/index.ts';
import { letGoIn } from '../store/purge.ts';
import { type Night, agedBefore } from './night.ts';
import { held } from './runs.ts';

const SLICE = 200;
const SESSIONS = 50;

/**
 * Whether the rows after this slice can still be old. They stand in the order in which they were written, so behind one
 * that is young all are; a row from a time that is still to come was written by a clock that was ahead, and says nothing.
 */
const goesOn = (n: Night, slice: readonly Row[]): boolean =>
  slice.length === SLICE && !slice.some((r) => Number(r['at']) >= n.before && Number(r['at']) <= n.now);

/** What the policy noted of each decision, for whoever looks into one. The oldest rows come first. */
export async function expirePolicyLog(n: Night): Promise<void> {
  let after = 0;
  while (!n.stopping()) {
    const rows = n.store().tx((t) => {
      const slice = t
        .prepare(`SELECT rowid AS n, at FROM policy_log WHERE rowid > ? ORDER BY rowid LIMIT ${SLICE}`)
        .all([after]);
      const last = slice.at(-1)?.['n'];
      if (last !== undefined)
        t.prepare('DELETE FROM policy_log WHERE rowid > ? AND rowid <= ? AND at < ?').run([
          after,
          last,
          n.before,
        ]);
      return slice;
    });
    if (!goesOn(n, rows)) return;
    after = Number(rows.at(-1)?.['n']);
    await othersFirst();
  }
}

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
    if (!goesOn(n, rows)) return;
    after = Number(rows.at(-1)?.['n']);
    await othersFirst();
  }
}

const PLAN_DAYS = 90;
/** With what a task was run (L89a). That it ran stays, as the owner is told how often it was used. */
export function expirePlans(n: Night): void {
  n.store().tx((t) =>
    t
      .prepare(
        `UPDATE task_runs SET plan = '{}' WHERE plan <> '{}' AND created_at < ?
           AND run_id IN (SELECT id FROM runs WHERE ended_at IS NOT NULL)`,
      )
      .run([agedBefore(n, PLAN_DAYS)]),
  );
}

/** A session with its fixed texts and its digest, once a later one has carried the conversation on for as long. */
export async function expireSessions(n: Night): Promise<void> {
  while (!n.stopping()) {
    const due = n.store().readTx((r) =>
      r
        .prepare(
          `SELECT o.id, o.observation_blob FROM sessions o
           WHERE EXISTS (
               SELECT 1 FROM sessions l WHERE l.thread_id = o.thread_id AND l.session_no > o.session_no AND l.started_at < ?
                 AND EXISTS (SELECT 1 FROM steps x WHERE x.session_id = l.id))
             AND NOT EXISTS (
               SELECT 1 FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.session_id = o.id AND r.detail_gone_at IS NULL)
           LIMIT ${SESSIONS}`,
        )
        .all([n.before]),
    );
    const gone = await Promise.all(due.map(async (o) => ({ o, files: await openingOf(n, o) })));
    n.store().tx((t) => {
      for (const { o, files } of gone) {
        const id = String(o['id']);
        // The mark that stood for its steps.
        const marks = t.prepare('DELETE FROM steps WHERE session_id = ? RETURNING result_blob').all([id]);
        const [was] = t
          .prepare('DELETE FROM sessions WHERE id = ? RETURNING prefix_blob, observation_blob')
          .all([id]);
        // A purge may have taken it meanwhile, and what it held.
        const isSame = was?.['observation_blob'] === o['observation_blob'];
        for (const file of [
          was?.['prefix_blob'],
          ...(isSame ? files : []),
          ...marks.map((m) => m['result_blob']),
        ])
          if (typeof file === 'string') letGoIn(t, file);
      }
    });
    if (due.length < SESSIONS) return;
    await othersFirst();
  }
}

/** One that is damaged goes as well, and what it held stays: nobody can say any more what that was. */
async function openingOf(n: Night, session: Row): Promise<string[]> {
  const blob = session['observation_blob'];
  try {
    return await held(n, blob);
  } catch (e) {
    n.log().error('retention.session', e, { session: String(session['id']) });
    return typeof blob === 'string' ? [blob] : [];
  }
}
