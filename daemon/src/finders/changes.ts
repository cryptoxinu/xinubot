import { consequences } from './consequences.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { sourceRef } from '../connectors/shared/handles.ts';
import { dayOf, localWhen } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from './rows.ts';
import type { Finds } from './book.ts';
import { type Clock, type Placed, eventKey, othersIn, takesTime } from './kinds/calendar.ts';

const STREAM = 'today.events';
interface Seen {
  id: string;
  title: string;
  start: number;
  end: number;
  place: string;
  calendar: string;
  guests?: string[];
}
const stamp = (at: number, zone: string) => localWhen(at, zone).slice(0, 16);

/** Missing data is not a cancellation. Only a complete read of the same account advances its cursor. */
export function changed(
  t: Tx,
  finds: Finds,
  account: string,
  space: string,
  events: Placed[],
  o: Clock & { complete: boolean; busy: Placed[]; reminders: Reminders | null },
): void {
  if (!t.prepare('SELECT 1 FROM accounts WHERE id=? AND space=?').get([account, space])) return;
  const row = t
    .prepare('SELECT position FROM cursors WHERE account_id=? AND stream=?')
    .get([account, STREAM]);
  const before: Seen[] = row === undefined ? [] : (JSON.parse(String(row['position'])) as Seen[]);
  const next = events
    .filter(
      (x) =>
        x.e.accountId === account && !x.isStrange && takesTime(x.e) && x.e.endUtc > o.now - 2 * 3_600_000,
    )
    .map(({ e }) => ({
      id: e.id,
      calendar: e.calendarId,
      guests: othersIn(e)
        .slice(0, 20)
        .map((p) => p.address.toLowerCase()),
      title: e.title.slice(0, 150),
      start: e.startUtc,
      end: e.endUtc,
      place: e.location?.slice(0, 150) ?? '',
    }));
  const clean = t.cleanJson(next, null) as unknown as Seen[];
  const byId = new Map(clean.map((e) => [e.id, e]));
  for (const f of openOf(t, space, 'travel')) {
    if (f.accountId !== account) continue;
    const event = f.fields.events?.[0];
    const old = before.find((x) => account + ':' + x.id === event);
    const latest = old && byId.get(old.id);
    if (!old || !latest || latest.start !== old.start || latest.place !== old.place) finds.drop(t, f);
  }
  for (const old of before) {
    const after = byId.get(old.id);
    // An elapsed appointment falling off the front of the window is not a cancellation.
    if (
      old.start <= o.now &&
      !after &&
      !events.some((x) => x.e.accountId === account && x.e.id === old.id && x.e.status === 'cancelled')
    )
      continue;
    if (after && after.start === old.start && after.end === old.end && after.place === old.place) continue;
    const event = account + ':' + old.id;
    // A second move replaces the first explanation in Today.
    for (const f of openOf(t, space, 'change')) if (f.fields.events?.includes(event)) finds.drop(t, f);
    const what =
      after === undefined
        ? events.some((x) => x.e.accountId === account && x.e.id === old.id && x.e.status === 'cancelled')
          ? 'was cancelled'
          : 'is no longer on the calendar'
        : after.start !== old.start
          ? 'moved'
          : after.end !== old.end
            ? 'changed length'
            : 'changed location';
    const lines = [
      after === undefined
        ? 'Was at ' + stamp(old.start, o.zone)
        : stamp(old.start, o.zone) +
          ' → ' +
          stamp(after.start, o.zone) +
          '–' +
          stamp(after.end, o.zone).slice(11),
    ];
    if (after && old.place !== after.place)
      lines.push((old.place || 'No place') + ' → ' + (after.place || 'No place'));
    const repair = consequences(t, space, event, old, after, o);
    if (after)
      for (const x of events) {
        if (
          !x.isStrange &&
          takesTime(x.e) &&
          eventKey(x) !== event &&
          x.e.startUtc < after.end &&
          x.e.endUtc > after.start
        ) {
          if (x.space === space) repair.sources.push(sourceRef(x.e.accountId, x.e.id));
          lines.push('Now overlaps ' + (x.space === space ? x.e.title : 'busy time'));
        }
      }
    lines.splice(1, 0, ...repair.lines);
    for (const [line, text] of lines.entries()) {
      if (line <= repair.lines.length) continue;
      repair.repairs.push({
        act: 'remind',
        line,
        label: ('Remind me · ' + text).slice(0, 40),
        text: text.slice(0, 300),
      });
    }
    finds.offer(t, {
      kind: 'change',
      space,
      accountId: account,
      key: event + ':' + String(o.now),
      alike: event,
      title: (after?.title ?? old.title) + ' ' + what,
      why: lines.join('. ').slice(0, 400),
      fields: {
        repairs: repair.repairs.filter((r) => r.line < 128),
        events: [event],
        lines: lines.slice(0, 128).map((x) => x.slice(0, 300)),
      },
      showsAt: o.now,
      endsAt: dayOf(dayOf(o.now, o.zone).to, o.zone).to,
      from: [{ kind: 'event', label: old.title, accountId: account }],
      labels: {
        private: true,
        untrusted: true,
        spaces: [space],
        privateSources: [sourceRef(account, old.id), ...repair.sources],
      },
    });
  }
  t.prepare(
    `INSERT INTO cursors(account_id,stream,position,created_at) VALUES(?,?,?,?)
 ON CONFLICT(account_id,stream) DO UPDATE SET position=excluded.position,created_at=excluded.created_at`,
  ).run([account, STREAM, JSON.stringify(clean), o.now]);
}
