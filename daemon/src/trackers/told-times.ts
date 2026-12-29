import type { EventTime } from '../connectors/calendar/time.ts';
import { utcOf } from '../connectors/calendar/time.ts';
import type { SaidEvent } from '../connectors/dav/events.ts';
import type { PassLine } from '../documents/pass.ts';

// A calendar file and a pass give their times for programs: by UTC, with an offset, or on the clock of whoever made the
// file. A reader has to work out what the clock of the place shows then. So the line of such a time is kept with its moment,
// and what a reader makes of it counts only when it is that very moment.

const MINUTE_MS = 60_000;

/** A line of the text that names one moment, whatever the clock of its place shows. */
export interface ToldTime {
  line: string;
  /** In minutes since 1970. */
  minute: number;
}
export interface ToldWords {
  text: string;
  times: ToldTime[];
}
export const minuteOf = (at: number): number => Math.floor(at / MINUTE_MS);

const isLine = (x: string): boolean => x !== '';
function timeLine(label: string, t: EventTime, isOnItsClock: boolean): string {
  if (t.kind === 'all_day') return `${label}: ${t.date}`;
  const [day = '', time = ''] = t.at.split('T');
  const by = isOnItsClock ? '' : t.timeZone === 'UTC' ? ', by UTC' : `, on the clock of ${t.timeZone}`;
  return `${label}: ${day} at ${time}${by}`;
}

/** What a calendar file says of its events, as a text for a reader. */
export function wordsOfEvents(events: readonly SaidEvent[]): ToldWords {
  const times: ToldTime[] = [];
  const text = events.map((e) => {
    const time = (label: string, side: 'start' | 'end'): string => {
      const t = e[side];
      if (t === null) return '';
      const isOnItsClock = e.onItsClock.includes(side);
      const line = timeLine(label, t, isOnItsClock);
      if (t.kind === 'timed' && !isOnItsClock) times.push({ line, minute: minuteOf(utcOf(t, 'UTC')) });
      return line;
    };
    return [
      `Event: ${e.title}`,
      ...[e.place === '' ? '' : `Place: ${e.place}`, time('Begins', 'start'), time('Ends', 'end')],
      ...[e.isOff ? 'Status: cancelled' : '', e.notes],
    ]
      .filter(isLine)
      .join('\n');
  });
  return { text: text.join('\n\n'), times };
}

const STAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/i;
/** What a pass says, as a text for a reader. */
export function wordsOfPass(lines: readonly PassLine[]): ToldWords {
  const times: ToldTime[] = [];
  const text = lines.map(([label, value]) => {
    const [all, day, time, utc, sign, hours, minutes] = STAMP.exec(value) ?? [];
    if (all === undefined || day === undefined || time === undefined) return `${label}: ${value}`;
    const at = Date.parse(`${day}T${time}Z`);
    if (Number.isNaN(at)) return `${label}: ${value}`;
    const plain = `${label}: ${day} at ${time}`;
    if (utc === undefined && sign === undefined) return plain;
    const ahead = (sign === '-' ? -1 : 1) * (Number(hours ?? 0) * 60 + Number(minutes ?? 0));
    const line =
      ahead === 0
        ? `${plain}, by UTC`
        : `${plain}, on a clock ${Math.abs(ahead) / 60} hours ${ahead < 0 ? 'behind' : 'ahead of'} UTC`;
    times.push({ line, minute: minuteOf(at) - ahead });
    return line;
  });
  return { text: text.join('\n'), times };
}
