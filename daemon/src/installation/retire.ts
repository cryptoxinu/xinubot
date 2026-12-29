import type { HostedRetire, OwnerBody } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { carriedIn } from './relay.ts';

const KEY = 'retire';
/** The pause that stands from then on. It is the owner's own, and a resume of it is refused (`registerResumeGuard`). */
export const LEAVES = {
  reason: 'retiring',
  text: 'You have signed that you leave this computer, so nothing goes on here.',
};

export function retireIn(r: Reader): HostedRetire | null {
  const text = metaOf(r, KEY);
  return text === null ? null : (JSON.parse(text) as HostedRetire);
}

/** In the transaction that spends the signature. A copy that nobody has carried and checked is none. */
export function acceptRetire(t: Tx, said: Extract<OwnerBody, { kind: 'retire' }>, now: number): HostedRetire {
  if (retireIn(t) !== null) throw new XinuError('conflict', 'this was signed before', { reason: 'retiring' });
  const { choice, set } = said;
  if (choice === 'discard' && set !== undefined)
    throw new XinuError('invalid_argument', 'whoever gives the data up names no copy');
  if (choice === 'copy' && (set === undefined || carriedIn(t)?.set !== set))
    throw new XinuError('conflict', 'no device has said that it holds this copy whole', {
      reason: 'not_carried',
    });
  const retire: HostedRetire = { choice, ...(set === undefined ? {} : { set }) };
  putMeta(t, KEY, JSON.stringify(retire), now);
  return retire;
}
