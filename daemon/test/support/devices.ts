import { generateKeyPairSync, sign } from 'node:crypto';
import type { DeviceChanged, DeviceRecord, Json, OwnerBody, OwnerSigned, PairingOffer } from '@xinu/proto';
import { offerProofText, parseSignedBody } from '@xinu/proto/signing';
import { epochOf } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import type { Host } from '../../src/host.ts';
import type { DeviceService, LedgerPort, OnRevoked } from '../../src/gateway/ports.ts';
import { checkSigned } from '../../src/policy/keys.ts';
import type { KeyProof } from '../../src/policy/types.ts';
import type { Tx } from '../../src/store/index.ts';
import type { PolicyTest } from './policy-start.ts';
import { type Signer, enrol, newNonce, newSigner } from './signer.ts';

/**
 * Stands for the device service of the gateway (L02) and its ledger (L34): the same writes in the same transactions.
 * The ledger is a list that outlives the database, as the copy off the host does.
 */
export class FakeDevices
  implements
    Pick<DeviceService, 'onRevoked' | 'onDisowned' | 'onVouched' | 'retell' | 'dropApproval' | 'revoke'>,
    Pick<LedgerPort, 'hostApprovalOff'>
{
  readonly ledger: string[] = [];
  #hooks: OnRevoked[] = [];
  #p: PolicyTest | null = null;

  /** For `policyStart({ wire })`. */
  wire = (h: Host): void => {
    this.#hooks = [];
    // The policy engine calls no other method of the two.
    h.provide('devices', this as unknown as DeviceService);
    h.provide('ledgerPort', this as unknown as LedgerPort);
    h.provide('ownerSigned', {
      check: <K extends OwnerBody['kind']>(t: Tx, s: OwnerSigned, kinds: readonly K[], callerId?: string) => {
        const body = parseSignedBody(s.body, kinds) as OwnerBody;
        checkSigned(t, s, body);
        if (callerId !== undefined && body.deviceId !== callerId)
          throw new XinuError('bad_signature', 'another device');
        if (body.expiresAt <= h.clock.now()) throw new XinuError('approval_expired', 'too late');
        return body as Extract<OwnerBody, { kind: K }>;
      },
    });
  };
  /** The daemon that these devices belong to. */
  of(p: PolicyTest): PolicyTest {
    this.#p = p;
    return p;
  }
  get #test(): PolicyTest {
    if (this.#p === null) throw new Error('call of() first');
    return this.#p;
  }

  /** Nobody taps here. */
  onDisowned(): void {}
  onVouched(): void {}
  retell(): string[] {
    return [];
  }
  onRevoked(fn: OnRevoked): void {
    this.#hooks.push(fn);
  }
  hostApprovalOff(_: Tx, itemId: string): void {
    this.ledger.push(`off ${itemId}`);
  }

  dropApproval(deviceId: string, keyId: string, by: string, hostInstalled?: true): void {
    // As the real one: only that Mac itself says that Xinu Host is on it.
    if (hostInstalled === true && by !== deviceId)
      throw new XinuError('policy_blocked', 'only the Mac itself says that Xinu Host is on it');
    this.#test.tx((t) => this.#retire(t, deviceId, [keyId], 'dropped'));
  }
  revoke(deviceId: string): void {
    const p = this.#test;
    p.tx((t) => {
      const keys = t.prepare('SELECT key_id FROM approval_keys WHERE device_id = ?').all([deviceId]);
      t.prepare("UPDATE devices SET state = 'revoked', revoked_at = ? WHERE id = ?").run([
        ...[p.clock.now(), deviceId],
      ]);
      this.#retire(
        ...([t, deviceId] as const),
        keys.map((k) => String(k['key_id'])),
        'revoked',
      );
    });
  }
  #retire(t: Tx, deviceId: string, keyIds: string[], why: string): void {
    for (const id of keyIds) {
      t.prepare(
        "UPDATE approval_keys SET state = 'retired', retired_why = ?, retired_at = ? WHERE key_id = ?",
      ).run([why, this.#test.clock.now(), id]);
      this.ledger.push(`key ${id}`);
    }
    for (const fn of this.#hooks) fn(t, deviceId, { approvalOnly: why !== 'revoked', keyIds });
    this.#changed(t, deviceId, why === 'revoked' ? 'revoked' : 'approval_key_dropped');
  }
  #changed(t: Tx, id: string, change: DeviceChanged['change']): void {
    const row = t.prepare('SELECT * FROM devices WHERE id = ?').get([id]);
    const active = t
      .prepare("SELECT 1 AS n FROM approval_keys WHERE device_id = ? AND state = 'active'")
      .get([id]);
    const device: DeviceRecord = {
      ...{ id, name: String(row?.['name']), kind: 'mac', state: row?.['state'] as DeviceRecord['state'] },
      ...{ canApprove: active !== undefined, hostInstalled: row?.['host_installed'] === 1 },
      presence: 'offline',
    };
    t.append({ type: 'device.changed', payload: { device, change } });
  }

  /** Enrols a Mac with the signature of `by`, as `/devices/enrol` does. `for`: a new key of a device that is there. */
  enrol(by: Signer, name: string, o: { for?: Signer; hostInstalled?: boolean } = {}): KeyProof & Signer {
    const p = this.#test;
    const deviceId = o.for?.deviceId ?? p.newId('dev');
    const s = newSigner(deviceId);
    const now = p.clock.now();
    const own = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { x = '', y = '' } = own.publicKey.export({ format: 'jwk' });
    const point = [Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
    const offer: PairingOffer = {
      ...{ v: 1, offerId: `offer-${s.keyId}`, name, kind: 'mac', approvePub: s.pub, proof: '' },
      ...{ signPub: Buffer.concat(point).toString('base64url'), hostInstalled: o.hostInstalled === true },
      ...{ issuedAt: now, expiresAt: now + 120_000 },
    };
    offer.proof = sign('sha256', Buffer.from(offerProofText(offer)), {
      ...{ key: own.privateKey, dsaEncoding: 'ieee-p1363' },
    }).toString('base64url');
    const { offerId, signPub, hostInstalled, issuedAt: offerIssuedAt, expiresAt: offerExpiresAt } = offer;
    const owner = by.sign({
      ...{ v: 1, kind: 'device', expiresAt: now + 60_000, epoch: p.read(epochOf), deviceId: by.deviceId },
      ...{ nonce: newNonce(), offerId, offerIssuedAt, offerExpiresAt, name, deviceKind: 'mac', signPub },
      ...{ approvePub: s.pub, hostInstalled },
    });
    const old = o.for;
    p.tx((t) => {
      enrol(t, s, {
        ...{ at: now, hostInstalled, state: 'pending', owner: { ...owner }, offer: offer as unknown as Json },
        ...(old === undefined ? {} : { replaces: old.keyId }),
      });
    });
    return { ...s, ...{ owner, offer } };
  }

  /** The first request of the new device: its key counts from now on, and the one it replaces no longer does. */
  signIn(s: Signer): void {
    const p = this.#test;
    p.tx((t) => {
      const row = t.prepare('SELECT replaces FROM approval_keys WHERE key_id = ?').get([s.keyId]);
      const old = row?.['replaces'];
      if (typeof old === 'string') this.#retire(t, s.deviceId, [old], 'replaced');
      t.prepare("UPDATE approval_keys SET state = 'active', activated_at = ? WHERE key_id = ?").run([
        ...[p.clock.now(), s.keyId],
      ]);
      this.#changed(t, s.deviceId, 'approval_key_replaced');
    });
  }
}
