import type { DeviceKind, OwnerBody, OwnerSigned } from '@xinu/proto';
import { parseSignedBody, verifySignature } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { epochOf, readMeta, writeMeta } from './meta.ts';
import { requireTheirs } from './held.ts';
import type { HostApproval, OwnerSignedCheck } from './ports.ts';

type Kind = OwnerBody['kind'];

/** Checks what the owner signed on a device (rule 13), and spends its nonce in the caller's transaction. */
export class OwnerSignedBodies implements OwnerSignedCheck {
  readonly #clock: Clock;
  readonly #host: () => HostApproval | null;

  constructor(o: { clock: Clock; hostApproval: () => HostApproval | null }) {
    this.#clock = o.clock;
    this.#host = o.hostApproval;
  }

  check<K extends Kind>(
    t: Tx,
    s: OwnerSigned,
    kinds: readonly K[],
    callerId?: string,
  ): Extract<OwnerBody, { kind: K }> {
    const body = this.verify(t, s, kinds, callerId);
    this.spend(t, s, body);
    return body;
  }

  /** It counts no second time. In the transaction of what it was signed for. */
  spend(t: Tx, s: OwnerSigned, body: OwnerBody): void {
    const now = this.#clock.now();
    const kept = Object.entries(readMeta<Record<string, number>>(t, 'owner_nonces', {})).filter(
      ([, until]) => until >= now,
    );
    writeMeta(t, 'owner_nonces', { ...Object.fromEntries(kept), [nonceOf(s, body)]: body.expiresAt }, now);
  }

  /**
   * The same check of a body that was signed with the key which the code of the device opens (R-703). That key is good for
   * `unlock` alone: whoever knows the code of a phone can approve nothing with it.
   */
  verifyCode(
    t: Pick<Tx, 'prepare'>,
    s: OwnerSigned,
    device: { id: string; kind: DeviceKind; codePub: string },
  ): Extract<OwnerBody, { kind: 'unlock' }> {
    const body = readBody(s, ['unlock']);
    if (!verifySignature(s.body, s.signature, device.codePub))
      throw new XinuError('bad_signature', 'the signature does not fit the body');
    requireTheirs(t, device);
    this.#requireNow(t, s, body, device.id);
    return body;
  }

  /** The same without spending the nonce: for a route that has slow work to do before its transaction. */
  verify<K extends Kind>(
    t: Pick<Tx, 'prepare'>,
    s: OwnerSigned,
    kinds: readonly K[],
    callerId?: string,
  ): Extract<OwnerBody, { kind: K }> {
    const row = t
      .prepare(
        `SELECT k.pub, k.state, d.id, d.kind, d.state AS device_state, d.host_installed FROM approval_keys k
         JOIN devices d ON d.id = k.device_id WHERE k.key_id = ?`,
      )
      .get([s.keyId]);
    const known = row?.['state'] === 'active' && row['device_state'] === 'enrolled';
    const body = readBody(s, kinds);
    if (!known || (callerId !== undefined && row['id'] !== callerId)) {
      throw new XinuError('bad_signature', 'this approval key is not in force on this device');
    }
    if (!verifySignature(s.body, s.signature, String(row['pub']))) {
      throw new XinuError('bad_signature', 'the signature does not fit the body');
    }
    // One device lets in another as before: that one is asked about too, and goes with it.
    if (body.kind !== 'device') requireTheirs(t, { id: String(row['id']), kind: row['kind'] as DeviceKind });
    if (row['host_installed'] === 1 && this.#host()?.allowed() !== true) {
      throw new XinuError('policy_blocked', 'approving on the Mac that runs Xinu Host is switched off');
    }
    this.#requireNow(t, s, body, String(row['id']));
    return body;
  }

  #requireNow(t: Pick<Tx, 'prepare'>, s: OwnerSigned, body: OwnerBody, deviceId: string): void {
    if (body.deviceId !== deviceId) {
      throw new XinuError('approval_mismatch', 'the body was signed for another device');
    }
    if (body.epoch !== epochOf(t)) throw new XinuError('stale_epoch', 'signed before a restore');
    if (body.expiresAt <= this.#clock.now()) throw new XinuError('approval_expired', 'the time is over');
    if (nonceOf(s, body) in readMeta<Record<string, number>>(t, 'owner_nonces', {})) {
      throw new XinuError('conflict', 'this signature was used before');
    }
  }
}

const nonceOf = (s: OwnerSigned, body: OwnerBody): string => `${s.keyId} ${body.nonce}`;

function readBody<K extends Kind>(s: OwnerSigned, kinds: readonly K[]): Extract<OwnerBody, { kind: K }> {
  try {
    return parseSignedBody(s.body, kinds);
  } catch {
    throw new XinuError(
      'approval_mismatch',
      `the route takes a signed body of the kind ${kinds.join(' or ')}`,
    );
  }
}
