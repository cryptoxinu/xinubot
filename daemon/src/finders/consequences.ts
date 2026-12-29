import { freeIn } from '../connectors/calendar/time.ts';
import { dayOf, localWhen } from '../engine/zone.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { automationsWhere, audienceOf } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { TRIPS } from '../trackers/domains.ts';
import { liveRows } from '../trackers/rows.ts';
import { segmentOf } from '../trackers/segments.ts';
import { momentOf } from '../trackers/values.ts';
import { legLine } from './ahead.ts';
import { type Clock, type Placed, eventKey, othersIn, takesTime } from './kinds/calendar.ts';
import { findsWhere, openOf } from './rows.ts';
import type { Repair } from './types.ts';

const MINUTE = 60_000;
interface Slot {
  start: number;
  end: number;
}
const slot = ({ e }: Placed): Slot => ({ start: e.startUtc, end: e.endUtc });
const overlaps = (a: Slot, b: Slot) => a.start < b.end && a.end > b.start;

// Only propose time inside the fortnight we actually read. A quarter of an hour either side stays free.
function alternatives(o: Clock, busy: Slot[], length: number): Slot[] {
  if (length <= 0 || length > 240 * MINUTE) return [];
  const slots = freeIn({ start: o.now + 60 * MINUTE, end: o.now + 14 * 24 * 60 * MINUTE }, busy, {
    dayStart: '09:00',
    dayEnd: '18:00',
    zone: o.zone,
    minMinutes: Math.ceil(length / MINUTE) + 30,
  });
  const days = new Map<string, Slot>();
  for (const x of slots) {
    const day = dayOf(x.start, o.zone).name;
    if (Temporal.PlainDate.from(day).dayOfWeek > 5 || days.has(day)) continue;
    const at = Math.ceil(x.start / MINUTE + 15) * MINUTE;
    if (at + length <= x.end) days.set(day, { start: at, end: at + length });
    if (days.size === 3) break;
  }
  return [...days.values()];
}

/** Explain what follows a change. Every suggestion leaves sending and calendar edits to the owner. */
export function consequences(
  t: Tx,
  space: string,
  event: string,
  old: Slot & { guests?: string[] },
  after: Slot | undefined,
  o: Clock & { complete: boolean; busy: Placed[]; reminders: Reminders | null },
): { lines: string[]; sources: string[]; repairs: Repair[] } {
  const lines: string[] = [];
  const sources: string[] = [];
  const repairs: Repair[] = [];
  const remind = (text: string) => {
    lines.push(text);
    repairs.push({
      act: 'remind',
      line: lines.length,
      label: ('Remind me · ' + text).slice(0, 40),
      text: text.slice(0, 300),
    });
  };
  if (o.reminders)
    for (const s of automationsWhere(t, "space=? AND enabled=1 AND holds='[]' AND substr(slug,1,2)='r-'", [
      space,
    ])) {
      if (audienceOf(t, s) !== 'space') continue;
      const w = o.reminders.watch(t, s)?.wait;
      if (!w || !('event' in w) || !('beforeMinutes' in w) || w.account + ':' + w.event !== event) continue;
      const text = o.reminders.about(t, s).text ?? 'Reminder';
      remind(
        after
          ? text +
              ' follows the event to ' +
              localWhen(after.start - w.beforeMinutes * MINUTE, o.zone).slice(0, 16)
          : text + ' needs a new time.',
      );
      sources.push(...s.labels.privateSources);
    }
  const current = o.busy.find((x) => eventKey(x) === event);
  const guests = new Set(
    current && after ? othersIn(current.e).map((p) => p.address.toLowerCase()) : (old.guests ?? []),
  );
  const waiting = openOf(t, space, 'waits_for_you').filter(
    (f) => guests.has(f.fields.handle?.toLowerCase() ?? '') && !f.fields.isStranger,
  );
  for (const f of waiting) {
    const text = 'Waiting for your reply: ' + f.title;
    sources.push(...f.labels.privateSources);
    if (f.accountId && f.fields.threadId && f.fields.messageId) {
      lines.push(text);
      repairs.push({
        act: 'draft',
        line: lines.length,
        label: ('Draft to ' + (f.fields.handle ?? f.title)).slice(0, 40),
        account: f.accountId,
        threadId: f.fields.threadId,
        messageId: f.fields.messageId,
      });
    } else remind(text);
  }
  for (const f of findsWhere(t, 'space=? AND prepared LIKE \'%"held"%\'', [space])) {
    for (const { hold } of f.prepared) {
      if (hold?.state !== 'held' || !hold.accountId || !hold.id) continue;
      const x = o.busy.find((x) => eventKey(x) === hold.accountId + ':' + hold.id);
      if (!x) continue;
      const linked = !!after && guests.has(f.fields.handle ?? '');
      if (!linked && !overlaps(slot(x), old) && !(after && overlaps(slot(x), after))) continue;
      remind(
        (linked
          ? 'Releasing the hold for '
          : after && overlaps(slot(x), after)
            ? 'Move the hold for '
            : 'Review the hold for ') + f.title,
      );
      sources.push(...f.labels.privateSources);
    }
  }
  const busy = o.busy.filter((x) => takesTime(x.e)).map(slot);
  for (const row of liveRows(t, { space, slug: TRIPS })) {
    const leg = segmentOf(row);
    if (!leg.start || leg.status === 'cancelled') continue;
    const start = momentOf(leg.start);
    const range = { start, end: leg.end ? momentOf(leg.end) : start + 60 * MINUTE };
    if (leg.kind === 'flight' || leg.kind === 'other') busy.push(range);
    if (!overlaps(old, range) && !(after && overlaps(after, range))) continue;
    remind('Check your journey: ' + legLine(leg) + (leg.hours ? ' · ' + leg.hours : ''));
    sources.push(...row.labels.privateSources);
  }
  if (o.complete) {
    const span = after ?? old;
    const times = alternatives(o, busy, span.end - span.start);
    for (const time of times) {
      const stamp = localWhen(time.start, o.zone).slice(0, 16);
      lines.push('Free at ' + stamp);
      repairs.push({ act: 'hold', line: lines.length, label: 'Hold ' + stamp, slot: time });
    }
  }
  return { lines, sources, repairs };
}
