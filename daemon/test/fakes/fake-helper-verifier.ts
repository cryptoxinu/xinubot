import type { ActionContent, GrantBody, Json, SignedAuthority, Subject } from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  offerProofText,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import type { TrustChange } from '../../src/policy/types.ts';

const GRANT_AGE_MS = 30 * 24 * 60 * 60_000;

/** The operation that the helper is about to do, as it knows it and not as it was told. */
export interface Expected {
  tool: string;
  operation: string;
  acceptsGrant: boolean;
  subject: (c: ActionContent, payload: Uint8Array) => Subject | null;
}
interface Request {
  content: ActionContent;
  payload: Uint8Array;
  authority: SignedAuthority | null;
}
interface Key {
  pub: string;
  deviceId: string;
  state: 'active' | 'pending' | 'retired';
}

const refuse = (code: 'bad_signature' | 'approval_mismatch' | 'approval_expired', why: string): never => {
  throw new XinuError(code, why);
};

/**
 * Stands for the helper and for a node (L08, "Helper checks", rules 15 to 17 and 28): it holds keys of its own and
 * believes nothing that the daemon says unless a key it holds has signed it. All that the daemon can do is take away.
 */
export class FakeHelper {
  readonly machine: string;
  epoch: number;
  /** All that arrived, in order. */
  readonly heard: TrustChange[] = [];
  /** The enrolments it would not take, with the reason. */
  readonly refused: { keyId: string; code: string }[] = [];
  /** Set to make the next `take` fail as a lost connection does. */
  broken = false;
  readonly #keys = new Map<string, Key>();
  readonly #revokedDevices = new Set<string>();
  readonly #revokedGrants = new Set<string>();
  readonly #used = new Set<string>();
  readonly #uses = new Map<string, number>();

  constructor(o: { machine?: string; epoch: number }) {
    this.machine = o.machine ?? 'host';
    this.epoch = o.epoch;
  }

  /** The owner compared the fingerprint and touched the sensor at this machine. */
  confirm(k: { keyId: string; pub: string; deviceId: string }): void {
    if (this.#keys.get(k.keyId)?.state === 'retired') return refuse('bad_signature', 'a retired key');
    this.#keys.set(k.keyId, { pub: k.pub, deviceId: k.deviceId, state: 'active' });
  }

  stateOf = (keyId: string): Key['state'] | null => this.#keys.get(keyId)?.state ?? null;
  knows = (grantId: string): boolean => this.#revokedGrants.has(grantId);

  /** An enrolment that it refuses counts as answered; only a lost connection rejects. */
  take = (c: TrustChange): Promise<void> => {
    if (this.broken) return Promise.reject(new XinuError('tool_failed', 'the connection is gone'));
    this.heard.push(c);
    if (c.kind === 'grant_revoked') this.#revokedGrants.add(c.grantId);
    else if (c.kind === 'key_retired') this.#retire(c.keyId, c.activates);
    else if (c.kind === 'device_revoked') {
      this.#revokedDevices.add(c.deviceId);
      for (const id of c.keyIds) this.#retire(id);
    } else if (c.kind === 'device_enrol') {
      try {
        this.#enrol(c);
      } catch (e) {
        this.refused.push({ keyId: c.keyId, code: (e as XinuError).code });
      }
    }
    return Promise.resolve();
  };

  #retire(keyId: string, activates?: string): void {
    const k = this.#keys.get(keyId);
    // One that it never held is remembered too, so that it cannot come later.
    this.#keys.set(keyId, { pub: k?.pub ?? '', deviceId: k?.deviceId ?? '', state: 'retired' });
    const next = activates === undefined ? undefined : this.#keys.get(activates);
    if (next?.state === 'pending') next.state = 'active';
  }

