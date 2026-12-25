import { successorProof } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { LedgerPort } from './ports.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The secret of a device, once and for as long as it is paired. The same again changes nothing. */
export function keepSecret(t: Tx, deviceId: string, secret: string): void {
  const there = t.prepare('SELECT continuity FROM devices WHERE id = ?').get([deviceId])?.['continuity'];
  if (there === secret) return;
  // Whoever holds a session for a moment could else put a secret of its own in the place of the owner's.
  if (there !== null) throw new XinuError('conflict', 'this device has given its secret');
  t.prepare('UPDATE devices SET continuity = ? WHERE id = ?').run([secret, deviceId]);
}

/**
 * What tells a device that this daemon is the restored one it was paired with: a proof for each device whose trust a
 * restore alone has ended. Only the ledger knows which those are, and a device that the owner ended is none of them.
 * Before a restore there are none. The caller is not known, and learns no more than how many there are.
 */
export function successorProofs(
  r: Reader,
  o: { ledger: LedgerPort | null; nonce: string; daemonKeyHash: string },
): string[] {
  const { ledger, nonce, daemonKeyHash } = o;
  if (ledger === null) return [];
  return r
    .prepare(
      "SELECT id, sign_key_id, continuity FROM devices WHERE state = 'revoked' AND continuity IS NOT NULL",
    )
    .all()
    .filter((d) => !ledger.revoked(String(d['id']), String(d['sign_key_id'])))
    .map((d) => successorProof(Buffer.from(String(d['continuity']), 'base64url'), { nonce, daemonKeyHash }))
    .toSorted();
}
