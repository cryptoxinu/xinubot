import type { SignedTextWork, TextTarget, TextWorkOrder } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Reader, epochOf, isPaused, readRun } from '../engine/rows.ts';
import { isLockOn } from '../unlock/settings.ts';

// R-734. The app and Host have their own build switches. There is no setting or environment override.
export const TEXT_WORK: { open: boolean } = { open: false };

export interface Installed {
  signed: SignedTextWork;
  runId: string;
}

/** Looked up again on dispatch and at the handoff. A signature never follows a draft to a different job. */
export function installedText(
  r: Reader,
  runId: string,
  target: TextTarget,
  message: string,
  payload: Uint8Array,
  now: number,
): Installed | null {
  if (!TEXT_WORK.open || !isLockOn(r) || isPaused(r) || target.attachments.length !== 0) return null;
  const run = readRun(r, runId);
  const root = readRun(r, run.rootId);
  const row = r
    .prepare(
      `SELECT x.body, x.key_id, x.signature FROM text_orders x
    JOIN accounts a ON a.id = x.account AND a.binding = x.body ->> '$.binding'
    JOIN devices d ON d.id = x.device_id AND d.state = 'enrolled' AND d.is_owners = 1
    JOIN approval_keys k ON k.key_id = x.key_id AND k.device_id = d.id AND k.state = 'active'
    LEFT JOIN text_work_runs v ON v.run_id = ?1
    LEFT JOIN occurrences fire ON fire.id = ?5 AND fire.run_id = v.run_id
    WHERE x.state = 'active' AND x.message_id = ?2 AND x.account = ?3 AND x.expires_at > ?4
    AND ((x.own_id IS NULL AND x.body ->> '$.workId' = ?1) OR
      (fire.id IS NOT NULL AND x.own_id = v.own_id AND v.revision = x.body ->> '$.revision' AND v.digest = x.body ->> '$.workDigest'))`,
    )
    .get([root.id, message, target.account, now, root.occurrenceId ?? null]);
  if (row === undefined) return null;
  const body = String(row['body']);
  const o = JSON.parse(body) as TextWorkOrder;
  if (
    o.epoch !== epochOf(r) ||
    o.bot !== run.bot ||
    o.space !== run.space ||
    o.issuedAt > now ||
    o.chat !== target.chat ||
    JSON.stringify(o.participants) !== JSON.stringify(target.participants) ||
    (o.scope === 'routine' ? o.workId !== root.automation : root.automation !== undefined) ||
    (o.exactSha256 !== undefined && sha256Hex(payload) !== o.exactSha256)
  )
    return null;
  return {
    runId: root.id,
    signed: { body, keyId: String(row['key_id']), signature: String(row['signature']) },
  };
}
