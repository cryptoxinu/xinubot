import type { Tx } from './index.ts';
import { openOf } from './index.ts';

/**
 * A device that pairs again after a restore gets what the revoked rows with its signing key were answered, so that
 * nothing it had sent before is taken twice (L34, rule 31). The newest answer counts.
 */
export function carryOps(t: Tx, deviceId: string): void {
  openOf(t)
    .db.prepare(
      `INSERT OR IGNORE INTO client_ops
         (device_id, client_op_id, route, body_digest, status, response, account_id, generation, created_at)
       SELECT new.id, o.client_op_id, o.route, o.body_digest, o.status, o.response, o.account_id, o.generation,
              o.created_at
       FROM devices new JOIN devices old ON old.sign_pub = new.sign_pub AND old.id <> new.id AND old.state = 'revoked'
         JOIN client_ops o ON o.device_id = old.id
       WHERE new.id = ? ORDER BY old.created_at DESC, old.id DESC`,
    )
    .run([deviceId]);
}

/** What was fetched from the web is fetched again. Each row lets go of its file. */
export function emptyCache(t: Tx): void {
  const { db } = openOf(t);
  db.prepare(
    `UPDATE blobs SET refs = max(0, refs - (SELECT count(*) FROM cache WHERE blob = blobs.sha256))
     WHERE sha256 IN (SELECT blob FROM cache)`,
  ).run();
  db.prepare('DELETE FROM cache').run();
}
