import type { OwnerBody, VaultEnvelope } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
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

/** The public half of the owner's key that is in force, and its count. */
export function ownerKeyOf(r: Reader): { pub: string; generation: number } | null {
  const row = r
    .prepare(
      "SELECT owner_pub, generation FROM vault_keys WHERE state = 'in_force' ORDER BY generation DESC LIMIT 1",
    )
    .get();
  return row === undefined ? null : { pub: String(row['owner_pub']), generation: Number(row['generation']) };
}

/** What this device opens the vault with, or null. While the owner is asked whether it is theirs it opens nothing (R-541). */
export function wrapFor(r: Reader, deviceId: string): string | null {
  const row = r
    .prepare(
      `SELECT wrap FROM vault_keys v WHERE recipient = ? AND state = 'in_force'
         AND EXISTS (SELECT 1 FROM devices d WHERE d.id = v.recipient AND d.is_owners = 1)
       ORDER BY generation DESC LIMIT 1`,
    )
    .get([deviceId]);
  return row === undefined ? null : String(row['wrap']);
}

/** The devices that open the vault now: each approves, and holds the owner's key that is in force. */
export const openers = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT v.recipient FROM vault_keys v JOIN devices d ON d.id = v.recipient
       JOIN approval_keys k ON k.device_id = d.id
       WHERE v.state = 'in_force' AND d.state = 'enrolled' AND d.is_owners = 1 AND k.state = 'active' ORDER BY v.recipient`,
    )
    .all()
    .map((x) => String(x['recipient']));

/**
 * The key that something may be sealed for now. When no device opens it there is none: what comes in then stays open for
 * this Mac until one does, as before the first set-up, so that it is not lost with the last device (VK-2).
 */
export function sealsFor(r: Reader): string | undefined {
  const owner = ownerKeyOf(r);
  return owner !== null && openers(r).length > 0 ? owner.pub : undefined;
}

/** Whether a device opens this envelope, or Xinu Host does until it is sealed for one. No other may be written. */
export function mayWrite(r: Reader, e: VaultEnvelope): boolean {
  if (e.owner === undefined) return true;
  const pub = sealsFor(r);
  return pub !== undefined && e.owner.key === keyIdOf(pub);
}

const canApprove = (r: Reader, deviceId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE d.id = ? AND d.state = 'enrolled' AND d.is_owners = 1 AND k.state = 'active'`,
    )
    .get([deviceId]) !== undefined;

function add(
  t: Tx,
  w: { deviceId: string; vaultPub: string; wrap: string },
  of: { pub: string; generation: number; state: 'waiting' | 'in_force'; clock: Clock },
): void {
  const keyId = isPoint(w.vaultPub) ? keyIdOf(w.vaultPub) : null;
  if (keyId === null) throw new XinuError('invalid_argument', 'this is no key of a device');
  if (!canApprove(t, w.deviceId))
    throw new XinuError('policy_blocked', 'only a device that approves opens the vault');
  t.prepare(
    `INSERT INTO vault_keys (recipient, key_id, wrap, owner_pub, generation, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (recipient, owner_pub) DO UPDATE SET key_id = excluded.key_id,
       wrap = excluded.wrap, state = excluded.state, created_at = excluded.created_at, revoked_at = NULL`,
  ).run([w.deviceId, keyId, w.wrap, of.pub, of.generation, of.state, of.clock.now()]);
}

/**
 * The wraps of a new owner's key, before Xinu Host hears of it: a stop in between leaves a wrap that nobody needs, and
 * never a key in use that nobody can open.
 */
export function noteSetup(t: Tx, body: Setup, clock: Clock): void {
  const now = ownerKeyOf(t);
  if (now !== null && now.pub !== body.ownerPub)
    throw new XinuError('conflict', 'The vault is set up already.');
  if (now !== null) return;
  if (!body.wraps.some((w) => w.deviceId === body.deviceId))
    throw new XinuError('invalid_argument', 'the device that sets the vault up must be able to open it');
  for (const w of body.wraps) add(t, w, { pub: body.ownerPub, generation: 1, state: 'waiting', clock });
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
  const w = { deviceId: body.forDevice, vaultPub: body.vaultPub, wrap: body.wrap };
  add(t, w, { ...now, state: 'in_force', clock: o.clock });
  o.audit.append(t, {
    kind: 'vault',
    body: { what: 'device_added', by: body.deviceId, device: body.forDevice },
  });
}

/** The device opens nothing more here, in the step that revokes it. */
export function dropDevice(t: Tx, deviceId: string, at: number): void {
  t.prepare(
    "UPDATE vault_keys SET state = 'revoked', wrap = '', revoked_at = ? WHERE recipient = ? AND state <> 'revoked'",
  ).run([at, deviceId]);
}

/** A point of P-256 as it travels: 65 bytes, the first of them 4. */
function isPoint(pub: string): boolean {
  const bytes = Buffer.from(pub, 'base64url');
  return bytes.length === 65 && bytes[0] === 4;
}
