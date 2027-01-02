import type { OwnerBody, OwnerSigned, PairingOffer } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { offerProofText, verifySignature } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { Device, Devices } from './devices.ts';
import { isLinkKey } from './link.ts';
import { readMeta, writeMeta } from './meta.ts';

const OFFER_MS = 120_000;
const HOST_MS = 30_000;

/** What the helper may have stored although the daemon wrote no row: undone at the next chance (rule 28). */
type Note = { deviceId: string; keyId: string | null; existed: boolean };

export const isPublicKey = (text: string): boolean => {
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length !== 65 || bytes[0] !== 4 || bytes.toString('base64url') !== text) return false;
  return onCurve(BigInt(`0x${bytes.toString('hex', 1, 33)}`), BigInt(`0x${bytes.toString('hex', 33)}`));
};

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
/** y² = x³ - 3x + b on P-256. */
const onCurve = (x: bigint, y: bigint): boolean =>
  x < P && y < P && (y * y - (x * x * x - 3n * x + B)) % P === 0n;

export const refusedAtHost = (): XinuError => new XinuError('policy_blocked', 'Xinu Host refused the device');

const beingLetIn = (): XinuError =>
  new XinuError('conflict', 'this device is being let in right now. Try again in a moment');

export interface CheckedOffer {
  offer: PairingOffer;
  deviceId: string;
  signKeyId: string;
  approveKeyId?: string;
  existed: boolean;
  /** It has called by this link key before, so nobody has to tell it where the host is. */
  knowsTheWay: boolean;
}

/** Offers that a new Mac or phone shows: their checks, the ids that are spent, and what is undone after half an enrolment. */
export class Offers {
  readonly #h: () => Host;
  readonly #devices: Devices;
  readonly #newId: () => string;
  /** The offers that Xinu Host is storing, by signing key. One at a time: two of one device would undo each other. */
  readonly #atHost = new Map<string, CheckedOffer>();

  constructor(o: { host: () => Host; devices: Devices; newDeviceId: () => string }) {
    this.#h = o.host;
    this.#devices = o.devices;
    this.#newId = o.newDeviceId;
  }

  /** The offer that the owner signed, put together again from the body. */
  static fromBody(b: Extract<OwnerBody, { kind: 'device' }>, proof: string): PairingOffer {
    return {
      ...{ v: 1, offerId: b.offerId, name: b.name, kind: b.deviceKind, signPub: b.signPub },
      ...(b.approvePub === undefined ? {} : { approvePub: b.approvePub }),
      ...(b.link === undefined ? {} : { link: b.link }),
      ...{ hostInstalled: b.hostInstalled, issuedAt: b.offerIssuedAt, expiresAt: b.offerExpiresAt, proof },
    };
  }

  /** Rule 28, all but the owner's signature. It changes nothing. */
  check(r: Pick<SqlDriver, 'prepare'>, o: PairingOffer): CheckedOffer {
    const now = this.#h().clock.now();
    if (!isPublicKey(o.signPub) || !verifySignature(offerProofText(o), o.proof, o.signPub)) {
      throw new XinuError('bad_signature', 'the offer does not carry the proof of its key');
    }
    if (
      o.issuedAt > now ||
      now - o.issuedAt > OFFER_MS ||
      o.expiresAt <= now ||
      o.expiresAt - o.issuedAt > OFFER_MS
    ) {
      throw new XinuError('approval_expired', 'the offer has run out. Show a new one');
    }
    if (o.offerId in readMeta<Record<string, number>>(r, 'spent_offers', {})) {
      throw new XinuError('conflict', 'the offer was used before');
    }
    if (o.kind === 'phone' && o.hostInstalled) {
      throw new XinuError('invalid_argument', 'no phone runs Xinu Host');
    }
    // It helps, and speaks for nobody: it never holds a key that says yes, and it is not the Mac of the server.
    if (o.kind === 'node' && (o.approvePub !== undefined || o.hostInstalled)) {
      throw new XinuError('invalid_argument', 'a further Mac can approve nothing');
    }
    const signKeyId = keyIdOf(o.signPub);
    if (this.#atHost.has(signKeyId)) throw beingLetIn();
    const there = this.#devices.bySignKey(r, signKeyId);
    this.#refuseRevoked(there, signKeyId);
    if (there !== null && !there.revoked && there.kind !== o.kind) {
      throw new XinuError('conflict', 'the key belongs to a device of another kind');
    }
    const existed = there !== null && !there.revoked;
    if (o.kind === 'node') {
      const nodes = this.#h().optional('nodes');
      if (nodes === null) throw new XinuError('unsupported', 'a further Mac cannot pair here now');
      nodes.mayPair(r, existed ? there.id : null);
    }
    const deviceId = existed ? there.id : this.#newId();
    if (o.link !== undefined) {
      if (!isLinkKey(o.link.id)) throw new XinuError('invalid_argument', 'that is no link key');
      this.#devices.refuseLinkKey(r, o.link.id, deviceId);
    }
    // Its tag goes with its first call.
    const knowsTheWay =
      existed &&
      there.hostTag === null &&
      o.link !== undefined &&
      this.#devices.linkKey(r, deviceId) === o.link.id;
    const found = { offer: o, deviceId, signKeyId, existed, knowsTheWay };
    if (o.approvePub === undefined) return found;
    const approveKeyId = keyIdOf(o.approvePub);
    if (!isPublicKey(o.approvePub) || o.approvePub === o.signPub) {
      throw new XinuError('invalid_argument', 'the approval key is not a key of its own');
    }
    if (this.#devices.keyIsSpent(r, deviceId, approveKeyId)) {
      throw new XinuError('conflict', 'this approval key was used before. Make a new one');
    }
    if (
      (o.hostInstalled || (existed && there.hostInstalled)) &&
      this.#h().optional('hostApproval')?.allowed() !== true
    ) {
      throw new XinuError('policy_blocked', 'approving on the Mac that runs Xinu Host is switched off');
    }
    return { ...found, approveKeyId };
  }

  /** A row that only a restore revoked is no hindrance; which one that is, only the ledger can say. */
  #refuseRevoked(d: Device | null, signKeyId: string): void {
    const ledger = this.#h().optional('ledgerPort');
    const revoked = ledger === null ? d?.revoked === true : ledger.revoked(d?.id ?? '', signKeyId);
    if (revoked)
      throw new XinuError('device_revoked', 'this device was revoked. It pairs again with new keys');
  }

