import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  HealthComponent,
  LinkPlace,
  PairCompleteAnswer,
  PairStatus,
  PairingAnswer,
  PairingBody,
  PairingOffer,
  RecoveryProofAnswer,
  RecoveryProofRequest,
  SignedPairing,
} from '@xinu/proto';
import { keyIdOf, linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { canonicalJson, parsePairing, verifySignature } from '@xinu/proto/signing';
import { sixDigits } from '@xinu/proto/wire';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { Device, Devices } from './devices.ts';
import { daemonKeyHash } from './identity.ts';
import { isLinkKey } from './link.ts';
import { epochOf } from './meta.ts';
import { type Offers, isPublicKey } from './offers.ts';
import type { Owners } from './owners.ts';
import type { PairingService } from './ports.ts';
import { formerOf } from './succession.ts';

const CODE_MS = 5 * 60_000;
/** The owner's time to compare the digits, from the claim. */
const MATCH_MS = 5 * 60_000;
/** The time to find the recovery key and to type it. */
const PROOF_MS = 10 * 60_000;
/** The key has 256 bits, so nobody guesses it. Who is wrong so often has another one. */
const PROOFS = 5;
/** How long the helper may take to finish after both answers. */
const HOST_MS = 60_000;
const WRONG_PER_SECOND = 5;
const TELL_FAILURES_MS = 10_000;
const TROUBLE_MS = 24 * 60 * 60 * 1000;
const TROUBLE = {
  wrong_code: 'Somebody tried to add a device with a wrong code. It was not added.',
  not_saved: 'A new device could not be saved, so it was not added. Try it again.',
} as const;
/** A key whose claim ended gets `not_found` for this long, and then what any unknown key gets. */
const ENDED_MS = 10 * 60_000;

type Outcome = 'active' | 'declined';

/** A device that waits for both answers. In memory only: a restart leaves nothing. */
interface Waiting {
  /** This attempt alone; a Mac that is known keeps its device id over several. */
  pairingId: string;
  deviceId: string;
  name: string;
  signPub: string;
  signKeyId: string;
  approveKeyId?: string;
  offer?: PairingOffer;
  existed: boolean;
  /** The answer of the new device's owner. It counts once. */
  own: boolean | null;
  host: boolean | null;
  /** Whether a window at the Mac asks about it now. */
  window: boolean;
  hostTag?: string;
  request?: { signed: SignedPairing; body: PairingBody };
  /** Of a device that needs the proof of the recovery key. It takes the place of every device before it. */
  proof?: { challenge: string; tries: number; isGiven: boolean };
  timer: { cancel(): void };
  ended: PromiseWithResolvers<Outcome>;
}

/** The link key that a new device brought, where it brought one. */
export const linkKeyIn = (o: PairingOffer | PairingBody | undefined): { linkPub?: string } => {
  const key = o === undefined ? undefined : 'offerId' in o ? o.link?.id : o.linkPub;
  return key === undefined ? {} : { linkPub: key };
};

/** What the key of the new device signs, with or without a proof. */
export const proofText = (o: { daemonKeyHash: string; signPub: string; proof: string | undefined }): string =>
  canonicalJson({
    ...{ v: 1, kind: 'recovery_proof', daemonKeyHash: o.daemonKeyHash, signPub: o.signPub },
    ...(o.proof === undefined ? {} : { proof: o.proof }),
  });

/** Thrown for a wrong code past the allowed rate: the caller drops the connection without an answer. */
export class Silent extends Error {}

function bodyOf(signed: SignedPairing): PairingBody | PairingAnswer {
  try {
    return parsePairing(signed.body);
  } catch {
    throw new XinuError('invalid_argument', 'not a pairing body');
  }
}

/** Pairing with a code or an offer at Xinu Host (rules 9 to 12 and 29). Nothing remote can begin either. */
export class Pairing implements PairingService {
  readonly #h: () => Host;
  readonly #devices: Devices;
  readonly #offers: Offers;
  readonly #owners: Owners;
  readonly #newId: () => string;
  readonly #address: () => string | null;
  readonly #release: boolean;
  readonly #codeKey: (key: string | null) => Promise<void>;
  readonly #linkFault: () => string | null;
  /** The way in for the code that is open. */
  #door: Promise<void> = Promise.resolve();
  /** The link key of the newest code. */
  #linkKey: string | null = null;
  /** The open code. Who claims it goes on under its id. */
  #window: { pairingId: string; code: Buffer; byLink: boolean; timer: { cancel(): void } } | null = null;
  readonly #waiting = new Map<string, Waiting>();
  readonly #ended = new Map<string, number>();
  #wrong: number[] = [];
  #untold = 0;
  #toldAt = Number.NEGATIVE_INFINITY;
  /** What went wrong last, until a device was added or a day has passed. The owner who says no is no fault. */
  #trouble: { why: keyof typeof TROUBLE; at: number } | null = null;

  constructor(o: {
    host: () => Host;
    devices: Devices;
    offers: Offers;
    owners: Owners;
    newDeviceId: () => string;
    /** Where a new device reaches the daemon without the link. */
    address: () => string | null;
    /** The link key of the code that is in use from now on, or null when none is. Resolves when its way in is open. */
    codeKey?: (key: string | null) => Promise<void>;
    /** Why nobody can come in over the link now, or null. */
    linkFault?: () => string | null;
    release: boolean;
  }) {
    this.#h = o.host;
    this.#devices = o.devices;
    this.#offers = o.offers;
    this.#owners = o.owners;
    this.#newId = o.newDeviceId;
    this.#address = o.address;
    this.#release = o.release;
    this.#codeKey = o.codeKey ?? (() => Promise.resolve());
    this.#linkFault = o.linkFault ?? (() => null);
  }

  begin(link?: LinkPlace): ReturnType<PairingService['begin']> {
    if (this.#h().optional('pairingHost') === null) {
      throw new XinuError('unsupported', 'nothing can pair until Xinu Host is there');
    }
    const host = this.#address();
    if (link === undefined && host === null) {
      throw new XinuError('conflict', 'no device can reach this Mac now', { reason: 'link_off' });
    }
    const fault = this.#linkFault();
    if (link !== undefined && fault !== null) throw new XinuError('conflict', fault, { reason: 'link_off' });
    this.#closeWindow();
    for (const w of [...this.#waiting.values()]) if (w.request !== undefined) this.#end(w, 'declined');
    const code = randomBytes(16);
    const { clock } = this.#h();
    const pairingId = randomUUID();
    const timer = clock.setTimer(CODE_MS, () => this.#closeWindow());
    this.#window = { pairingId, code, byLink: link !== undefined, timer };
    const text = code.toString('base64url');
    const hash = daemonKeyHash(this.#h().port('identity'));
    const place = link === undefined ? { host } : { link };
    const qr = JSON.stringify({ v: 1, ...place, daemonKeyHash: hash, code: text });
    this.#linkKey = linkKeyOf(linkSecretOfCode(code));
    this.#door = this.#codeKey(this.#linkKey);
    // Whoever shows the code asks for the end of it.
    this.#door.catch(() => undefined);
    return { pairingId, code: text, qr, expiresAt: clock.now() + CODE_MS };
  }

  async reachable(pairingId: string): Promise<void> {
    try {
      await this.#door;
    } catch {
      this.cancel(pairingId);
      const why =
        'No new device can come in now, because the way in for its code could not be opened. Try again.';
      throw new XinuError('conflict', why, { reason: 'link_off' });
    }
  }

  /** An id that is unknown, or whose pairing is over, changes nothing. */
  cancel(pairingId: string): void {
    if (this.#window?.pairingId === pairingId) this.#closeWindow();
    const w = this.#attempt(pairingId);
    if (w === undefined) return;
    // The Mac closes its own window.
    w.window = false;
    this.#end(w, 'declined');
  }

  #attempt(pairingId: string): Waiting | undefined {
    return [...this.#waiting.values()].find((w) => w.pairingId === pairingId);
  }

  close(): void {
    this.#closeWindow();
    for (const w of this.#waiting.values()) w.timer.cancel();
    this.#waiting.clear();
    this.#letGo();
  }

  #closeWindow(): void {
    this.#window?.timer.cancel();
    this.#window = null;
    this.#letGo();
  }

  /** The key of a code goes with it: at its end, and at the end of the one attempt that claimed it. */
  #letGo(): void {
    if (this.#linkKey === null || this.#window !== null) return;
    if ([...this.#waiting.values()].some((w) => w.request !== undefined)) return;
    this.#linkKey = null;
    this.#codeKey(null).catch(() => undefined);
  }

  /** `POST /pair/complete`: a claim, or the answer of the new device's owner to the six digits. */
  complete(signed: SignedPairing): PairCompleteAnswer {
    const body = bodyOf(signed);
    if (body.kind !== 'pairing_answer') return this.#claim(signed, body);
    this.#answer(signed, body);
    return {};
  }

  answer(signed: SignedPairing): void {
    const body = bodyOf(signed);
    if (body.kind !== 'pairing_answer') throw new XinuError('invalid_argument', 'that is no answer');
    this.#answer(signed, body);
  }

  #claim(signed: SignedPairing, b: PairingBody): PairCompleteAnswer {
    if (this.#window === null) throw new XinuError('not_found', 'no pairing is in progress');
    const given = Buffer.from(b.code, 'base64url');
    const { code, pairingId, byLink } = this.#window;
    if (given.length !== code.length || !timingSafeEqual(given, code)) this.#wrongCode();
    const identity = this.#h().port('identity');
    if (b.daemonKeyHash !== daemonKeyHash(identity)) {
      throw new XinuError('unauthenticated', 'the code belongs to another daemon');
    }
    if (!isPublicKey(b.signPub) || !verifySignature(signed.body, signed.signature, b.signPub)) {
      throw new XinuError('bad_signature', 'the body is not signed by its own key');
    }
    // The key of the code ends with the pairing, so without one of its own the phone could never call again. A command
    // line that reads the same code is on this Mac and needs none.
    if (byLink && b.deviceKind === 'phone' && b.linkPub === undefined)
      throw new XinuError('invalid_argument', 'a phone that comes by the link brings a link key of its own');
    const w = this.#h().store.readTx((r) => this.#checkClaim(r, signed, b, pairingId));
    this.#ended.delete(w.signKeyId);
    this.#waiting.set(w.deviceId, w);
    this.#closeWindow();
    const daemonPub = identity.publicKey();
    const digits = sixDigits(daemonPub, b.signPub);
    if (w.proof === undefined) void this.#askHost(w, signed, digits);
    const place = this.#h().optional('installation');
    const joined = place === null ? {} : this.#h().store.readTx((r) => place.joined(r));
    return { deviceId: w.deviceId, sixDigits: digits, daemonPub, ...joined };
  }

  async prove({ signPub, proof, signature }: RecoveryProofRequest): Promise<RecoveryProofAnswer> {
    const w = [...this.#waiting.values()].find((o) => o.signPub === signPub && o.request !== undefined);
    if (w?.request === undefined) throw new XinuError('not_found', 'no such pairing is waiting');
    const hash = daemonKeyHash(this.#h().port('identity'));
    if (!verifySignature(proofText({ daemonKeyHash: hash, signPub, proof }), signature, signPub))
      throw new XinuError('bad_signature', 'the proof is not signed by the key that waits');
    if (w.proof === undefined || w.proof.isGiven) return { needed: false };
    const { challenge } = w.proof;
    if (proof === undefined) return { needed: true, challenge };
    if (w.proof.tries >= PROOFS) throw new XinuError('policy_blocked', 'that was not the recovery key');
    w.proof.tries += 1;
    const key = (await this.#h().optional('installation')?.proofKey()) ?? null;
    if (key === null)
      throw new XinuError('conflict', 'this bot has no recovery key yet, so no new device can prove itself', {
        reason: 'no_recovery_key',
      });
    const right = createHmac('sha256', key)
      .update(canonicalJson({ challenge, daemonKeyHash: hash, signPub }))
      .digest();
    const given = Buffer.from(proof, 'base64url');
    // Read again: the key came from Xinu Host, and meanwhile the pairing can have ended.
    if (this.#waiting.get(w.deviceId) !== w) throw new XinuError('not_found', 'this pairing is over');
    if (given.length !== right.length || !timingSafeEqual(given, right)) {
      this.#failed('wrong_proof');
      if (w.proof.tries >= PROOFS) this.#end(w, 'declined');
      throw new XinuError('unauthenticated', 'that is not the recovery key of this bot', {
        reason: 'wrong_key',
      });
    }
    if (w.proof.isGiven) return { needed: false };
    w.proof.isGiven = true;
    w.timer.cancel();
    w.timer = this.#h().clock.setTimer(MATCH_MS, () => this.#end(w, 'declined'));
    void this.#askHost(w, w.request.signed, sixDigits(this.#h().port('identity').publicKey(), signPub));
    return { needed: false };
  }

  #checkClaim(
    r: Parameters<Devices['find']>[0],
    signed: SignedPairing,
    b: PairingBody,
    pairingId: string,
  ): Waiting {
    if (b.deviceKind === 'mac') {
      throw new XinuError('policy_blocked', 'a Mac pairs by its own offer, not by a code');
    }
    if (b.deviceKind === 'node')
      throw new XinuError('policy_blocked', 'a further Mac pairs by its own offer, not by a code');
    const signKeyId = keyIdOf(b.signPub);
    if ([...this.#waiting.values()].some((w) => w.signKeyId === signKeyId))
      throw new XinuError('conflict', 'this device is pairing already');
    const there = this.#devices.bySignKey(r, signKeyId);
    const silent = this.#devices.placeOf(r, { signKeyId, former: b.rePair?.deviceId });
    const ledger = this.#h().optional('ledgerPort');
    if (b.rePair !== undefined && b.rePair.epoch >= epochOf(r)) {
      throw new XinuError('conflict', 'nothing was restored since this device was paired');
    }
    const formerId = b.rePair?.deviceId ?? there?.id ?? '';
    // Without a ledger a revoked row is a revoked device. With one, it says which rows a restore alone revoked.
    if (ledger === null ? there !== null : ledger.revoked(formerId, signKeyId)) {
      throw new XinuError('device_revoked', 'this device was revoked. It pairs again with new keys');
    }
    // A device that was here before a restore comes back with its own key, and needs no other proof.
    const isNew = there === null && this.#h().optional('installation')?.needsProof(r) === true;
    const w: Waiting = {
      ...{ pairingId, deviceId: this.#newId(), name: b.name, signPub: b.signPub, signKeyId },
      ...{ existed: false, own: null, host: null, window: false },
      request: { signed, body: b },
      ...(isNew
        ? { proof: { challenge: randomBytes(32).toString('base64url'), tries: 0, isGiven: false } }
        : {}),
      timer: this.#h().clock.setTimer(isNew ? PROOF_MS : MATCH_MS, () => this.#end(w, 'declined')),
      ended: Promise.withResolvers<Outcome>(),
    };
    try {
      if (b.linkPub !== undefined) this.#checkLinkKey(r, b.linkPub, silent);
      if (b.approvePub !== undefined) w.approveKeyId = this.#checkApprovalKey(r, formerId, b);
    } catch (e) {
      w.timer.cancel();
      throw e;
    }
    return w;
  }

  #checkLinkKey(r: Parameters<Devices['find']>[0], key: string, own: string | null): void {
    // The key of a code is known to whoever saw the screen.
    if (!isLinkKey(key) || key === this.#linkKey)
      throw new XinuError('invalid_argument', 'the link key is not a key of its own');
    this.#devices.refuseLinkKey(r, key, own ?? undefined);
  }

  #checkApprovalKey(r: Parameters<Devices['find']>[0], formerId: string, b: PairingBody): string {
    const pub = b.approvePub ?? '';
    if (b.deviceKind !== 'phone') {
      throw new XinuError('policy_blocked', 'only an app has an approval key');
    }
    if (b.approveKeyKind === undefined || !isPublicKey(pub) || pub === b.signPub) {
      throw new XinuError('invalid_argument', 'the approval key is not a key of its own');
    }
    if (this.#release && b.approveKeyKind !== 'enclave') {
      throw new XinuError('policy_blocked', 'an approval key is made in the Secure Enclave');
    }
    const keyId = keyIdOf(pub);
    if (this.#devices.keyIsSpent(r, formerId, keyId)) {
      throw new XinuError('conflict', 'this approval key was used before. Make a new one');
    }
    return keyId;
  }

  #wrongCode(): never {
    const { clock } = this.#h();
    const now = clock.now();
    this.#wrong = this.#wrong.filter((at) => at > now - 1000);
    if (this.#wrong.length >= WRONG_PER_SECOND) throw new Silent();
    this.#wrong.push(now);
    this.#untold += 1;
    if (now - this.#toldAt >= TELL_FAILURES_MS) {
      this.#toldAt = now;
      this.#failed('wrong_code', this.#untold);
      this.#untold = 0;
    }
    throw new XinuError('unauthenticated', 'the code is wrong');
  }

  /** For `GET /health`. */
  health(): HealthComponent[] {
    const now = this.#h().clock.now();
    if (this.#trouble === null || now - this.#trouble.at >= TROUBLE_MS) return [];
    return [{ component: 'pairing', state: 'failed', detail: TROUBLE[this.#trouble.why] }];
  }

  /** A pairing that failed goes to the audit log and to the paired clients (rule 10). */
  #failed(why: keyof typeof TROUBLE | 'declined' | 'wrong_proof', count = 1): void {
    const h = this.#h();
    if (why !== 'declined' && why !== 'wrong_proof') this.#trouble = { why, at: h.clock.now() };
    try {
      h.store.tx((t) => {
        t.append({ type: 'health.changed', payload: { component: 'pairing', state: 'failed', detail: why } });
        h.port('audit').append(t, { kind: 'pairing', body: { result: why, count } });
      });
    } catch (e) {
      h.log.error('pairing.not_audited', e);
    }
  }

  async #askHost(w: Waiting, request: SignedPairing, digits: string): Promise<void> {
    const h = this.#h();
    const { pairingId, deviceId } = w;
    let stored = false;
    try {
      const daemonPub = h.port('identity').publicKey();
      const host = await this.#owners.port('pairingHost');
      // It can have been cancelled while the module started: then nobody at the Mac is asked.
      if (this.#waiting.get(deviceId) !== w) return;
      w.window = host !== null;
      const asked = host?.confirm({ pairingId, request, deviceId, daemonPub, sixDigits: digits });
      stored = (await asked) === true;
    } catch (e) {
      h.log.error('pairing.host', e);
    }
    w.window = false;
    const agreed = w.host === true && w.own === true;
    if (stored && agreed && this.#waiting.get(deviceId) === w) {
      this.#write(w);
      return;
    }
    if (this.#waiting.get(deviceId) === w) this.#end(w, 'declined');
    // The helper may have stored something before it failed. Its forgetting is noted, so a crash does not lose it.
    if (agreed) this.#undo(w);
  }

  #undo(w: Waiting): void {
    try {
      this.#offers.settle(w.deviceId);
      this.#devices.sendHostCalls();
    } catch (e) {
      this.#h().log.error('pairing.undo', e);
    }
  }

  /** The rows, the event and the audit entry, or nothing. */
  #write(w: Waiting): Outcome {
    const h = this.#h();
    const { deviceId, offer, request } = w;
    let silent: string | null;
    try {
      silent = h.store.tx((t) => {
        const isNew = this.#devices.find(t, deviceId) === null;
        const claim = { signKeyId: w.signKeyId, former: request?.body.rePair?.deviceId };
        // Looked at again: the device whose place it takes can have called while the digits were compared.
        const before = request === undefined ? null : this.#devices.placeOf(t, claim);
        const now = h.clock.now();
        const device = {
          ...{ id: deviceId, name: w.name, kind: offer?.kind ?? request?.body.deviceKind ?? 'cli' },
          ...{ signPub: w.signPub, signKeyId: w.signKeyId, hostInstalled: offer?.hostInstalled ?? false },
          ...(w.hostTag === undefined ? {} : { hostTag: w.hostTag }),
          ...linkKeyIn(offer ?? request?.body),
        };
        this.#devices.enrol(t, device, now);
        if (w.approveKeyId !== undefined) {
          const pub = request?.body.approvePub ?? '';
          this.#devices.addApprovalKey(t, { deviceId, keyId: w.approveKeyId, pub, state: 'active' }, now);
        }
        if (before !== null) this.#devices.revokeIn(t, before, 'host');
        // Whoever has the recovery key and stands at the host is the owner, and what was lost ends (R-252).
        if (w.proof !== undefined)
          for (const id of this.#devices.enrolledBeside(t, deviceId)) this.#devices.revokeIn(t, id, 'host');
        this.#devices.succeeds(t, { id: deviceId, ...claim });
        this.#devices.tellEnrolled(t, deviceId, { by: 'host', isNew });
        this.#offers.clearNote(t, deviceId);
        if (this.#trouble !== null)
          t.append({ type: 'health.changed', payload: { component: 'pairing', state: 'ok' } });
        return before;
      });
    } catch (e) {
      h.log.error('pairing.not_saved', e);
      this.#end(w, 'declined', 'not_saved');
      this.#undo(w);
      return 'declined';
    }
    this.#trouble = null;
    w.timer.cancel();
    this.#waiting.delete(deviceId);
    this.#letGo();
    w.ended.resolve('active');
    if (silent !== null || w.proof !== undefined) this.#devices.sendHostCalls();
    return 'active';
  }

  #end(w: Waiting, outcome: 'declined', why: 'declined' | 'not_saved' = 'declined'): void {
    if (this.#waiting.get(w.deviceId) !== w) return;
    w.timer.cancel();
    this.#waiting.delete(w.deviceId);
    this.#letGo();
    const now = this.#h().clock.now();
    for (const [key, until] of this.#ended) if (until <= now) this.#ended.delete(key);
    this.#ended.set(w.signKeyId, now + ENDED_MS);
    w.ended.resolve(outcome);
    this.#failed(why);
    // One that has its answer from there is closed.
    if (w.window && w.host === null) void this.#closeSheet(w.pairingId);
  }

  async #closeSheet(pairingId: string): Promise<void> {
    try {
      await this.#h().optional('pairingHost')?.cancel(pairingId);
    } catch (e) {
      this.#h().log.error('pairing.sheet', e);
    }
  }

  #answer(signed: SignedPairing, a: PairingAnswer): void {
    const w = this.#waiting.get(a.deviceId);
    if (w === undefined) throw new XinuError('not_found', 'no such pairing is waiting');
    if (!verifySignature(signed.body, signed.signature, w.signPub)) {
      throw new XinuError('bad_signature', 'the answer is not signed by the key that waits');
    }
    if (a.daemonKeyHash !== daemonKeyHash(this.#h().port('identity'))) {
      throw new XinuError('unauthenticated', 'the answer is for another daemon');
    }
    if (w.own !== null) throw new XinuError('conflict', 'this pairing has its answer');
    w.own = a.match;
    this.#settle(w);
  }

  /** Called at each answer. A no ends it at once; the second yes lets it through. */
  #settle(w: Waiting): void {
    if (w.own === false || w.host === false) return this.#end(w, 'declined');
    if (w.own !== true || w.host !== true) return;
    if (w.offer !== undefined) {
      this.#write(w);
      return;
    }
    // Before the host is told `active`, so that a crash from here on is undone at the next start.
    try {
      const keyId = w.approveKeyId ?? null;
      this.#h().store.tx((t) => this.#offers.note(t, { deviceId: w.deviceId, keyId, existed: false }));
    } catch (e) {
      this.#h().log.error('pairing.not_saved', e);
      return this.#end(w, 'declined', 'not_saved');
    }
    w.timer.cancel();
    w.timer = this.#h().clock.setTimer(HOST_MS, () => {
      this.#end(w, 'declined');
      this.#undo(w);
    });
    w.ended.resolve('active');
  }

  hostSaidYes(pairingId: string, keyId?: string): Promise<Outcome> {
    const w = this.#attempt(pairingId);
    if (w === undefined || w.request === undefined) return Promise.resolve('declined');
    if (w.host === null) {
      // The helper names the key it has stored: another one than the claimed is no yes.
      w.host = w.approveKeyId === keyId;
      this.#settle(w);
    }
    return w.ended.promise;
  }

  openOffer(o: PairingOffer): ReturnType<PairingService['openOffer']> {
    const h = this.#h();
    if (o.approvePub !== undefined) {
      throw new XinuError('policy_blocked', 'an approval key comes only through a device that can approve');
    }
    if (o.kind !== 'mac') throw new XinuError('policy_blocked', 'a phone pairs here by a code');
    // No app on this computer is that of its owner: whoever sits here is the one who runs it.
    if (h.optional('installation')?.hosted() === true)
      throw new XinuError('unsupported', 'this bot belongs to another person, whose devices pair by a code');
    const checked = h.store.tx((t) => {
      if (this.#devices.someoneCanApprove(t)) {
        throw new XinuError('conflict', 'a paired device can approve. Add the Mac there');
      }
      const c = this.#offers.check(t, o);
      this.#offers.spend(t, o);
      return c;
    });
    const w: Waiting = {
      ...{
        pairingId: randomUUID(),
        deviceId: checked.deviceId,
        name: o.name,
        signPub: o.signPub,
        signKeyId: checked.signKeyId,
      },
      ...{ offer: o, existed: checked.existed, own: null, host: null, window: true },
      timer: h.clock.setTimer(o.expiresAt - h.clock.now(), () => this.#end(w, 'declined')),
      ended: Promise.withResolvers<Outcome>(),
    };
    for (const old of [...this.#waiting.values()])
      if (old.signKeyId === w.signKeyId) this.#end(old, 'declined');
    this.#ended.delete(w.signKeyId);
    this.#waiting.set(w.deviceId, w);
    const daemonPub = h.port('identity').publicKey();
    const digits = sixDigits(daemonPub, o.signPub);
    const { pairingId, deviceId } = w;
    return { pairingId, deviceId, daemonPub, sixDigits: digits, expiresAt: o.expiresAt };
  }

  confirmOffer(pairingId: string, hostTag: string | null): Promise<Outcome> {
    const w = this.#attempt(pairingId);
    if (w === undefined || w.offer === undefined) return Promise.resolve('declined');
    if (w.host === null) {
      w.host = hostTag !== null;
      if (hostTag !== null) w.hostTag = hostTag;
      this.#settle(w);
    }
    return w.ended.promise;
  }

  /** The key behind `/pair/status`: one that waits, or that of a device. Null for a key nobody knows. */
  keyFor(signKeyId: string): { pub: string; device: Device | null } | 'ended' | null {
    for (const w of this.#waiting.values())
      if (w.signKeyId === signKeyId) return { pub: w.signPub, device: null };
    const { device, isSilent } = this.#h().store.readTx((r) => {
      const d = this.#devices.bySignKey(r, signKeyId);
      return { device: d, isSilent: d !== null && formerOf(r, d.id) !== null };
    });
    const hasEnded = (this.#ended.get(signKeyId) ?? 0) > this.#h().clock.now();
    // A second claim for the same place that came to nothing is not answered with the first one: its keys are others.
    if (hasEnded && isSilent) return 'ended';
    if (device !== null && !device.revoked) return { pub: device.signPub, device };
    if (hasEnded) return 'ended';
    return device === null ? null : { pub: device.signPub, device };
  }

  status(d: Device | null): PairStatus {
    if (d === null) throw new XinuError('pairing_pending', 'waiting for both answers');
    if (d.revoked) throw new XinuError('device_revoked', 'this device was revoked');
    const { store } = this.#h();
    return {
      ...{ deviceId: d.id, epoch: store.head().epoch, daemonPub: this.#h().port('identity').publicKey() },
      ...(d.hostTag === null ? {} : { hostTag: d.hostTag }),
    };
  }
}
