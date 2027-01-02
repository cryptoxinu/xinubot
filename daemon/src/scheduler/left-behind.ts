import { metaOf, putMeta } from '../backup/claim.ts';
import { isLeftRun, isOfRemoved } from '../engine/automation-visibility.ts';
import { putNotice } from '../engine/health.ts';
import { ACTIVE, type Reader, runsWhere } from '../engine/rows.ts';
import { standsShared } from '../policy/mandates/first-look.ts';
import type { EngineControl } from '../ports.ts';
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
/** Of a mandate that no work stands on. Nobody could end that either. */
const TEXT_ALLOWED =
  'Something that you allowed in a private talk of a removed device still counts. No other device can open it, and nothing uses it.';
/** The mandates that a card has told of. Each is told once. */
const TOLD = 'private_left_told';

const left = (r: Reader, where: string): Stored[] =>
  automationsWhere(r, where).filter((s) => isOfRemoved(r, audienceOf(r, s)));
/** One that shared work stands on is not only theirs, and goes on. */
const leftMandates = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT m.id FROM mandates m JOIN devices d ON d.id = m.private_to
       WHERE d.state <> 'enrolled' AND m.state IN ('in_force', 'suspended') ORDER BY m.id`,
    )
    .all()
    .map((m) => String(m['id']))
    .filter((id) => !standsShared(r, id));

export interface AtWork {
  engine: () => Pick<EngineControl, 'stopRunsOf'>;
  /** Of these no occurrence waits or works any more. Without it none can: the scheduler is off. */
  drop?: (t: Tx, those: readonly Stored[], reason: string) => void;
}
/**
 * Stops what is at work for such a device, waits for an answer or may still act on a yes, with all that was begun for it. An
 * act that has gone out already is followed to its end.
 */
export function stopLeft(t: Tx, o: AtWork): void {
  const isAny = t
    .prepare("SELECT 1 AS n FROM threads h JOIN devices d ON d.id = h.private_to WHERE d.state <> 'enrolled'")
    .get();
  if (isAny === undefined) return;
  o.drop?.(t, left(t, '1'), DEVICE_REMOVED);
  const runs = t
    .prepare(
      `SELECT id FROM runs WHERE state IN (SELECT value FROM json_each(?))
       UNION SELECT run_id FROM actions WHERE state IN ('proposed', 'approved')
       UNION SELECT run_id FROM cards WHERE state = 'open' AND run_id IS NOT NULL ORDER BY 1`,
    )
    .all([JSON.stringify(ACTIVE)])
    .map((x) => String(x['id']))
    .filter((id) => isLeftRun(t, id));
  if (runs.length > 0) o.engine().stopRunsOf(t, { devices: [], runs, by: DEVICE_REMOVED });
}

/**
 * Stops and pauses the private work of devices that are no longer the owner's, one that has paired anew among them, for
 * that is another device. Nobody could stop it any more, and it is opened to no other one. The devices that are left hear
 * once that there is some, or that something is still allowed there, and neither whose nor what.
 */
export function pauseLeft(t: Tx, o: AtWork & { holds: Holds; now: number }): void {
  stopLeft(t, o);
  const all = left(t, 'enabled = 1');
  const fresh = all.filter((s) => !s.holds.some((h) => h.cause === DEVICE_REMOVED));
  for (const s of fresh) o.holds.add(t, s, DEVICE_REMOVED);
  const mandates = leftMandates(t);
  const known = new Set(JSON.parse(metaOf(t, TOLD) ?? '[]') as string[]);
  const isNew = fresh.length > 0 || mandates.some((id) => !known.has(id));
  const told = metaOf(t, CARD);
  if (all.length + mandates.length === 0 || (told !== null && (!isNew || isOpen(t, told)))) return;
  const card = putNotice(t, {
    ...{ code: PRIVATE_LEFT, text: all.length > 0 ? TEXT : TEXT_ALLOWED, actions: ['other', 'ack'] },
    other: { label: 'End it for good' },
  });
  // Without a talk that all of them see it is told at the next start.
  if (card === null) return;
  putMeta(t, CARD, card, o.now);
  putMeta(t, TOLD, JSON.stringify(mandates), o.now);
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
  for (const id of leftMandates(t)) o.mandates().stop(t, id, deviceId);
  t.prepare('DELETE FROM meta WHERE key IN (?, ?)').run([CARD, TOLD]);
}