  spend(t: Tx, o: PairingOffer): void {
    const now = this.#h().clock.now();
    const old = Object.entries(readMeta<Record<string, number>>(t, 'spent_offers', {}));
    writeMeta(
      t,
      'spent_offers',
      { ...Object.fromEntries(old.filter(([, until]) => until > now)), [o.offerId]: o.expiresAt },
      now,
    );
  }

  note(t: Tx, n: Note): void {
    writeMeta(t, 'enrol_notes', [...readMeta<Note[]>(t, 'enrol_notes', []), n], this.#h().clock.now());
  }

  clearNote(t: Tx, deviceId: string): void {
    const left = readMeta<Note[]>(t, 'enrol_notes', []).filter((n) => n.deviceId !== deviceId);
    writeMeta(t, 'enrol_notes', left, this.#h().clock.now());
  }

  /**
   * Asks the helper, which checks the owner's signature itself. False or a failure enrols nobody. Noted first, so that
   * what the helper may have stored is undone after a crash as well. `left`: when the answer has to be there sooner.
   */
  async atHost(c: CheckedOffer, owner: OwnerSigned, left: number | null): Promise<void> {
    const { port, clock } = { port: this.#h().optional('pairingHost'), clock: this.#h().clock };
    if (port === null) throw new XinuError('unsupported', 'nothing can pair until Xinu Host is there');
    const { deviceId, signKeyId, approveKeyId: keyId, offer, existed } = c;
    if (this.#atHost.has(signKeyId)) throw beingLetIn();
    this.#atHost.set(signKeyId, c);
    this.#h().store.tx((t) => this.note(t, { deviceId, keyId: keyId ?? null, existed }));
    const asked = port.enrol({ deviceId, ...(keyId === undefined ? {} : { keyId }), owner, offer });
    const late = (): Error => new XinuError('timeout', 'Xinu Host did not answer');
    if (!(await withDeadline(clock, Math.min(HOST_MS, left ?? HOST_MS), asked, late))) {
      throw refusedAtHost();
    }
  }

  /** In the transaction that enrols the device. */
  done(t: Tx, { deviceId, signKeyId }: CheckedOffer): void {
    this.#atHost.delete(signKeyId);
    this.clearNote(t, deviceId);
  }

  /** After an enrolment that came to nothing. What another offer of the same device has at Xinu Host stays. */
  undo(c: CheckedOffer): void {
    const now = this.#atHost.get(c.signKeyId);
    if (now !== undefined && now !== c) return;
    this.#atHost.delete(c.signKeyId);
    this.settle(c.deviceId);
  }

  /** Undoes at the helper what has no row here: after a write that failed, and at the start after a crash. */
  settle(only?: string): void {
    this.#h().store.tx((t) => {
      for (const n of readMeta<Note[]>(t, 'enrol_notes', [])) {
        if (only !== undefined && n.deviceId !== only) continue;
        this.#devices.undoAtHost(t, n);
        this.clearNote(t, n.deviceId);
      }
    });
    this.#h().optional('trust')?.changed();
  }

  noted(r: Pick<SqlDriver, 'prepare'>, deviceId: string): boolean {
    return readMeta<Note[]>(r, 'enrol_notes', []).some((n) => n.deviceId === deviceId);
  }
}
