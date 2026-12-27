import type { OwnerBody, OwnerSigned, VaultEnvelope, VaultLocksAnswer, VaultNewLock } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { metaOf, putMeta } from '../backup/claim.ts';
import { XinuError } from '../errors.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { isClosed, isOpened, wasBegun } from './asks.ts';
import { PAPER, addWrap, openers, ownerKeyOf, tellOpeners, wrapFor } from './setup.ts';

/*
 * Another key of the owner takes the place of the one in force. A device opens the lock of each version with the old key
 * and makes a new one; here they wait beside the old ones. Only once Xinu Host has taken the new key does one
 * transaction put all of them in force. So at each moment every version has exactly one lock that counts, and all of
 * them are for the key that the devices hold.
 */

type Reader = Pick<SqlDriver, 'prepare'>;
type Rekey = Extract<OwnerBody, { kind: 'vault_rekey' }>;
interface Parts {
  clock: Clock;
  audit: AuditSink;
}

/** What the owner signed, from the moment that all locks wait until they are in force. */
const WAITING = 'vault_rekey';
const PAGE = 500;

/** The locks changed under the device, which begins again with those that are there. */
const changed = (): XinuError =>
  new XinuError('conflict', 'The vault changed at the same moment. Try again.', { reason: 'locks_changed' });

export function waitingRekey(r: Reader): { signed: OwnerSigned; body: Rekey } | null {
  const text = metaOf(r, WAITING);
  if (text === null) return null;
  const signed = JSON.parse(text) as OwnerSigned;
  return { signed, body: parseSignedBody(signed.body, ['vault_rekey']) };
}

/**
 * The key that a value may be sealed for now. There is none while a new one waits, and when nobody opens the one in force
 * any more: such a value stays open for this Mac, so that it is not lost with the last device (VK-2).
 */
export function sealsFor(r: Reader): string | undefined {
  return waitingRekey(r) === null && isOpened(r) ? ownerKeyOf(r)?.pub : undefined;
}

/** Whether a device opens this envelope, or Xinu Host does until it is sealed for one. No other may be written. */
export function mayWrite(r: Reader, e: VaultEnvelope): boolean {
  if (e.owner === undefined) return true;
  const pub = sealsFor(r);
  return pub !== undefined && e.owner.key === keyIdOf(pub);
}

const LOCKED = "FROM vault_versions WHERE json_extract(envelope, '$.owner.key') = ?";
const versionsOf = (r: Reader, pub: string): Row[] =>
  r.prepare(`SELECT item_id, version, next_owner ${LOCKED} ORDER BY item_id, version`).all([keyIdOf(pub)]);

/** The locks for the key in force, a page at a time, without a value. */
export function locksAfter(r: Reader, after = ''): VaultLocksAnswer {
  const now = ownerKeyOf(r);
  if (now === null) return { locks: [] };
  const [item = '', version = '0'] = after.split(':');
  const locks = r
    .prepare(
      `SELECT envelope ${LOCKED} AND (item_id, version) > (?, ?) ORDER BY item_id, version LIMIT ${PAGE + 1}`,
    )
    .all([keyIdOf(now.pub), item, Number(version) || 0])
    .flatMap((x) => {
      const e = JSON.parse(String(x['envelope'])) as VaultEnvelope;
      const { installation, item, version, space, kind, title, fields, held, owner } = e;
      // All that is bound into the lock: without one of these the device could not open it.
      const more = { ...(title === undefined ? {} : { title }), ...(held === undefined ? {} : { held }) };
      return owner === undefined
        ? []
        : [{ installation, item, version, space, kind, fields, ...more, owner }];
    });
  const page = locks.slice(0, PAGE);
  const last = page.at(-1);
  if (last === undefined || locks.length === page.length) return { locks: page };
  return { locks: page, next: `${last.item}:${last.version}` };
}

/** Keeps new locks beside those in force. Nothing uses them yet. */
export function stage(t: Tx, deviceId: string, locks: readonly VaultNewLock[]): void {
  const now = ownerKeyOf(t);
  if (now === null || wrapFor(t, deviceId) === null)
    throw new XinuError('needs_device', 'only a device that opens the vault gives it new locks');
  if (waitingRekey(t) !== null) throw changed();
  const add = t.prepare(
    `UPDATE vault_versions SET next_owner = ? WHERE item_id = ? AND version = ?
       AND json_extract(envelope, '$.owner.key') = ? AND json_extract(envelope, '$.owner.sealed') = ?`,
  );
  for (const { item, version, from, owner } of locks)
    if (add.run([JSON.stringify(owner), item, version, keyIdOf(now.pub), from]).changes === 0)
      throw changed();
}

/** All locks in their order, as the device signs them. `RekeyText.swift` writes the same. */
export const locksText = (locks: readonly Omit<VaultNewLock, 'from'>[]): string =>
  locks
    .map(({ item, version, owner: o }) => `${item} ${version} ${o.key} ${o.encapsulated} ${o.sealed}`)
    .join('\n');