  #enrol(c: Extract<TrustChange, { kind: 'device_enrol' }>): void {
    const there = this.#keys.get(c.keyId);
    if (there !== undefined && there.state !== 'retired') return;
    if (there !== undefined || this.#revokedDevices.has(c.deviceId))
      throw new XinuError('device_revoked', 'this key was in use before');
    const signer = this.#keys.get(c.owner.keyId);
    if (signer?.state !== 'active' || !verifySignature(c.owner.body, c.owner.signature, signer.pub))
      return refuse('bad_signature', 'no key that is known here has signed this');
    const body = parseSignedBody(c.owner.body, ['device']);
    if (body.epoch !== this.epoch) throw new XinuError('stale_epoch', 'signed before a restore');
    const { offer } = c;
    const same =
      body.offerId === offer.offerId &&
      body.name === offer.name &&
      body.deviceKind === offer.kind &&
      body.signPub === offer.signPub &&
      body.approvePub === offer.approvePub &&
      JSON.stringify(body.link) === JSON.stringify(offer.link) &&
      body.hostInstalled === offer.hostInstalled;
    const { approvePub } = offer;
    if (!same || approvePub === undefined || signer.deviceId === c.deviceId)
      return refuse('approval_mismatch', 'the offer is another one than was signed');
    if (!verifySignature(offerProofText(offer), offer.proof, offer.signPub))
      return refuse('bad_signature', 'the new device has not signed the offer');
    const isReplacement = [...this.#keys.values()].some(
      (k) => k.deviceId === c.deviceId && k.state === 'active',
    );
    this.#keys.set(c.keyId, {
      ...{ pub: approvePub, deviceId: c.deviceId, state: isReplacement ? 'pending' : 'active' },
    });
  }

  /** The helper column of the table, in full. Throws unless this may be done here and now. */
  verify(r: Request, op: Expected, now: number): { use(): void } {
    const { content, payload, authority } = r;
    if (authority === null) return refuse('approval_mismatch', 'nobody has signed this');
    const key = this.#keys.get(authority.keyId);
    if (key?.state !== 'active' || !verifySignature(authority.body, authority.signature, key.pub))
      return refuse('bad_signature', 'no key that is known here has signed this');
    if (content.tool !== op.tool || content.operation !== op.operation || content.machine !== this.machine)
      return refuse('approval_mismatch', 'this is for another operation or machine');
    if (content.payloadSha256 !== sha256Hex(payload))
      return refuse('approval_mismatch', 'this is another payload');
    const body = parseSignedBody(authority.body, ['approval', 'grant']);
    if (body.epoch !== this.epoch) throw new XinuError('stale_epoch', 'signed before a restore');
    if (body.deviceId !== key.deviceId) return refuse('approval_mismatch', 'this is for another device');
    if (body.kind === 'grant') return this.#grant(body, r, op, now);
    if (body.digest !== actionDigest(content) || body.decision === 'never')
      return refuse('approval_mismatch', 'this is another action');
    if (body.expiresAt <= now) return refuse('approval_expired', 'the approval has expired');
    const nonce = `${authority.keyId} ${body.nonce}`;
    const once = (): void => {
      if (this.#used.has(nonce)) throw new XinuError('conflict', 'the approval was used');
    };
    once();
    return {
      use: () => {
        once();
        this.#used.add(nonce);
      },
    };
  }

  #grant(g: GrantBody, r: Request, op: Expected, now: number): { use(): void } {
    const { content, payload } = r;
    if (!op.acceptsGrant || this.#revokedGrants.has(g.grantId))
      throw new XinuError('policy_blocked', 'no grant is taken for this');
    if (now - g.issuedAt > GRANT_AGE_MS || g.notAfter <= now)
      return refuse('approval_expired', 'the grant is too old');
    const subject = op.subject(content, payload);
    const same =
      g.tool === content.tool &&
      g.operation === content.operation &&
      g.binding === content.binding &&
      g.bot === content.bot &&
      g.space === content.space &&
      subject !== null &&
      canonicalJson(subject as unknown as Json) === canonicalJson(g.subject as unknown as Json);
    if (!same) return refuse('approval_mismatch', 'the grant is for something else');
    const spare = (): void => {
      if ((this.#uses.get(g.grantId) ?? 0) >= (g.maxUses ?? Infinity))
        throw new XinuError('conflict', 'the grant is used up');
    };
    spare();
    return {
      use: () => {
        spare();
        this.#uses.set(g.grantId, (this.#uses.get(g.grantId) ?? 0) + 1);
      },
    };
  }
}
