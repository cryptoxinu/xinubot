import type { GrantBody, MandateBody, MandateOffer, MandateSelection } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Signer, newNonce } from './signer.ts';

/**
 * What a device does with a sheet that the owner signs: it completes each new term, puts the digests of all terms in order
 * into the sheet, and signs all of it under one gesture (L42, rule 19).
 */
export function signSheet(
  by: Signer,
  offer: MandateOffer,
  o: { now: number; term?: Partial<GrantBody>; sheet?: Partial<MandateBody> },
): MandateSelection {
  const mine = { deviceId: by.deviceId, issuedAt: o.now };
  const terms = offer.terms
    .filter((x) => x.digest === undefined)
    .map((x) => by.authority('grant', { ...x.grant, ...mine, nonce: newNonce(), ...o.term }));
  const fresh = terms.map((s) => sha256Hex(s.body));
  const sheet: MandateBody = {
    ...offer.sheet,
    ...{ deviceId: by.deviceId, nonce: newNonce(), expiresAt: o.now + 60_000 },
    grants: offer.terms.map((x) => x.digest ?? fresh.shift() ?? ''),
    ...o.sheet,
  };
  return { pendingId: offer.pendingId, sheet: by.sign(sheet), terms };
}
