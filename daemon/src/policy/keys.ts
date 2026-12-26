import type { DeviceKind } from '@xinu/proto';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { requireTheirs } from '../gateway/held.ts';
import { verifySignature } from '@xinu/proto/signing';
import { heardFrom, isSilent } from './host-view.ts';
import { hostMayApprove } from './signed-items.ts';

const SILENT = 'Xinu Host is not answering. Nothing was changed. Try again in a minute.';
/** Before something that lets more happen is put in force: Xinu Host has to hear of it, or it would not count. */
export function requireHost(r: Reader): void {
  if (isSilent(r)) throw new XinuError('policy_blocked', SILENT, { reason: 'host_silent' });
}

/**
 * Checks what an approval key signed, as it counts now (rules 14, 17 and 28): the key is active, its device is
 * enrolled, named in the body and known to be the owner's (R-541), and it is no key beside Xinu Host while the owner has that switched off. `onlyCloses`:
 * what was signed can only take away, so it holds although nobody can say yet which keys have ended.
 */
export function checkSigned(
  r: Reader,
  s: { body: string; keyId: string; signature: string },
  body: { deviceId: string; epoch: number },
  { onlyCloses = false }: { onlyCloses?: boolean } = {},
): void {
  // Which keys have ended is asked of Xinu Host at each start, as this database could be an old copy.
  if (heardFrom(r) === null && !onlyCloses) requireHost(r);
  const row = r
    .prepare(
      `SELECT k.pub, k.state, d.id, d.kind, d.state AS device, d.host_installed FROM approval_keys k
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
  requireTheirs(r, { id: body.deviceId, kind: row['kind'] as DeviceKind });
  if (row['host_installed'] === 1 && !hostMayApprove(r))
    throw new XinuError('policy_blocked', 'approving on the Mac that runs Xinu Host is switched off');
  if (body.epoch !== epochOf(r)) throw new XinuError('stale_epoch', 'signed before a restore');
}
