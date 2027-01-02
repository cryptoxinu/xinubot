import { type Automation, type TimeTrigger, followsOwner } from './automation.ts';
import { cronAfter, hasFixedHours, lastMoment, wallAt } from './cron.ts';
import { timesOf } from './registries.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A firing that is late by no more than this came on time: the timer sleeps for a minute at most. */
const ON_TIME_MS = 2 * MINUTE;
/** A morning card of yesterday is of no use at night. */
const BRIEF_WINDOW_MS = 12 * HOUR;
const ONCE_WINDOW_MS = DAY;
/** Rule 51. */
export const REMINDER_LATE_MS = 30 * DAY;
/** So many firings are looked at, the newest. */
const MOST_ROWS = 100;

/** One time at which a clock starts it. */
export interface Firing {
  at: number;
  key: string;
  zone: string;
}
const wallOf = (key: string | null | undefined): string | null =>
  key?.startsWith('l:') === true ? key.slice(2) : null;
export const zoneOf = (t: TimeTrigger, owner: string): string =>
  t.kind === 'cron' && t.tz !== 'owner' ? t.tz : owner;
/** When nothing of it comes any more: its own end, or that of its last day on the clock, wherever its owner is by then. */
export function endsAt(a: Pick<Automation, 'trigger' | 'expiresAt'>, owner: string): number | undefined {
  const { trigger: t, expiresAt } = a;
  if (t.kind !== 'cron' || t.last === undefined) return expiresAt;
  return Math.min(lastMoment(t.last, zoneOf(t, owner)), expiresAt ?? Infinity);
}

/**
 * Every firing after `after`, in one go. One with fixed hours in the owner's zone is named by its time on the clock, and none
 * that is not later than `last` comes again, however the owner travels (rule 12).
 */
function* firingsAfter(
  t: TimeTrigger,
  owner: string,
  after: number,
  last: string | null = null,
): Generator<Firing> {
  const zone = zoneOf(t, owner);
  if (t.kind === 'once') {
    const { wall } = t;
    const due = wall === undefined ? t.at : wallAt(wall, owner);
    const is = { at: due, key: wall === undefined ? `t:${due}` : `l:${wall}`, zone };
    if (due > after && is.key !== last) yield is;
    return;
  }
  const named = t.tz === 'owner' && hasFixedHours(t.expr);
  let before = named ? wallOf(last) : null;
  for (const due of cronAfter(t.expr, zone, after, t)) {
    if (before !== null && due.wall <= before) continue;
    if (named) before = due.wall;
    yield { at: due.at, key: named ? `l:${due.wall}` : `t:${due.at}`, zone };
  }
}
export function nextFiring(
  t: TimeTrigger,
  owner: string,
  after: number,
  last: string | null = null,
): Firing | null {
  const [first] = firingsAfter(t, owner, after, last);
  return first ?? null;
}

/** The owner is in another zone: a time on the clock stays that time, and may be over there already. */
export function moved(
  t: TimeTrigger,
  waits: { at: number; key: string },
  owner: string,
  now: number,
): Firing | null {
  if (!followsOwner(t)) return { ...waits, zone: zoneOf(t, owner) };
  const wall = wallOf(waits.key);
  if (wall !== null) return { at: wallAt(wall, owner), key: waits.key, zone: owner };
  // What was due in the old zone already is still to be done.
  return waits.at <= now ? { ...waits, zone: owner } : nextFiring(t, owner, now);
}

export interface Missed {
  /** The one to run now, if any. */
  run?: Firing;
  /** Older ones that it stands for. */
  folded: Firing[];
  skipped: Firing[];
  /** The first that lies ahead. */
  next: Firing | null;
}

/** How late the newest may be. `after`: the firing that follows it, up to which it is made up for (R-707). */
function windowOf(a: Automation, newest: Firing, after: Firing | null): number {
  if (a.job?.runner === 'reminder') return a.trigger.kind === 'once' ? REMINDER_LATE_MS : Infinity;
  if (a.trigger.kind === 'once') return ONCE_WINDOW_MS;
  if (a.trigger.kind === 'cron' && a.trigger.window !== undefined) return a.trigger.window * MINUTE;
  const gap = after === null ? Infinity : after.at - newest.at;
  return a.brief === true ? Math.min(BRIEF_WINDOW_MS, gap) : gap;
}

/** What becomes of every firing up to now: at most one is run (rule 13). */
export function decide(a: Automation, first: Firing, owner: string, now: number): Missed {
  const t = timesOf(a, a.trigger as TimeTrigger);
  const due: Firing[] = [first];
  let next: Firing | null = null;
  // After a very long time only what may still count is gone through.
  const from = now - first.at > 40 * DAY ? now - 2 * DAY : first.at;
  for (const f of firingsAfter(t, owner, from, first.key)) {
    if (f.at > now) {
      next = f;
      break;
    }
    due.push(f);
    if (due.length > MOST_ROWS) due.shift();
  }
  const newest = due.at(-1) ?? first;
  const older = due.slice(0, -1);
  const late = now - newest.at;
  const runs =
    a.missed === 'skip' ? late <= ON_TIME_MS : late <= Math.max(ON_TIME_MS, windowOf(a, newest, next));
  if (!runs) return { folded: [], skipped: due, next };
  return a.missed === 'skip'
    ? { run: newest, folded: [], skipped: older, next }
    : { run: newest, folded: older, skipped: [], next };
}
/** A firing that has waited for its turn: whether it may still start (rule 59). */
export const tooLate = (a: Automation, dueAt: number, owner: string, now: number): boolean => {
  if (a.trigger.kind !== 'cron' && a.trigger.kind !== 'once') return false;
  if (a.missed === 'skip') return false;
  const firing = { at: dueAt, key: `t:${dueAt}`, zone: owner };
  return (
    now - dueAt > Math.max(ON_TIME_MS, windowOf(a, firing, nextFiring(timesOf(a, a.trigger), owner, dueAt)))
  );
};
/** The next times, for a sheet. */
export function nextTimes(t: TimeTrigger, owner: string, now: number, count = 3): number[] {
  const found: number[] = [];
  for (let f = nextFiring(t, owner, now); f !== null && found.length < count;)
    f = (found.push(f.at), nextFiring(t, owner, f.at, f.key));
  return found;
}
