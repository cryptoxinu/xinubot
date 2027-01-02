import type { OwnerBody, OwnerKeyWrap, VaultHolder, VaultOpeners } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { metaOf } from '../backup/claim.ts';
import { XinuError } from '../errors.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { SqlDriver, Tx } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
type Setup = Extract<OwnerBody, { kind: 'vault_setup' }>;
type Further = Extract<OwnerBody, { kind: 'vault_device' }>;
interface Parts {
  clock: Clock;
  audit: AuditSink;
}

/** Tells every device that who opens the vault, or asks to, has changed: nothing else makes them read the list again. */
export const tellOpeners = (t: Tx, change: VaultOpeners['change']): void =>
  void t.append({ type: 'vault.openers', payload: { change } });

/** The public half of the owner's key that is in force, and its count. */
export function ownerKeyOf(r: Reader): { pub: string; generation: number } | null {
  const row = r
    .prepare(
      "SELECT owner_pub, generation FROM vault_keys WHERE state = 'in_force' ORDER BY generation DESC LIMIT 1",
    )
    .get();
  return row === undefined ? null : { pub: String(row['owner_pub']), generation: Number(row['generation']) };
}

/** Whether the vault was ever set up here, also once nobody opens it any more. */
export const wasSetUp = (r: Reader): boolean =>
  r.prepare("SELECT 1 FROM vault_keys WHERE state <> 'waiting' LIMIT 1").get() !== undefined;

/** Whether a set-up was handed to Xinu Host and nobody wrote down what became of it. */
export const setupWaits = (r: Reader): boolean =>
  metaOf(r, 'vault_rekey') === null &&
  r.prepare("SELECT 1 FROM vault_keys WHERE state = 'waiting' LIMIT 1").get() !== undefined;

/** The name of the paper key among those who open the vault. */
export const PAPER = 'recovery';

/**
 * What this device opens the vault with, and the id of its key that this was made for, or null. A device whose face is no
 * longer the one that was enrolled does not approve and opens nothing either, whatever wrap lies here (VK-3), nor does one
 * that the owner is still asked about (R-541). A wrap belongs to the approval key that the device had when it was let in:
 * with a new one the device has a new vault key too, which this wrap is not for.
 */
export function lockOf(r: Reader, recipient: string): { wrap: string; key: string } | null {
  const row = r
    .prepare(
      `SELECT wrap, key_id FROM vault_keys v WHERE recipient = ?1 AND state = 'in_force' AND (recipient = '${PAPER}' OR
         EXISTS (SELECT 1 FROM approval_keys k JOIN devices d ON d.id = k.device_id
           WHERE k.device_id = v.recipient AND k.key_id = v.approval_key AND k.state = 'active' AND d.is_owners = 1))
       ORDER BY generation DESC LIMIT 1`,
    )
    .get([recipient]);
  return row === undefined ? null : { wrap: String(row['wrap']), key: String(row['key_id']) };
}
export const wrapFor = (r: Reader, recipient: string): string | null => lockOf(r, recipient)?.wrap ?? null;

/** The owner's key as the paper key opens it, if it was ever let in. */
export function paperLock(r: Reader): { ownerPub: string; wrap: string } | null {
  const [now, lock] = [ownerKeyOf(r), lockOf(r, PAPER)];
  return now === null || lock === null ? null : { ownerPub: now.pub, wrap: lock.wrap };
}

/** The devices that open the vault now, or with the key that waits: each approves, and holds that key of the owner. */
export const openers = (r: Reader, key: 'in_force' | 'waiting' = 'in_force'): string[] =>
  r
    .prepare(
      `SELECT v.recipient FROM vault_keys v JOIN devices d ON d.id = v.recipient
       JOIN approval_keys k ON k.device_id = d.id AND k.key_id = v.approval_key
       WHERE v.state = ? AND d.state = 'enrolled' AND d.is_owners = 1 AND k.state = 'active' ORDER BY v.recipient`,
    )
    .all([key])
    .map((x) => String(x['recipient']));

/**
 * Everybody who opens the vault now, so who gets a new key. Whoever holds the owner's key checks each `proof`. One that
 * does not approve now, or that the owner is asked about again, would be refused with it, and the whole change with that.
 */
