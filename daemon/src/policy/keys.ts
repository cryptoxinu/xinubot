import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { verifySignature } from '@xinu/proto/signing';
import { heardFrom } from './host-view.ts';
import { hostMayApprove } from './signed-items.ts';

/**
 * Checks what an approval key signed, as it counts now (rules 14, 17 and 28): the key is active, its device is
 * enrolled and named in the body, and it is no key beside Xinu Host while the owner has that switched off.
 */
export function checkSigned(
  r: Reader,
  s: { body: string; keyId: string; signature: string },
  body: { deviceId: string; epoch: number },
): void {
  // Which keys have ended is asked of Xinu Host at each start, as this database could be an old copy.
  if (heardFrom(r) === null)
    throw new XinuError('policy_blocked', 'Xinu Host has not said yet which keys have ended');
  const row = r
    .prepare(
      `SELECT k.pub, k.state, d.id, d.state AS device, d.host_installed FROM approval_keys k
       JOIN devices d ON d.id = k.device_id WHERE k.key_id = ?`,
    )
    .get([s.keyId]);
  if (row === undefined) throw new XinuError('bad_signature', 'nobody has enrolled this approval key');
  if (row['device'] !== 'enrolled') throw new XinuError('device_revoked', 'the device was revoked');
  if (row['state'] !== 'active') throw new XinuError('bad_signature', 'this approval key is not in force');
  if (!verifySignature(s.body, s.signature, String(row['pub'])))
    throw new XinuError('bad_signature', 'the signature does not fit the body');
  if (body.deviceId !== row['id'])
    throw new XinuError('approval_mismatch', 'the body was signed for another device');
  if (row['host_installed'] === 1 && !hostMayApprove(r))
    throw new XinuError('policy_blocked', 'approving on the Mac that runs Xinu Host is switched off');
  if (body.epoch !== epochOf(r)) throw new XinuError('stale_epoch', 'signed before a restore');
}
