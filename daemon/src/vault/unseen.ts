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
  /** All of it came from devices that the owner said were not theirs. */
  isStrange: boolean;
}

/** No version and no repeat of item x that came from anywhere else. What the owner gave as well is theirs. */
const STRANGE = `NOT EXISTS (
    SELECT 1 FROM vault_versions a LEFT JOIN threads s ON s.id = a.source_thread
    LEFT JOIN devices o ON o.id = s.private_to WHERE a.item_id = x.id AND o.disowned_at IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM vault_takes k LEFT JOIN messages m ON m.id = k.source LEFT JOIN cards c ON c.id = k.source
    LEFT JOIN threads s ON s.id = ifnull(m.thread_id, c.thread_id)
    LEFT JOIN devices o ON o.id = s.private_to WHERE k.item_id = x.id AND o.disowned_at IS NULL)`;

/** The items in force that not every device sees. */
function kept(r: Reader): Kept[] {
  return r
    .prepare(
      `SELECT x.id, x.version, h.private_to AS device, d.state IS 'enrolled' AS there,
         d.disowned_at IS NOT NULL AND ${STRANGE} AS strange
       FROM (SELECT i.id, i.version, ${VERSION_TALK} AS talk FROM vault_items i
         JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version WHERE i.state <> 'removed') x
       LEFT JOIN threads h ON h.id = x.talk LEFT JOIN devices d ON d.id = h.private_to
       WHERE x.talk IS NOT '' ORDER BY x.id`,
    )
    .all()
    .map((x) => ({
      ...{ item: String(x['id']), version: Number(x['version']) },
      device: typeof x['device'] === 'string' ? x['device'] : null,
      ...{ isThere: x['there'] === 1, isStrange: x['strange'] === 1 },
    }));
}

/** How many things in the vault can be seen on this device alone, also once it is removed. */
export const onlyOn = (r: Reader, device: string): number =>
  kept(r).filter((x) => x.device === device).length;

const lost = (all: readonly Kept[]): Kept[] => all.filter((x) => !x.isThere);
/** Whether no device sees this item any more. */
export const isLost = (r: Reader, item: string): boolean => lost(kept(r)).some((x) => x.item === item);
/** What was the owner's, and what a device that was never theirs left behind. */
const sorted = (gone: readonly Kept[]): { unseen: Kept[]; notYours: Kept[] } => ({
  unseen: gone.filter((x) => !x.isStrange),
  notYours: gone.filter((x) => x.isStrange),
});
const named = (its: readonly Kept[]): VaultUnseen => ({
  items: its.length,
  digest: sha256Hex(JSON.stringify(its.map((x) => [x.item, x.version]))),
});

/** What the list of one device says of the things that it leaves out. */
export function leftUnseen(
  r: Reader,
  asks: string,
): { elsewhere?: number; unseen?: VaultUnseen; notYours?: VaultUnseen } {
  const all = kept(r);
  const elsewhere = all.filter((x) => x.isThere && x.device !== asks).length;
  const { unseen, notYours } = sorted(lost(all));
  return {
    ...(elsewhere === 0 ? {} : { elsewhere }),
    ...(unseen.length === 0 ? {} : { unseen: named(unseen) }),
    ...(notYours.length === 0 ? {} : { notYours: named(notYours) }),
  };
}

/** Just these, as the list counted them, and no other that came since. */
function counted(groups: readonly Kept[][], said: VaultUnseen): Kept[] {
  const its = groups.find((x) => x.length > 0 && x.length === said.items && named(x).digest === said.digest);
  if (its === undefined)
    throw new XinuError('conflict', 'This changed since you opened it. Look at it again.');
  return its;
}
/** The items that a device left which was never the owner's, for them to throw away unseen. */
export const strangeItems = (r: Reader, said: VaultUnseen): string[] =>
  counted([sorted(lost(kept(r))).notYours], said).map((x) => x.item);

/**
 * The owner typed in just what such a device had left. It is theirs now and seen on every device, or they would throw away
 * what they saved themselves.
 */
export function claimTyped(t: Tx, item: string, now: number): void {
  const its = lost(kept(t)).find((x) => x.item === item && x.isStrange);
  if (its === undefined) return;
  t.prepare("UPDATE vault_versions SET source_thread = '' WHERE item_id = ? AND version = ?").run([
    ...[item, its.version],
  ]);
  tellUnseen(t, now);
}

/** Shows on every device what none can see, as the owner has signed it. */
export function showUnseen(t: Tx, signed: Signed, o: { clock: Clock; audit: AuditSink }): void {
  const { unseen, notYours } = sorted(lost(kept(t)));
  for (const { item, version } of counted([unseen, notYours], signed)) {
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

const ownText = (n: number): string =>
  n === 1
    ? 'One thing in your vault can’t be seen on any device now. It was only on a device that you removed, or its chat is gone. It is still saved. Your Face ID or Touch ID shows it on all your devices.'
    : `${n} things in your vault can’t be seen on any device now. They were only on a device that you removed, or their chat is gone. They are still saved. Your Face ID or Touch ID shows them on all your devices.`;
const strangeText = (n: number): string =>
  n === 1
    ? 'One thing in your vault came from a device that you said was not yours. None of your devices shows it. Throw it away, unless you want to look at it first.'
    : `${n} things in your vault came from a device that you said was not yours. None of your devices shows them. Throw them away, unless you want to look at them first.`;
const textFor = ({ unseen, notYours }: ReturnType<typeof sorted>): string =>
  [
    ...(notYours.length === 0 ? [] : [strangeText(notYours.length)]),
    ...(unseen.length === 0 ? [] : [ownText(unseen.length)]),
  ].join('\n\n');

/** One card while there are such things. Closed by the owner, it comes back only for one that it did not count. */
export function tellUnseen(t: Tx, now: number): void {
  const gone = lost(kept(t));
  const items = gone.map((x) => x.item);
  const open = t
    .prepare(
      "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    )
    .get([NOTICE]);
  if (items.length === 0) {
    if (open !== undefined) t.updateCard(String(open['id']), { state: 'resolved', resolvedBy: null });
    return putMeta(t, TOLD, null, now);
  }
  const text = textFor(sorted(gone));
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
