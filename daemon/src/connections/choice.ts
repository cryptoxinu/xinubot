import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { holderOf, partRows, stampOf, type Stamp, stateOf } from './rows.ts';
import type { Account, Identity } from './types.ts';

const PERSONAL = 'personal';
const WORK = 'work';

/** What an identity that has just shown itself means for the rows that exist (rules 10, 11 and 47). */
export type Claim =
  /** Nothing to ask. */
  | { kind: 'clear' }
  | { kind: 'refused'; details: JsonObject }
  /** (a) It looks like an account of the other space. */
  | { kind: 'looks_like'; space: string }
  /** (b) It is connected in the other space. `stamp`: how that one was when the owner was asked. */
  | { kind: 'elsewhere'; holder: string; space: string; stamp: Stamp }
  /** (c) It is somebody else than this connection is. */
  | { kind: 'another' };

export function claims(r: Reader, root: Account, identity: Identity | null, key: string | null): Claim {
  if (identity === null || key === null) return { kind: 'clear' };
  const holder = holderOf(r, key);
  const isFirst = stateOf(root).inForce === 0;
  if (holder?.id === root.id) return { kind: 'clear' };
  if (holder !== null) {
    const isHere = holder.space === root.space;
    if (!isFirst || isHere)
      return { kind: 'refused', details: { accountId: holder.id, space: holder.space } };
    const stamp = stampOf([holder, ...partRows(r, holder.id)]);
    return { kind: 'elsewhere', holder: holder.id, space: holder.space, stamp };
  }
  // A connection that never had a name takes the one that its service gives now.
  if (!isFirst) return root.identityKey === null ? { kind: 'clear' } : { kind: 'another' };
  const looksLike = identity.managed === undefined ? null : identity.managed ? WORK : PERSONAL;
  const isOdd = looksLike !== null && looksLike !== root.space && [WORK, PERSONAL].includes(root.space);
  return isOdd ? { kind: 'looks_like', space: looksLike } : { kind: 'clear' };
}

export const choicesFor = (c: Claim): 'space' | 'other_account' =>
  c.kind === 'another' ? 'other_account' : 'space';
