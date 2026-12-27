import { metaOf, putMeta } from '../backup/claim.ts';
import { ACTIVE, type Reader, runsWhere } from '../engine/rows.ts';
import { putNotice } from '../engine/health.ts';
import { type Tx, openOf } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { Holds } from './holds.ts';
import type { Parts } from './parts.ts';
import { DEVICE_REMOVED, type Stored, audienceOf, automationsWhere } from './rows.ts';
import type { Versions } from './versions.ts';

export const PRIVATE_LEFT = 'private_work_paused';
/** The card that tells of it. While it waits there is no second one. */
const CARD = 'private_left_card';
const TEXT =
  'Private work of a removed device is paused. No other device can open it, and it does not start again by itself.';

/** One that was never there is no removed one. */
const WAS_REMOVED = "SELECT 1 AS n FROM devices WHERE id = ? AND state <> 'enrolled'";
const left = (r: Reader, where: string): Stored[] =>
  automationsWhere(r, where).filter((s) => {
    const its = audienceOf(r, s);
    return typeof its === 'object' && r.prepare(WAS_REMOVED).get([its.device]) !== undefined;
  });

/**
 * Pauses the private work of devices that are no longer the owner's, one that has paired anew among them, for that is
 * another device. Nobody could stop it any more, and it is opened to no other one. The devices that are left hear once
 * that there is some, and neither whose nor what.
 */
export function pauseLeft(t: Tx, holds: Holds, now: number): void {
  const all = left(t, 'enabled = 1');
  const fresh = all.filter((s) => !s.holds.some((h) => h.cause === DEVICE_REMOVED));
  for (const s of fresh) holds.add(t, s, DEVICE_REMOVED);
  const told = metaOf(t, CARD);
  if (all.length === 0 || (told !== null && (fresh.length === 0 || isOpen(t, told)))) return;
  const card = putNotice(t, {
    ...{ code: PRIVATE_LEFT, text: TEXT, actions: ['other', 'ack'], other: { label: 'End it for good' } },
  });
  // Without a talk that all of them see it is told at the next start.
  if (card !== null) putMeta(t, CARD, card, now);
}
const isOpen = (r: Reader, card: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined;

type Cancel = (runId: string, by: string) => void;
/** Stops what of these is at work, once this is committed. */
export function stopAtWork(t: Tx, those: readonly Stored[], cancel: Cancel, by: string): void {
  const runs = those.flatMap((s) =>
    runsWhere(
      t,
      'bot = ? AND automation = ? AND parent_id IS NULL AND state IN (SELECT value FROM json_each(?))',
      [s.bot, s.slug, JSON.stringify(ACTIVE)],
    ),
  );
  if (runs.length > 0) openOf(t).afterCommit.push(() => runs.forEach((run) => cancel(run.id, by)));
}

/** The owner ends all of it, with the mandates of those talks: from a device that hears of none of them by name. */
export function endLeft(
  t: Tx,
  o: { versions: Versions; mandates: Parts['mandates']; cancel: Cancel },
  deviceId: string,
): void {
  const all = left(t, '1');
  stopAtWork(t, all, o.cancel, deviceId);
  for (const s of all) o.versions.remove(t, s, { bot: s.bot, by: 'owner', deviceId, labels: NONE });
  const mandates = t
    .prepare(
      `SELECT m.id FROM mandates m JOIN devices d ON d.id = m.private_to
       WHERE d.state <> 'enrolled' AND m.state IN ('in_force', 'suspended') ORDER BY m.id`,
    )
    .all([]);
  for (const { id } of mandates) o.mandates().stop(t, String(id), deviceId);
  t.prepare('DELETE FROM meta WHERE key = ?').run([CARD]);
}
