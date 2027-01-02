import type { GrantBody, MandateBody, MandateOffer, MandateSelection } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { epochOf } from '../../src/engine/rows.ts';
import type { idMaker } from '../../src/ids.ts';
import { putMandate } from '../../src/policy/mandates/commit.ts';
import { MANDATE_MS } from '../../src/policy/mandates/draw.ts';
import { digestOf, everydayOf, termRows } from '../../src/policy/mandates/rows.ts';
import type { Tx } from '../../src/store/index.ts';
import { type Signer, newNonce } from './signer.ts';

const PLENTY = 1_000_000_000_000;
const HOUR = 60 * 60_000;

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

/** Signs the everyday sheet of a bot over every term that stands on it now, whatever the policy would offer. */
export function signEveryday(
  t: Tx,
  by: Signer,
  o: { mandateId: string; bot: string; space: string; now: number; newId: ReturnType<typeof idMaker> },
): void {
  const { mandateId, bot, space, now, newId } = o;
  const before = everydayOf(t, bot, space);
  const revision = before?.revision ?? 0;
  const sheet: MandateBody = {
    ...{ v: 1, kind: 'mandate', pendingId: newId('prp'), mandateId, version: (before?.version ?? 0) + 1 },
    ...{ baseRevision: revision, bot, space, everyday: true, purpose: 'What a test allows.' },
    ...{ purposeBy: 'owner', reach: { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 } },
    ...{ balance: { modelDayMicro: PLENTY, modelMonthMicro: PLENTY }, report: 'brief', awayDays: 3 },
    ...{ grants: termRows(t, mandateId).map(digestOf), notAfter: now + MANDATE_MS, epoch: epochOf(t) },
    ...{ expiresAt: now + HOUR, deviceId: by.deviceId, nonce: newNonce() },
  };
  putMandate(t, { pendingId: sheet.pendingId, sheet: by.sign(sheet), terms: [] }, sheet, revision, now);
}
