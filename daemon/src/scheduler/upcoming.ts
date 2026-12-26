import type { UpcomingFiring } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import type { TimeTrigger } from './automation.ts';
import { nextFiring, zoneOf } from './missed.ts';
import type { Parts } from './parts.ts';
import { REMINDER, firingIdOf, reminderParams } from './reminder-job.ts';
import { judge } from './right.ts';
import { automationsWhere, occurrencesWhere } from './rows.ts';

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 14;
const MOST = 64;
/** What a device may offer with a notice, in the words of the state route: done, and until when it is put off. */
const ACTIONS = ['done', '1h', 'tomorrow'];

/** Another text or another time makes what a device holds stale. */
export const revOf = (text: string, at: number): string => sha256Hex(`${at}\n${text}`).slice(0, 16);

const localIn = (at: number, zone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO(zone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });

/** The next firings of all reminders that a device may hold while the host cannot be reached, the nearest first. */
export function upcoming(
  p: Parts,
  r: Reader,
  o: { limit?: number; days?: number; sees: (threadId: string) => boolean },
): UpcomingFiring[] {
  const now = p.clock.now();
  const [end, most] = [now + (o.days ?? DAYS) * DAY_MS, o.limit ?? MOST];
  const owner = ownerZone(r);
  const all: UpcomingFiring[] = [];
  for (const s of automationsWhere(r, "enabled = 1 AND holds = '[]' AND substr(slug, 1, 2) = 'r-'", [])) {
    if (s.threadId !== null && !o.sees(s.threadId)) continue;
    const j = judge(p, r, s);
    if (!j.ok || j.a.job?.runner !== REMINDER) continue;
    const { a } = j;
    const { text } = reminderParams(a.job?.params ?? {});
    const trigger = a.trigger as TimeTrigger;
    const zone = zoneOf(trigger, owner);
    const add = (at: number, key: string, rule: string): void =>
      void all.push({
        ...{ firingId: firingIdOf(s, key), rev: revOf(text, at), bot: s.bot, slug: s.slug, at },
        ...{ local: localIn(at, zone), zone: rule, text, actions: ACTIONS },
      });
    const waits = occurrencesWhere(
      r,
      "bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL AND due_at > ? AND due_at <= ?",
      [s.bot, s.slug, now, end],
    );
    // What was put off is put off to an instant, wherever its owner is by then.
    for (const w of waits) add(w.dueAt, w.key, zone);
    const goesWith = trigger.kind === 'cron' ? trigger.tz : trigger.wall === undefined ? zone : 'owner';
    const last = a.expiresAt ?? Infinity;
    let next = s.nextDueAt === null ? null : { at: s.nextDueAt, key: s.nextKey ?? `t:${s.nextDueAt}` };
    for (let n = 0; next !== null && next.at <= end && next.at < last && n < most; n++) {
      if (next.at > now) add(next.at, next.key, goesWith);
      next = nextFiring(trigger, owner, next.at, next.key);
    }
  }
  return all.sort((x, y) => x.at - y.at || x.firingId.localeCompare(y.firingId)).slice(0, most);
}

/** Which device says a firing itself, so that it gets no push for it (R-449). */
export interface HeldFirings {
  speaks(deviceId: string, firing: { firingId: string; text: string; dueAt: number }): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    heldFirings: HeldFirings;
  }
}
export const heldFirings = (read: <T>(fn: (r: Reader) => T) => T): HeldFirings => ({
  speaks: (deviceId, { firingId, text, dueAt }) =>
    read((r) =>
      r
        .prepare('SELECT 1 AS n FROM held_firings WHERE device_id = ? AND firing_id = ? AND rev = ?')
        .get([deviceId, firingId, revOf(text, dueAt)]),
    ) !== undefined,
});
/** All that a device holds now, in the place of what it held. */
export function keepHeld(
  t: Tx,
  deviceId: string,
  held: readonly { firingId: string; rev: string }[],
  now: number,
): void {
  t.prepare('DELETE FROM held_firings WHERE device_id = ?').run([deviceId]);
  const add = t.prepare(
    'INSERT OR REPLACE INTO held_firings (device_id, firing_id, rev, created_at) VALUES (?, ?, ?, ?)',
  );
  for (const h of held) add.run([deviceId, h.firingId, h.rev, now]);
}
