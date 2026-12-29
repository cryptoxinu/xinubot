import type { UpcomingFiring } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { knownSignal } from '../reminders/signals.ts';
import { ownerZone } from '../engine/zone.ts';
import type { TimeTrigger } from './automation.ts';
import { nextFiring, zoneOf } from './missed.ts';
import type { Parts } from './parts.ts';
import { nagsAfter, chainOf } from './nags.ts';
import { type Condition, type ReminderRows, nagIn, uncheckedWords } from './reminder-form.ts';
import { REMINDER, firingIdOf, reminderParams } from './reminder-job.ts';
import { judge } from './right.ts';
import { type Stored, automationsWhere, occurrencesWhere } from './rows.ts';

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 14;
const MOST = 64;
/** So often a device says one firing again by itself. By then the Mac is back, or was told by another. */
const MOST_NAGS = 12;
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
  o: {
    limit?: number;
    days?: number;
    /** Only what comes after this time and up to that one, and of these reminders, as `bot/slug`. */
    from?: number;
    to?: number;
    of?: ReadonlySet<string>;
    /** Those that this device is not to hold, as another phone sounds them as an alarm. */
    but?: (f: UpcomingFiring) => boolean;
    sees: (threadId: string) => boolean;
    rows?: ReminderRows | null;
  },
): UpcomingFiring[] {
  const now = o.from ?? p.clock.now();
  const [end, most] = [o.to ?? p.clock.now() + (o.days ?? DAYS) * DAY_MS, o.limit ?? MOST];
  const owner = ownerZone(r);
  const all: UpcomingFiring[] = [];
  const again: UpcomingFiring[] = [];
  for (const s of automationsWhere(r, "enabled = 1 AND holds = '[]' AND substr(slug, 1, 2) = 'r-'", [])) {
    if (o.of?.has(`${s.bot}/${s.slug}`) === false) continue;
    if (![s.threadId, s.originThread].every((x) => x === null || o.sees(x))) continue;
    // One that is put off beyond its last time still comes.
    const j = judge(p, r, s, { isExtra: true });
    if (!j.ok || j.a.job?.runner !== REMINDER) continue;
    const { a } = j;
    const { text, nag, unless, doneWhen, wait } = reminderParams(a.job?.params ?? {});
    if (wait !== undefined) continue;
    // As the row is now it would not come. A change of the row is told to the devices like one of the reminder.
    const holds = (c: Condition | undefined): boolean =>
      c !== undefined &&
      ('row' in c ? o.rows?.holds(r, s.bot, c) : knownSignal(r, s, c, p.store(), p.clock.now())) === true;
    if (holds(unless) || holds(doneWhen)) continue;
    const trigger = a.trigger as TimeTrigger;
    const zone = zoneOf(trigger, owner);
    const one = (at: number, key: string, rule: string): UpcomingFiring => ({
      ...{ firingId: firingIdOf(s, key), rev: revOf(text, at), bot: s.bot, slug: s.slug, at },
      ...{ local: localIn(at, zone), zone: rule, text, actions: ACTIONS },
      ...(unless === undefined ? {} : { unchecked: uncheckedWords(unless) }),
    });
    /** A firing, or one that says it again, with all that would say it after that. */
    const add = (at: number, key: string, rule: string): void => {
      const repeats = nagIn(key);
      const root = repeats?.root ?? key;
      const nags = firingIdOf(s, root);
      if (repeats === null) all.push(one(at, key, rule));
      else again.push({ ...one(at, key, rule), nags });
      if (nag === undefined) return;
      const came = repeats === null ? [at] : [...cameOf(r, s, root), at];
      const times = nagsAfter(r, a, nag, { root, came, n: repeats?.n ?? 0 });
      for (const x of times.take(MOST_NAGS)) if (x.at <= end) again.push({ ...one(x.at, x.key, zone), nags });
    };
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
  // What comes for the first time has its place before what is only said again.
  const near = (x: UpcomingFiring, y: UpcomingFiring): number =>
    x.at - y.at || x.firingId.localeCompare(y.firingId);
  const own = o.but === undefined ? all : all.filter((f) => o.but?.(f) !== true);
  return [...own.sort(near), ...again.sort(near)].slice(0, most).sort(near);
}

/** When a firing and those that said it again have come. */
const cameOf = (r: Reader, s: Stored, root: string): number[] =>
  chainOf(r, s, root).flatMap((x) => (x.state === 'done' ? [x.dueAt] : []));
