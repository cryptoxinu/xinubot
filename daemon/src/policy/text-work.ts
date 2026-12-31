import type { SignedTextWork, TextTarget, TextWorkOrder } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Reader, epochOf, isPaused, readRun } from '../engine/rows.ts';
import type { Copy } from './duplicates.ts';
import type { Case } from './case.ts';
import { XinuError } from '../errors.ts';
import { requiresProof } from './closed-app.ts';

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
  if (!TEXT_WORK.open || !requiresProof(r) || isPaused(r) || target.attachments.length !== 0) return null;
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
    !(o.destinations ?? [o]).some(
      (d) =>
        d.account === target.account &&
        d.binding === o.binding &&
        d.chat === target.chat &&
        JSON.stringify(d.participants) === JSON.stringify(target.participants),
    ) ||
    (o.scope === 'routine' ? o.workId !== root.automation : root.automation !== undefined) ||
    (o.exactSha256 !== undefined && sha256Hex(payload) !== o.exactSha256)
  )
    return null;
  return {
    runId: root.id,
    signed: { body, keyId: String(row['key_id']), signature: String(row['signature']) },
  };
}

/** A setup problem belongs to the routine, not a fresh request for every draft it would make. */
export function scheduledText(
  r: Reader,
  runId: string,
  target: TextTarget,
  now: number,
): TextWorkOrder | null {
  if (!TEXT_WORK.open || !requiresProof(r)) return null;
  const root = readRun(r, readRun(r, runId).rootId);
  if (!root.automation) return null;
  const row = r
    .prepare(
      `SELECT x.body FROM text_work_runs v
    JOIN standing_orders s ON s.own_id=v.own_id AND s.digest=v.digest AND s.revoked_at IS NULL
    LEFT JOIN text_orders x ON x.own_id=v.own_id AND x.revision=v.revision AND x.state='active' AND x.expires_at>?
    WHERE v.run_id=? AND s.only_this -> '$.text' IS NOT NULL`,
    )
    .get([now, root.id]);
  if (!row) return null;
  const order = row['body'] === null ? null : (JSON.parse(String(row['body'])) as TextWorkOrder);
  if (
    !order ||
    !installedText(r, runId, target, order.messageId, new TextEncoder().encode(order.exactText ?? ''), now)
  )
    throw new XinuError(
      'policy_blocked',
      'This scheduled text is outside its active order. Review the setup in Text orders.',
    );
  return order;
}

/** A confirmed text in the same signed plan can be due again. Never discount an
 * uncertain result, a repeat of the same destination in this firing, or an unrelated copy. */
export function scheduledRepeat(c: Case, copy: Copy): boolean {
  if (
    !TEXT_WORK.open ||
    c.send?.channel !== 'text' ||
    copy.state !== 'confirmed' ||
    (copy.rule !== 'dup.recent' && copy.rule !== 'dup.other_target')
  )
    return false;
  const prior = c.t
    .prepare(
      `SELECT a.facts ->> '$.own.message' AS message, a.target ->> '$.chat' AS chat, r.root_id,
       o.id IS NOT NULL AND n.id IS NOT NULL AND (o.id<>n.id OR a.target ->> '$.chat'<>?) AS scheduled
    FROM actions a JOIN runs r ON r.id=a.run_id
    LEFT JOIN text_work_runs old ON old.run_id=r.root_id
    LEFT JOIN text_work_runs current ON current.run_id=? AND current.own_id=old.own_id
      AND current.revision=old.revision AND current.digest=old.digest
    LEFT JOIN occurrences o ON o.run_id=old.run_id LEFT JOIN occurrences n ON n.run_id=current.run_id
    WHERE a.id=? AND a.state='confirmed' AND a.facts ->> '$.own.signedText'=1 AND a.account=?`,
    )
    .get([c.send.chat, c.run.rootId, copy.id, c.send.account]);
  if (!prior) return false;
  const order = installedText(c.t, c.run.id, c.send, String(prior['message']), c.a.payload, c.now);
  if (!order) return false;
  const signed = JSON.parse(order.signed.body) as TextWorkOrder;
  if (signed.scope === 'routine')
    return !c.run.attended && prior['scheduled'] === 1 && signed.exactSha256 !== undefined;
  return (
    copy.rule === 'dup.other_target' &&
    prior['root_id'] === c.run.rootId &&
    c.a.intentId === 'msg:' + signed.messageId &&
    prior['chat'] !== c.send.chat &&
    signed.destinations?.some((d) => d.chat === prior['chat']) === true
  );
}
