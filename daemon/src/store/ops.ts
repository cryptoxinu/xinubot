import { ROUTES, type Json, type RouteId } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { type Open, cleaned, fail, json, num, text } from './tx.ts';

export interface ClientOp {
  deviceId: string;
  clientOpId: string;
  route: RouteId;
  bodyDigest: string;
  /** The digest without the body, for a request that held a value of the vault. */
  blindDigest?: string;
}
export interface OpAnswer {
  status: number;
  response: Json;
  /** The body held a value of the vault. A digest of it could be tried against guesses, so none is kept. */
  blind?: boolean;
}
export interface TransientOp {
  status: string;
  accountId?: string;
  generation?: number;
}

const FIND = 'SELECT * FROM client_ops WHERE device_id = ? AND client_op_id = ?';

/** The stored answer of an operation that was accepted before; null when it is new. */
export function findOp(db: SqlDriver, op: ClientOp): OpAnswer | null {
  if (ROUTES[op.route].transient) fail('invalid_argument', 'a transient route keeps no answer');
  const row = db.prepare(FIND).get([op.deviceId, op.clientOpId]);
  if (row === undefined) return null;
  const digest = row['body_digest'];
  // No digest at all: a value was found in that request later (`forgetBody`), so it is known by its id alone.
  const isSame = digest === null || digest === op.bodyDigest || digest === op.blindDigest;
  if (row['route'] !== op.route || !isSame) {
    fail('conflict', 'this operation id was used for another request');
  }
  return { status: Number(text(row, 'status')), response: json(row, 'response') };
}

export function storeOp(o: Open, op: ClientOp, answer: OpAnswer): OpAnswer {
  // It goes back to the device that asked, and names no conversation.
  const response = cleaned(o, answer.response, { thread: null });
  const digest = answer.blind === true ? op.blindDigest : op.bodyDigest;
  if (digest === undefined) fail('invalid_argument', 'this operation has no digest without its body');
  o.db
    .prepare(
      'INSERT INTO client_ops (device_id, client_op_id, route, body_digest, status, response, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run([
      ...[op.deviceId, op.clientOpId, op.route, digest],
      ...[String(answer.status), JSON.stringify(response), o.clock.now()],
    ]);
  return { status: answer.status, response };
}

/** Takes a transient operation, or gives the present state of one that was taken before (SEC-171). */
export function claimOp(o: Open, op: Omit<ClientOp, 'bodyDigest'>): { claimed: boolean; op: TransientOp } {
  if (!ROUTES[op.route].transient) fail('invalid_argument', 'only a transient route is claimed');
  const row = o.db.prepare(FIND).get([op.deviceId, op.clientOpId]);
  if (row !== undefined) {
    // Of its body nothing is kept, not even a digest. Which address it was for is no secret, and one operation has one.
    const { body_digest: address } = row;
    const isSame = address === null || op.blindDigest === undefined || address === op.blindDigest;
    if (row['route'] !== op.route || !isSame)
      fail('conflict', 'this operation id was used for another request');
    return {
      claimed: false,
      op: {
        status: text(row, 'status'),
        ...(row['account_id'] === null ? {} : { accountId: text(row, 'account_id') }),
        ...(row['generation'] === null ? {} : { generation: num(row, 'generation') }),
      },
    };
  }
  o.db
    .prepare(
      'INSERT INTO client_ops (device_id, client_op_id, route, body_digest, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run([op.deviceId, op.clientOpId, op.route, op.blindDigest ?? null, 'claimed', o.clock.now()]);
  return { claimed: true, op: { status: 'claimed' } };
}

export function setOp(o: Open, op: Omit<ClientOp, 'bodyDigest'>, patch: Partial<TransientOp>): void {
  if (!ROUTES[op.route].transient) fail('invalid_argument', 'only a transient route has a state to set');
  // A state is one of the caller's own words. Anything longer could carry what this table must never hold.
  if (patch.status !== undefined && !/^[a-z_]{1,40}$/.test(patch.status))
    fail('invalid_argument', 'not a state');
  if (patch.accountId !== undefined && !/^acc_[0-9A-Z]{26}$/.test(patch.accountId))
    fail('invalid_argument', 'not the id of an account');
  const done = o.db
    .prepare(
      'UPDATE client_ops SET status = ifnull(?, status), account_id = ifnull(?, account_id), generation = ifnull(?, generation) WHERE device_id = ? AND client_op_id = ? AND route = ?',
    )
    .run([
      ...[patch.status ?? null, patch.accountId ?? null, patch.generation ?? null],
      ...[op.deviceId, op.clientOpId, op.route],
    ]);
  if (done.changes === 0) fail('not_found', 'no such operation');
}
