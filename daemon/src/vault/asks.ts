import type { VaultAsk, VaultKeysResult, VaultWord } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { parseVaultAsk, verifySignature } from '@xinu/proto/signing';
import { metaOf, putMeta } from '../backup/claim.ts';
import { epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Clock } from '../ports.ts';
import type { SqlDriver, Store, Tx } from '../store/index.ts';
import { PAPER, canApprove, dropWrap, isPoint, lockOf, openers, tellOpeners, wasSetUp } from './setup.ts';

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
  const isKnown = t
    .prepare('SELECT 1 FROM vault_asks WHERE device_id = ? AND vault_pub = ?')
    .get([deviceId, ask.vaultPub]);
  if (isKnown === undefined) tellOpeners(t, 'asked');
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

/** What Xinu Host had of the vault when it was last asked: the owner's key and the paper key, each or none. */
const HOST_KEY = 'vault_host_key';
const HOST_PAPER = 'vault_host_paper';
type Halves = Pick<VaultKeysResult, 'ownerPub' | 'recoveryPub'>;

export function noteHost(store: Store, { ownerPub = '', recoveryPub = '' }: Halves, now: number): void {
  const said = [
    [HOST_KEY, ownerPub],
    [HOST_PAPER, recoveryPub],
  ] as const;
  if (store.readTx((r) => said.every(([key, pub]) => metaOf(r, key) === pub))) return;
  store.tx((t) => {
    for (const [key, pub] of said) putMeta(t, key, pub, now);
  });
}
/** After a restore nobody knows what the Xinu Host of now holds. */
export function forgetHost(t: Tx, now: number): void {
  for (const key of [HOST_KEY, HOST_PAPER]) putMeta(t, key, null, now);
}

/** Null: nobody knows yet. */
export function hostHas(r: Reader, ownerPub: string | undefined): 'same' | 'none' | 'other' | null {
  const known = metaOf(r, HOST_KEY);
  if (known === null || (known === '' && ownerPub === undefined)) return null;
  if (known === '') return 'none';
  return known === ownerPub ? 'same' : 'other';
}

/**
 * Whether the vault was ever set up, also by a daemon whose data are gone: Xinu Host still has the owner's key then. A
 * set-up whose answer is still awaited does not count.
 */
export const wasBegun = (r: Reader): boolean =>
  wasSetUp(r) ||
  (hostHas(r, undefined) === 'other' && r.prepare('SELECT 1 FROM vault_keys LIMIT 1').get() === undefined);

/** Whether the paper key of now opens the vault, or waits until a device lets it in. Null: nobody knows yet. */
export function paperIs(r: Reader): 'ready' | 'waits' | 'none' | null {
  const known = metaOf(r, HOST_PAPER);
  if (known === null || known === '') return known === null ? null : 'none';
  return lockOf(r, PAPER)?.key === keyIdOf(known) ? 'ready' : 'waits';
}

/**
 * Whether somebody opens what is sealed for the owner's key: a device, or the paper key of now. One that was replaced and
 * never let in opens nothing, and while nobody knows which one holds, nothing is closed for it.
 */
export const isOpened = (r: Reader): boolean => openers(r).length > 0 || paperIs(r) === 'ready';

/**
 * Whether the vault is set up and nobody can open it any more, so that only a new key helps. A device counts for as long as
 * its key that approves is in force, also while the owner is still asked whether it is theirs. Where the paper key was let
 * in and nobody knows of another one since, typing it may open the vault, so that is not closed either, and while a new key
 * waits it is not decided.
 */
export const isClosed = (r: Reader): boolean =>
  wasBegun(r) &&
  metaOf(r, 'vault_rekey') === null &&
  r
    .prepare(
      `SELECT 1 FROM vault_keys v JOIN devices d ON d.id = v.recipient AND d.state = 'enrolled'
       JOIN approval_keys k ON k.device_id = d.id AND k.key_id = v.approval_key AND k.state = 'active'
       WHERE v.state = 'in_force' LIMIT 1`,
    )
    .get() === undefined &&
  (lockOf(r, PAPER) === null || paperIs(r) === 'waits');

/** Which paper key Xinu Host has now, where no device opens the vault and all hangs on the paper. */
export async function checkPaper(store: Store, helper: Helper | null, clock: Clock): Promise<void> {
  if (helper === null || !store.readTx((r) => openers(r).length === 0 && lockOf(r, PAPER) !== null)) return;
  noteHost(store, await helper.call('vault.keys', {}), clock.now());
}
