import type { VaultAsk, VaultWord } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { parseVaultAsk, verifySignature } from '@xinu/proto/signing';
import { metaOf } from '../backup/claim.ts';
import { epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { canApprove, dropWrap, isPoint, lockOf } from './setup.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

function read(ask: VaultWord): VaultAsk {
  try {
    return parseVaultAsk(ask.body);
  } catch {
    throw new XinuError('invalid_argument', 'this is no question of a device');
  }
}

/**
 * A device has a vault key that nothing is sealed for: it was paired just now, or the faces on it changed. Its question
 * waits here for another device or the paper key. What was sealed for its former key opens nothing any more. True: it
 * opens the vault already.
 */
export function noteAsk(t: Tx, deviceId: string, word: VaultWord, clock: Clock): boolean {
  const ask = read(word);
  const row = t.prepare("SELECT sign_pub FROM devices WHERE id = ? AND state = 'enrolled'").get([deviceId]);
  if (ask.deviceId !== deviceId || !isPoint(ask.vaultPub))
    throw new XinuError('invalid_argument', 'a device asks for itself, with a key of its own');
  if (row === undefined || !verifySignature(word.body, word.signature, String(row['sign_pub'])))
    throw new XinuError('bad_signature', 'the question is not signed by the device');
  if (ask.epoch !== epochOf(t)) throw new XinuError('stale_epoch', 'signed before a restore');
  if (!canApprove(t, deviceId))
    throw new XinuError('policy_blocked', 'only a device that approves opens the vault');
  if (lockOf(t, deviceId)?.key === keyIdOf(ask.vaultPub)) return true;
  dropWrap(t, deviceId, clock.now());
  t.prepare(
    `INSERT INTO vault_asks (device_id, vault_pub, ask, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (device_id)
     DO UPDATE SET vault_pub = excluded.vault_pub, ask = excluded.ask, created_at = excluded.created_at`,
  ).run([
    deviceId,
    ask.vaultPub,
    JSON.stringify({ body: word.body, signature: word.signature }),
    clock.now(),
  ]);
  return false;
}

/** The questions that wait, the oldest first. Xinu Host checks each with the key it knows from the pairing. */
export const asksIn = (r: Reader): { deviceId: string; ask: VaultWord }[] =>
  r
    .prepare('SELECT device_id, ask FROM vault_asks ORDER BY created_at, device_id LIMIT 50')
    .all()
    .map((x) => ({ deviceId: String(x['device_id']), ask: JSON.parse(String(x['ask'])) as VaultWord }));

/** What Xinu Host had of the vault when it was last asked: the owner's key or none. Null: nobody knows yet. */
export const HOST_KEY = 'vault_host_key';
export function hostHas(r: Reader, ownerPub: string | undefined): 'same' | 'none' | 'other' | null {
  const known = metaOf(r, HOST_KEY);
  if (known === null || (known === '' && ownerPub === undefined)) return null;
  if (known === '') return 'none';
  return known === ownerPub ? 'same' : 'other';
}
