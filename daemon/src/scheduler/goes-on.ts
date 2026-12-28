import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';
import type { Automation, AutomationId } from './automation.ts';
import type { StoredHolds } from './holds.ts';
import { nextFiring } from './missed.ts';
import type { Parts } from './parts.ts';
import { isOnTime } from './registries.ts';
import { type Stored, audienceOf, automationsWhere, occurrencesWhere, patchStored } from './rows.ts';
import { timeWords } from './words.ts';

// What the owner has set up goes on until they say otherwise (R-707). Nothing here stops an automation. It says how it goes
// on where something is in its way, and what the owner hears of that.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// -- Results that nobody opens

/** So many deliveries in a row that nobody opened, and it is asked once whether it should go on. It does meanwhile. */
const UNREAD_ASKED_AT = 10;
const UNREAD = 'automation_unread';
export function askIfWanted(t: Tx, h: StoredHolds, s: Stored, a: Automation): void {
  if (s.unread !== UNREAD_ASKED_AT || a.priority === 'high' || isOnTime(a)) return;
  const text = `“${a.name}” has brought ten results in a row that were not opened. It goes on. If you do not want it any more, pause it or switch it off.`;
  h.tell(t, s, UNREAD, text);
}

// -- Failures

/** After so many failures in a row it is tried less and less often, and never less than once a day. */
export const SELDOM_AT = 10;
export const pauseAfter = (failures: number): number =>
  failures < SELDOM_AT ? 0 : Math.min(DAY, HOUR * 2 ** (failures - SELDOM_AT));
/** Before then it is not tried again. What fires it meanwhile waits, and is one with what comes after. */
export function restsUntil(r: Reader, s: Pick<Stored, keyof AutomationId | 'failures'>): number {
  const pause = pauseAfter(s.failures);
  if (pause === 0) return 0;
  const last = r
    .prepare(
      "SELECT max(ended_at) AS at FROM occurrences WHERE bot = ? AND automation = ? AND state = 'failed'",
    )
    .get([s.bot, s.slug])?.['at'];
  return typeof last === 'number' ? last + pause : 0;
}

// -- A time that was missed

/** A run that begins so much later than its time is told of as late. */
const LATE_MS = 30 * MINUTE;
/** One that comes more often than this has its next time soon, and nobody has missed anything of it. */
const SELDOM_MS = 6 * HOUR;
const LATE = 'automation_late';
/** In the transaction that made up for the times that were missed. */
export function tellLate(p: Parts, t: Tx, h: StoredHolds, s: Stored, a: Automation): void {
  if (a.trigger.kind !== 'cron' || isOnTime(a) || a.brief === true) return;
  const now = p.clock.now();
  const [o] = occurrencesWhere(
    t,
    "bot = ? AND automation = ? AND state = 'due' AND due_at <= ?",
    [s.bot, s.slug, now],
    'due_at DESC, id DESC LIMIT 1',
  );
  if (o === undefined || now - o.dueAt <= LATE_MS) return;
  const zone = ownerZone(t);
  const next = nextFiring(a.trigger, zone, o.dueAt);
  if (next !== null && next.at - o.dueAt < SELDOM_MS) return;
  const times = occurrencesWhere(t, "folded_into = ? AND reason = 'missed'", [o.id]).length + 1;
  const once = times === 1 ? 'once' : `once for ${times === 2 ? 'both' : `all ${times}`} times`;
  h.tell(
    ...([t, s, LATE] as const),
    `“${a.name}” was due on ${timeWords(o.dueAt, zone)} and could not start then. It runs now, ${once}.`,
    ['ack'],
  );
}

// -- What an older build had stopped

/** The causes by which one stood still until the owner did something, though nobody had asked them for that. */
const OVER = ['unread', 'budget', 'failures', 'check_failed', 'model'];
const GOES_ON = 'automation_goes_on';
const MOST_NAMES = 5;
/**
 * At a start: those holds end by themselves. Each automation waits for its next time, so nothing of the time it stood still
 * is made up for, and the owner is told once for all of them.
 */
export function endOldHolds(t: Tx, h: StoredHolds, nameOf: (s: Stored) => string): void {
  const freed: Stored[] = [];
  for (const s of automationsWhere(t, "holds <> '[]'")) {
    const over = s.holds.filter(({ cause }) => OVER.includes(cause));
    if (over.length === 0) continue;
    h.fromNow(t, s, 'held');
    patchStored(t, s, { failures: 0, budgetHits: 0 });
    for (const { cause } of over) h.end(t, s, cause);
    if (s.enabled && over.length === s.holds.length) freed.push(s);
  }
  const text = (names: string[]): string => {
    const more = names.length - MOST_NAMES;
    const all = `${names.slice(0, MOST_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    return `${all} stood still by itself and ${names.length === 1 ? 'goes' : 'go'} on from the next time. A routine of yours stops only when you say so. Nothing of the time between is made up for.`;
  };
  // The name of private work is told on its own device alone.
  const isShared = (s: Stored): boolean => audienceOf(t, s) === 'space';
  for (const s of freed.filter((x) => !isShared(x))) h.tell(t, s, GOES_ON, text([`“${nameOf(s)}”`]));
  for (const space of new Set(freed.filter(isShared).map((s) => s.space))) {
    const names = freed.filter((s) => isShared(s) && s.space === space).map((s) => `“${nameOf(s)}”`);
    const threadId = noticeThread(t, [space]);
    if (threadId !== null) putNotice(t, { code: GOES_ON, text: text(names), threadId });
  }
}
