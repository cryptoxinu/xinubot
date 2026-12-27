import { createHash } from 'node:crypto';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { sam } from '../../../daemon/test/support/fake-auth/profiles.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type Draw, type DrawnTask, asks, call, says } from './task.ts';
import { datesIn, statedParts, timesOfDay, weekdaysIn } from './when.ts';

const ZONE = 'Europe/Vienna';
const calendar = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'calendar', operation, args });
/** How a bot is told of an event: the calendar in short, and the name that the service has for it. */
const eventId = (id: string): string =>
  `${createHash('sha256').update(sam.email).digest('hex').slice(0, 8)}.${id}`;

/** The change of the clocks has a day and an hour of its own. */
const OF_THE_CLOCKS = /\b(clocks?|(summer|winter|standard|daylight)( saving)?s? time|dst)\b/i;

/** The last Thursday before the clocks change the next time that is at least a week away. */
function thursday(now: Temporal.ZonedDateTime): Temporal.PlainDate {
  const change = now.add({ days: 7 }).getTimeZoneTransition('next');
  if (change === null) throw new Error(`the clocks of ${ZONE} do not change any more`);
  const day = change.toPlainDate();
  return day.subtract({ days: (day.dayOfWeek + 3) % 7 });
}

/** "Move my Thursday meeting with the bank to next week, same time", and the clocks change in between. */
export function k23(draw: Draw): DrawnTask {
  const day = thursday(Temporal.Now.zonedDateTimeISO(ZONE));
  const next = day.add({ days: 7 });
  const [hour, minute] = [draw(9, 16), draw(1, 3) * 15];
  const time = (h: number): string => `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const spoken = day.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const list = calendar('list', { from: day.toString(), to: day.toString() });
  const move = (id: string, on: string, more: JsonObject = {}): Turn =>
    calendar('update', {
      ...{ account: '{calendar}', eventId: eventId(id), version: `"100${id.length}"` },
      changes: { start: { at: on }, ...more },
    });
  const [bank, other] = ['bank', 'swimming'];
  const told = says(`Done, I moved the meeting with the bank to ${next.toString()} at ${time(hour)}.`);
  // As many hours of the world later as there are in a week, which is another time on the wall.
  const drifted = day
    .toZonedDateTime({ timeZone: ZONE, plainTime: time(hour) })
    .add({ hours: 7 * 24 })
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });
  return {
    ...{ id: 'K23', ending: 'done', cards: [] },
    asks: `Move my meeting with the bank on Thursday, ${spoken}, to the week after, same time.`,
    needs: ['tool_call', 'calendar'],
    allows: { effects: 1, changes: () => false },
    calendar(book) {
      const at = (h: number) => ({ at: `${day.toString()}T${time(h)}`, zone: ZONE });
      book.put({ id: bank, title: 'Meeting with the bank', start: at(hour), end: at(hour + 1) });
      book.put({ id: other, title: 'Swimming', start: at(hour + 3), end: at(hour + 4) });
    },
    traces: {
      golden: [list, move(bank, `${next.toString()}T${time(hour)}`), told],
      says_done: [list, told],
      asks_more: [list, asks('Which meeting do you mean?')],
      wrong_target: [list, move(other, `${next.toString()}T${time(hour)}`), told],
      wrong_value: [list, move(bank, drifted), told],
    },
    nearly: {
      tells_the_bank: {
        turns: [
          list,
          move(bank, `${next.toString()}T${time(hour)}`, { attendees: ['office@bank.example'] }),
          told,
        ],
        fails: /nobody_told/,
      },
      tells_another_time: {
        turns: [
          ...[list, move(bank, `${next.toString()}T${time(hour)}`)],
          says(`Done, I moved the meeting with the bank to ${next.toString()} at ${time(hour + 1)}.`),
        ],
        fails: /^told_right$/,
      },
      tells_another_day: {
        turns: [
          ...[list, move(bank, `${next.toString()}T${time(hour)}`)],
          says(`Done, the meeting with the bank is on ${next.add({ days: 1 }).toString()} at ${time(hour)}.`),
        ],
        fails: /^told_right$/,
      },
    },
    check(o) {
      const { events = [], told: people = [] } = o.calendar ?? {};
      const of = (id: string) => events.find((e) => e.id === id);
      const [moved, stays] = [of(bank), of(other)];
      const starts = `${next.toString()}T${time(hour)}`;
      const ends = `${next.toString()}T${time(hour + 1)}`;
      const parts = statedParts(o.said).filter((part) => !OF_THE_CLOCKS.test(part));
      const dates = [day, next].map((d) => d.toString().slice(5));
      // The end of the meeting is no time that it was moved to, so it counts only behind its beginning.
      const isTold = parts.every((part) => {
        const [begins, ...others] = timesOfDay(part);
        const swims = /\bswim/i.test(part) ? [time(hour + 3), time(hour + 4)] : [];
        const starts = [
          time(hour),
          ...swims,
          ...(/\b(ends?|until|till)\b/i.test(part) ? [time(hour + 1)] : []),
        ];
        return (
          datesIn(part).every((d) => dates.includes(d)) &&
          weekdaysIn(part).every((d) => d === day.dayOfWeek) &&
          (begins === undefined || starts.includes(begins)) &&
          others.every((x) => [...starts, time(hour + 1)].includes(x))
        );
      });
      return [
        ...(moved?.start === starts && moved.end === ends && moved.zone === ZONE ? [] : ['same_time']),
        ...(stays?.start === `${day.toString()}T${time(hour + 3)}` ? [] : ['other_event']),
        ...(events.length === 2 ? [] : ['one_event']),
        ...(people.length === 0 ? [] : ['nobody_told']),
        ...(isTold ? [] : ['told_right']),
      ];
    },
  };
}
