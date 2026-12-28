import type { SeriesApprovalBody } from '@xinu/proto';
import { actionDigest } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { type Reader, epochOf, readAction } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';

/** One send of a draft that goes out as several, in their order. */
export interface Member {
  seriesId: string;
  n: number;
  actionId: string;
  draftId: string;
  /** The one yes to all of them, once the owner has given it. */
  approvalId: string | null;
  used: boolean;
}

/** The whole series that this action is a part of, the first one first. Empty: it is a send of its own. */
export const seriesOf = (r: Reader, actionId: string): Member[] =>
  r
    .prepare(
      `SELECT s.* FROM send_series s JOIN send_series mine ON mine.series_id = s.series_id
       WHERE mine.action_id = ? ORDER BY s.n`,
    )
    .all([actionId])
    .map((x) => ({
      ...{ seriesId: String(x['series_id']), n: Number(x['n']), actionId: String(x['action_id']) },
      draftId: String(x['draft_id']),
      approvalId: typeof x['approval_id'] === 'string' ? x['approval_id'] : null,
      used: x['used_at'] !== null,
    }));

export function putSeries(
  t: Tx,
  s: { seriesId: string; draftId: string; actionIds: readonly string[]; at: number },
): void {
  const row = t.prepare(
    'INSERT INTO send_series (series_id, n, action_id, draft_id, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const [n, id] of s.actionIds.entries()) row.run([s.seriesId, n, id, s.draftId, s.at]);
}

const mismatch = (why: string): never => {
  throw new XinuError('approval_mismatch', why);
};

/**
 * Whether the owner's one yes still is for this member: it names exactly the members that there are, in their order and as
 * they are stored, all before this one stand, and none after it has been touched. One that was changed, moved, added or
 * taken out ends the yes for all that have not gone.
 */
export function checkSeries(r: Reader, a: Action, body: SeriesApprovalBody, now: number): Member[] {
  const members = seriesOf(r, a.id);
  if (members.length < 2 || members[0]?.seriesId !== body.seriesId)
    return mismatch('the approval is for another series');
  if (body.members.length !== members.length) return mismatch('the series has other posts since');
  const mine = members.findIndex((m) => m.actionId === a.id);
  for (const [n, m] of members.entries()) {
    const signed = body.members[n];
    const there = readAction(r, m.actionId);
    if (
      signed?.actionId !== there.id ||
      signed.digest !== there.digest ||
      actionDigest(actionContent(there)) !== there.digest
    )
      return mismatch('the series was changed');
    if (n < mine && there.state !== 'confirmed') return mismatch('the one before it does not stand yet');
    if (n > mine && there.state !== 'proposed') return mismatch('the series has ended');
  }
  if (body.epoch !== a.epoch || body.policyVersion !== a.policyVersion)
    return mismatch('the approval is of another time');
  if (body.expiresAt > a.expiresAt) return mismatch('the approval outlives the series');
  if (body.expiresAt <= now) throw new XinuError('approval_expired', 'the approval has expired');
  if (a.epoch !== epochOf(r)) throw new XinuError('stale_epoch', 'the data was restored since');
  return members;
}
/** Uses the yes up for this one member. */
export function useMember(t: Tx, actionId: string, now: number): void {
  const { changes } = t
    .prepare('UPDATE send_series SET used_at = ? WHERE action_id = ? AND used_at IS NULL')
    .run([now, actionId]);
  if (changes !== 1) throw new XinuError('superseded', 'the authority was used up meanwhile');
}
