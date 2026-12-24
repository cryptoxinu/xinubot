import type { OwnerSigned } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import type { OwnerSignedCheck } from '../gateway/ports.ts';
import type { OwnerAuthority, OwnerBodyOf, OwnerKind } from './types.ts';

/** Rule 20: a body that the owner signed counts for the request that it names, and for no other. */
export class SignedByOwner implements OwnerAuthority {
  readonly #check: () => OwnerSignedCheck | null;

  constructor(check: () => OwnerSignedCheck | null) {
    this.#check = check;
  }

  require<K extends OwnerKind>(c: CallContext, kind: K, binds: Partial<OwnerBodyOf<K>>): OwnerBodyOf<K> {
    const s = c.signed;
    if (s === undefined) throw new XinuError('needs_approval', 'this needs a signature');
    if (s.kind !== kind) throw new XinuError('approval_mismatch', 'the signature is for another kind of act');
    if (s.deviceId !== c.deviceId)
      throw new XinuError('bad_signature', 'another device signed this than the one that sent it');
    if (s.epoch !== c.epoch) throw new XinuError('stale_epoch', 'signed before a restore');
    const signed = s as unknown as Record<string, unknown>;
    for (const [field, wanted] of Object.entries(binds))
      if (wanted !== undefined && !sameJson(signed[field] ?? null, wanted))
        throw new XinuError('approval_mismatch', `the signature is for another ${field}`);
    return s as OwnerBodyOf<K>;
  }

  verify<K extends OwnerKind>(t: Tx, s: OwnerSigned, kind: K): OwnerBodyOf<K> {
    const check = this.#check();
    if (check === null) throw new XinuError('unsupported', 'nothing checks a signature of the owner yet');
    return check.check(t, s, [kind]);
  }
}
