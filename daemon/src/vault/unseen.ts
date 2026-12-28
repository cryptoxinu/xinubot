import type { NoticeCard, OwnerBody, VaultUnseen } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { metaOf, putMeta } from '../backup/claim.ts';
import { putNotice } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { chip } from './chip.ts';
import { reconcileReminders } from './restore.ts';
import { VERSION_TALK, vaultChanged } from './visibility.ts';

/*
 * What only one device can see, and what none can any more (R-691). Another device learns how many there are and nothing
 * else: no title, no talk and not which device. Only the owner's signature shows them on all.
 */

type Reader = Pick<SqlDriver, 'prepare'>;
type Signed = Extract<OwnerBody, { kind: 'vault_show' }>;

const NOTICE = 'vault_unseen';
/** The items that the owner was told of, so that one card is not followed by another about the same. */
const TOLD = 'vault_unseen_told';

interface Kept {
  item: string;
  version: number;
  /** The device that alone may see it. Null: the talk it came from is not known any more. */
  device: string | null;
  /** That device is there. */
  isThere: boolean;
}

/** The items in force that not every device sees. */
function kept(r: Reader): Kept[] {
  return r
    .prepare(
      `SELECT x.id, x.version, h.private_to AS device, d.state IS 'enrolled' AS there
       FROM (SELECT i.id, i.version, ${VERSION_TALK} AS talk FROM vault_items i
         JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version WHERE i.state <> 'removed') x
       LEFT JOIN threads h ON h.id = x.talk LEFT JOIN devices d ON d.id = h.private_to
       WHERE x.talk IS NOT '' ORDER BY x.id`,
    )
    .all()
    .map((x) => ({
      ...{ item: String(x['id']), version: Number(x['version']) },
      device: typeof x['device'] === 'string' ? x['device'] : null,
      isThere: x['there'] === 1,
    }));
}

/** How many things in the vault can be seen on this device alone, also once it is removed. */
export const onlyOn = (r: Reader, device: string): number =>
  kept(r).filter((x) => x.device === device).length;

const lost = (all: readonly Kept[]): Kept[] => all.filter((x) => !x.isThere);
const named = (its: readonly Kept[]): VaultUnseen => ({
  items: its.length,
  digest: sha256Hex(JSON.stringify(its.map((x) => [x.item, x.version]))),
});

/** What the list of one device says of the things that it leaves out. */
export function leftUnseen(r: Reader, asks: string): { elsewhere?: number; unseen?: VaultUnseen } {
  const all = kept(r);
  const elsewhere = all.filter((x) => x.isThere && x.device !== asks).length;
  const gone = lost(all);
  return {
    ...(elsewhere === 0 ? {} : { elsewhere }),
    ...(gone.length === 0 ? {} : { unseen: named(gone) }),
  };
}

/** Shows on every device what none can see, as the owner has signed it: these things, and no other that came since. */
export function showUnseen(t: Tx, signed: Signed, o: { clock: Clock; audit: AuditSink }): void {
  const its = lost(kept(t));
  const { items, digest } = named(its);
  if (items === 0 || signed.items !== items || signed.digest !== digest)
    throw new XinuError('conflict', 'This changed since you opened it. Look at it again.');
  for (const { item, version } of its) {
    t.prepare("UPDATE vault_versions SET source_thread = '' WHERE item_id = ? AND version = ?").run([
      ...[item, version],
    ]);
    const now = chip(t, item);
    if (now === null) throw new Error('an item in force has no chip');
    const body = { item, kind: now.kind, by: signed.deviceId, what: 'shown', version };
    o.audit.append(t, { kind: 'vault', body });
    vaultChanged(t, now, version);
  }
  reconcileReminders(t);
  tellUnseen(t, o.clock.now());
}

const textFor = (n: number): string =>
  n === 1
    ? 'One thing in your vault can’t be seen on any device now. It was only on a device that you removed, or its chat is gone. It is still saved. Your Face ID or Touch ID shows it on all your devices.'
    : `${n} things in your vault can’t be seen on any device now. They were only on a device that you removed, or their chat is gone. They are still saved. Your Face ID or Touch ID shows them on all your devices.`;

/** One card while there are such things. Closed by the owner, it comes back only for one that it did not count. */
export function tellUnseen(t: Tx, now: number): void {
  const items = lost(kept(t)).map((x) => x.item);
  const open = t
    .prepare(
      "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    )
    .get([NOTICE]);
  if (items.length === 0) {
    if (open !== undefined) t.updateCard(String(open['id']), { state: 'resolved', resolvedBy: null });
    return putMeta(t, TOLD, null, now);
  }
  const text = textFor(items.length);
  if (open !== undefined) {
    const body = JSON.parse(String(open['body'])) as NoticeCard;
    if (body.text !== text) t.updateCard(String(open['id']), { body: { ...body, text } });
  } else {
    const told = new Set(JSON.parse(metaOf(t, TOLD) ?? '[]') as string[]);
    const isTold = items.every((item) => told.has(item));
    const card = isTold
      ? null
      : putNotice(t, { code: NOTICE, text, actions: ['open', 'ack'], opens: { place: NOTICE } });
    // Without a talk to put it in, the next start tries again. The list of the vault says it all the while.
    if (card === null && !isTold) return;
  }
  putMeta(t, TOLD, JSON.stringify(items), now);
}
