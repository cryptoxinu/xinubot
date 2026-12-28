import type { OwnerSigned } from '@xinu/proto';
import { approvalsOf } from '../../../src/house/approvals.ts';
import type { Authorities } from '../../../src/house/local/authority.ts';
import type { Ability, Value } from '../../../src/house/model.ts';
import type { Store } from '../../../src/store/index.ts';
import { type Signer, enrol, newNonce, newSigner } from '../../support/signer.ts';
import { prt } from './fake-house.ts';

/** The phone of the owner in a house of a test: its key is in force, and the program of the house has heard of it. */
export function ownerOf(h: {
  store: Pick<Store, 'tx' | 'readTx'>;
  clock: { now: () => number };
  authorities: Authorities;
}): Signer & {
  /** What the app signs for "Unlock" on the page of a thing. */
  signsAct(n: number, name: string, ability: Ability, value: Value, o?: { at?: number }): OwnerSigned;
  /** What the signing sheet of a choice signs. */
  signsChoice(
    n: number,
    name: string,
    choice: { choice: 'always' | 'ask' } | { min: number; max: number },
  ): OwnerSigned;
  /** Xinu Host says which keys are in force now. */
  tellsKeys(): void;
} {
  const phone = newSigner(`dev_${'0'.repeat(24)}77`);
  h.store.tx((t) => enrol(t, phone, { at: h.clock.now(), kind: 'phone' }));
  const tellsKeys = (): void => h.authorities.hear({ approvals: h.store.readTx(approvalsOf) });
  tellsKeys();
  const { epoch } = h.store.readTx(approvalsOf);
  const base = () => ({ v: 1, epoch, deviceId: phone.deviceId, nonce: newNonce() });
  return {
    ...phone,
    tellsKeys,
    signsAct(n, name, ability, value, { at = h.clock.now() } = {}) {
      const act = { kind: 'house_act', part: prt(n), name, ability, value, at };
      return phone.sign({ ...base(), expiresAt: at + 30_000, ...act });
    },
    signsChoice: (n, name, choice) =>
      phone.sign({
        ...{ ...base(), expiresAt: h.clock.now() + 60_000 },
        ...{ kind: 'house_choice', part: prt(n), name, ...choice },
      }),
  };
}
