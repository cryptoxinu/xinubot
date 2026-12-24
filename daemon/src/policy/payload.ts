import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';

/** The stored bytes of an action, read at once so that a transaction can judge them, and checked against their name. */
export function readPayload(blobs: string, sha256: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new XinuError('approval_mismatch', 'the action has no payload');
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(join(blobs, sha256));
  } catch {
    throw new XinuError('approval_mismatch', 'the payload of the action is gone');
  }
  if (sha256Hex(bytes) !== sha256)
    throw new XinuError('approval_mismatch', 'the payload is not the one that was approved');
  return bytes;
}