export function holdersOf(r: Reader): VaultHolder[] {
  const those = new Set([PAPER, ...openers(r)]);
  return r
    .prepare(
      `SELECT recipient, vault_pub, proof FROM vault_keys
       WHERE state = 'in_force' AND vault_pub IS NOT NULL AND proof IS NOT NULL ORDER BY recipient`,
    )
    .all()
    .map((x) => ({
      ...{ recipient: String(x['recipient']), vaultPub: String(x['vault_pub']), proof: String(x['proof']) },
    }))
    .filter((x) => those.has(x.recipient));
}

/** Whether a device that is gone had the key that the vault still has. Nothing but a new key takes that back from it. */
export const hadKey = (r: Reader, deviceId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM vault_keys WHERE recipient = ? AND state = 'revoked'
         AND generation = (SELECT max(generation) FROM vault_keys WHERE state <> 'waiting')`,
    )
    .get([deviceId]) !== undefined;

/** The key that this device approves with now, or null. */
function approvalKeyOf(r: Reader, deviceId: string): string | null {
  const row = r
    .prepare(
      `SELECT k.key_id FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE d.id = ? AND d.state = 'enrolled' AND d.is_owners = 1 AND k.state = 'active'`,
    )
    .get([deviceId]);
  return row === undefined ? null : String(row['key_id']);
}
export const canApprove = (r: Reader, deviceId: string): boolean => approvalKeyOf(r, deviceId) !== null;

/** Whether somebody has the vault's key who may not open it now: a device that is gone, or one that no longer approves. */
export const isKeyLost = (r: Reader): boolean =>
  r
    .prepare(
      `SELECT recipient FROM vault_keys WHERE state <> 'waiting' AND recipient <> '${PAPER}'
         AND generation = (SELECT max(generation) FROM vault_keys WHERE state <> 'waiting')`,
    )
    .all()
    .some((x) => !canApprove(r, String(x['recipient'])));

export function addWrap(
  t: Tx,
  w: OwnerKeyWrap,
  of: { pub: string; generation: number; state: 'waiting' | 'in_force'; clock: Clock },
): void {
  const keyId = isPoint(w.vaultPub) ? keyIdOf(w.vaultPub) : null;
  if (keyId === null) throw new XinuError('invalid_argument', 'this is no key of a device');
  const approvalKey = w.deviceId === PAPER ? null : approvalKeyOf(t, w.deviceId);
  if (w.deviceId !== PAPER && approvalKey === null)
    throw new XinuError('policy_blocked', 'only a device that approves opens the vault');
  t.prepare(
    `INSERT INTO vault_keys (recipient, key_id, vault_pub, approval_key, wrap, proof, owner_pub, generation, state,
       created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (recipient, owner_pub) DO UPDATE SET key_id = excluded.key_id,
       vault_pub = excluded.vault_pub, approval_key = excluded.approval_key, wrap = excluded.wrap, proof = excluded.proof, state = excluded.state,
       created_at = excluded.created_at, revoked_at = NULL`,
  ).run([
    ...[w.deviceId, keyId, w.vaultPub, approvalKey, w.wrap, w.proof],
    ...[of.pub, of.generation, of.state, of.clock.now()],
  ]);
}

/**
 * The wraps of a new owner's key, before Xinu Host hears of it: a stop in between leaves a wrap that nobody needs, and
 * never a key in use that nobody can open. `known`: this key is in force already. A vault begins only together with the
 * paper key that Xinu Host has now, `recoveryPub`: with one device alone, a lost phone or a new face would close it for good.
 */
export function noteSetup(
  t: Tx,
  body: Setup,
  clock: Clock,
  recoveryPub: string | undefined,
): 'waits' | 'known' {
  const now = ownerKeyOf(t);
  if (now !== null && now.pub !== body.ownerPub)
    throw new XinuError('conflict', 'The vault is set up already.');
  if (!body.wraps.some((w) => w.deviceId === body.deviceId))
    throw new XinuError('invalid_argument', 'the device that sets the vault up must be able to open it');
  if (now !== null) {
    // A repeat, or a Mac that has no key of the owner yet. Nothing here can tell whether a new wrap opens anything, so a
    // device that is not let in hears it, and not that all is well.
    if (!body.wraps.every((w) => isPoint(w.vaultPub) && lockOf(t, w.deviceId)?.key === keyIdOf(w.vaultPub)))
      throw new XinuError(
        'needs_device',
        'The vault is set up, but this device cannot open it yet. Let it in from a device that can, or type your recovery key at your Mac.',
      );
    return 'known';
  }
  if (metaOf(t, 'vault_rekey') !== null)
    throw new XinuError('conflict', 'The key of the vault is just changing. Try again.');
  const paper = body.wraps.filter((w) => w.deviceId === PAPER);
  if (recoveryPub === undefined || paper.length === 0)
    throw new XinuError(
      'policy_blocked',
      'The vault is set up only together with your recovery key. Make one in Xinu Host on your Mac first.',
    );
  if (paper.some((w) => w.vaultPub !== recoveryPub))
    throw new XinuError('conflict', 'Your recovery key was changed a moment ago. Try again.');
  for (const w of body.wraps) addWrap(t, w, { pub: body.ownerPub, generation: 1, state: 'waiting', clock });
  return 'waits';
}

/** Xinu Host has this key: what was written for it holds, and what was written for another one is for nothing. */
export function inUse(t: Tx, ownerPub: string, o: Parts & { by: string }): 'new' | 'known' | 'lost' {
  if (ownerKeyOf(t)?.pub === ownerPub) return 'known';
  const { changes } = t
    .prepare("UPDATE vault_keys SET state = 'in_force' WHERE owner_pub = ? AND state = 'waiting'")
    .run([ownerPub]);
  if (changes === 0) return 'lost';
  t.prepare("DELETE FROM vault_keys WHERE state = 'waiting'").run([]);
  o.audit.append(t, { kind: 'vault', body: { what: 'set_up', by: o.by } });
  tellOpeners(t, 'new_key');
  return 'new';
}

/** Xinu Host has said no, so this key is nobody's. */
export function dropSetup(t: Tx, ownerPub: string): void {
  t.prepare("DELETE FROM vault_keys WHERE owner_pub = ? AND state = 'waiting'").run([ownerPub]);
}

/** One more device of the owner may open the vault. The one that signs opened the owner's key for it. */
export function addDevice(t: Tx, body: Further, o: Parts): void {
  const now = ownerKeyOf(t);
  if (now === null || wrapFor(t, body.deviceId) === null)
    throw new XinuError('needs_device', 'only a device that opens the vault adds another one');
  if (now.pub !== body.ownerPub || metaOf(t, 'vault_rekey') !== null)
    throw new XinuError('conflict', 'The key of the vault changed. Try again.');
  const { forDevice: deviceId, vaultPub, wrap, proof } = body;
  addWrap(t, { deviceId, vaultPub, wrap, proof }, { ...now, state: 'in_force', clock: o.clock });
  t.prepare('DELETE FROM vault_asks WHERE device_id = ?').run([deviceId]);
  o.audit.append(t, {
    kind: 'vault',
    body: { what: 'device_added', by: body.deviceId, device: body.forDevice },
  });
  tellOpeners(t, 'let_in');
}

/** Xinu Host has opened the owner's key with the paper key, for this one device. */
export function letInByPaper(t: Tx, ownerPub: string, wrap: OwnerKeyWrap, o: Parts): void {
  const now = ownerKeyOf(t);
  if (now !== null && now.pub !== ownerPub)
    throw new XinuError('conflict', 'The key of the vault changed. Try again.');
  // When the last device went, no row in force says which key it is.
  const known = t.prepare('SELECT max(generation) AS n FROM vault_keys').get()?.['n'];
  const generation = now?.generation ?? Math.max(1, Number(known ?? 0));
  addWrap(t, wrap, { pub: ownerPub, generation, state: 'in_force', clock: o.clock });
  t.prepare('DELETE FROM vault_asks WHERE device_id = ?').run([wrap.deviceId]);
  o.audit.append(t, { kind: 'vault', body: { what: 'device_added', by: PAPER, device: wrap.deviceId } });
  tellOpeners(t, 'let_in');
}

/** The device opens nothing more here, in the step that revokes it, and what it asked for is asked no more. */
export function dropDevice(t: Tx, deviceId: string, at: number): void {
  dropWrap(t, deviceId, at);
  t.prepare('DELETE FROM vault_asks WHERE device_id = ?').run([deviceId]);
}
export function dropWrap(t: Tx, deviceId: string, at: number): void {
  const { changes } = t
    .prepare(
      "UPDATE vault_keys SET state = 'revoked', wrap = '', revoked_at = ? WHERE recipient = ? AND state <> 'revoked'",
    )
    .run([at, deviceId]);
  if (changes > 0) tellOpeners(t, 'left');
}

/** A point of P-256 as it travels: 65 bytes, the first of them 4. */
export function isPoint(pub: string): boolean {
  const bytes = Buffer.from(pub, 'base64url');
  return bytes.length === 65 && bytes[0] === 4;
}