/**
 * Keeps what the owner signed, once each version has its new lock and the signature is for just these. From here on no
 * lock for the old key is written, so none can be left out. A repeat of the same changes nothing.
 */
export function noteRekey(t: Tx, body: Rekey, signed: OwnerSigned, o: Parts): 'waits' | 'done' {
  const waiting = waitingRekey(t);
  if (waiting !== null) {
    if (waiting.signed.body === signed.body) return 'waits';
    throw changed();
  }
  const now = ownerKeyOf(t);
  if (now?.pub === body.ownerPub) return 'done';
  // "Start again" is for a vault that nobody opens any more. One that never was is set up, by a signature that says so.
  if (now === null && !wasBegun(t))
    throw new XinuError('conflict', 'The vault was never set up, so there is nothing to start again.', {
      reason: 'never_set_up',
    });
  // What nobody opens has no locks to hand over, and whoever is paired by now may begin again.
  const begins = now === null || isClosed(t);
  if (!begins && (now.pub !== body.former || wrapFor(t, body.deviceId) === null)) throw changed();
  if (!body.wraps.some((w) => w.deviceId === body.deviceId))
    throw new XinuError('invalid_argument', 'the device that changes the key must be able to open the vault');
  const next = keyIdOf(body.ownerPub);
  const locks = (begins ? [] : versionsOf(t, now.pub)).map((x) => {
    const owner =
      x['next_owner'] === null ? null : (JSON.parse(String(x['next_owner'])) as VaultNewLock['owner']);
    if (owner?.key !== next) throw changed();
    return { item: String(x['item_id']), version: Number(x['version']), owner };
  });
  if (locks.length !== body.items || sha256Hex(locksText(locks)) !== body.digest) throw changed();
  const generation =
    1 + Number(t.prepare('SELECT ifnull(max(generation), 0) AS n FROM vault_keys').get()?.['n'] ?? 0);
  t.prepare("DELETE FROM vault_keys WHERE state = 'waiting'").run([]);
  for (const w of body.wraps)
    addWrap(t, w, { pub: body.ownerPub, generation, state: 'waiting', clock: o.clock });
  putMeta(t, WAITING, JSON.stringify(signed), o.clock.now());
  return 'waits';
}

/**
 * Whether the key that waits may take the place of the old one. The devices it was made for can be gone by now, and it
 * takes the vault from nobody who opens it for a key that no device has.
 */
export const opensNext = (r: Reader): boolean =>
  openers(r, 'waiting').length > 0 ||
  (openers(r).length === 0 &&
    r.prepare("SELECT 1 FROM vault_keys WHERE recipient = ? AND state = 'waiting'").get([PAPER]) !==
      undefined);

/**
 * Xinu Host has the new key, so every lock for the old one goes, and with it all that the old key opened. A version that
 * was removed or undone since the owner signed is missing and needs none. One that is there without a new lock would be
 * lost, so then nothing changes. With no items signed for, nobody opened the old key, and what it closed stays closed.
 */
export function finishRekey(t: Tx, body: Rekey, o: Parts): void {
  if (waitingRekey(t)?.body.ownerPub !== body.ownerPub) return;
  if (!opensNext(t)) return dropRekey(t, body, o.clock.now());
  let items = 0;
  if (body.items > 0) {
    const { changes } = t
      .prepare(
        `UPDATE vault_versions SET envelope = json_set(envelope, '$.owner', json(next_owner)), next_owner = NULL
         WHERE json_extract(envelope, '$.owner.key') = ? AND json_extract(next_owner, '$.key') = ?`,
      )
      .run([keyIdOf(body.former), keyIdOf(body.ownerPub)]);
    items = Number(changes);
    if (versionsOf(t, body.former).length > 0)
      throw new Error('a version of the vault has no lock for the new key');
  }
  t.prepare('DELETE FROM vault_keys WHERE owner_pub <> ?').run([body.ownerPub]);
  t.prepare("UPDATE vault_keys SET state = 'in_force' WHERE owner_pub = ? AND state = 'waiting'").run([
    body.ownerPub,
  ]);
  dropStaged(t, o.clock.now());
  o.audit.append(t, { kind: 'vault', body: { what: 'rekeyed', by: body.deviceId, items } });
  tellOpeners(t, 'new_key');
}

/** Xinu Host has said a clear no, so the old key and its locks stay as they were. */
export function dropRekey(t: Tx, body: Rekey, now: number): void {
  if (waitingRekey(t)?.body.ownerPub !== body.ownerPub) return;
  t.prepare("DELETE FROM vault_keys WHERE owner_pub = ? AND state = 'waiting'").run([body.ownerPub]);
  dropStaged(t, now);
}

/** A restore: the key in force stays, and the owner begins again. */
export function stopRekey(t: Tx, now: number): void {
  t.prepare("DELETE FROM vault_keys WHERE state = 'waiting'").run([]);
  dropStaged(t, now);
}

function dropStaged(t: Tx, now: number): void {
  t.prepare('UPDATE vault_versions SET next_owner = NULL WHERE next_owner IS NOT NULL').run([]);
  putMeta(t, WAITING, null, now);
}
