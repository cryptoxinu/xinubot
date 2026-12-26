import { DAY_MINUTES, hour24, timeOf } from './dayparts.ts';
import type { BareHour } from './form.ts';

/** How the device of the owner shows a time. */
export type ClockForm = '24h' | '12h';

const half = (minutes: number): string => {
  const hour = Math.floor(minutes / 60);
  if (hour < 5 || hour >= 22) return 'at night';
  return hour < 12 ? 'in the morning' : hour < 18 ? 'in the afternoon' : 'in the evening';
};
/** `14:00`, or `2:00 in the afternoon`: never an hour that can be two (rule 63). */
export function fullTime(minutes: number, form: ClockForm): string {
  const n = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  if (form === '24h') return timeOf(n);
  const [hour = '0', minute = '00'] = timeOf(n).split(':');
  return `${Number(hour) % 12 === 0 ? 12 : Number(hour) % 12}:${minute} ${half(n)}`;
}

const dayName = (d: Temporal.PlainDate): string => d.toLocaleString('en-GB', { weekday: 'long' });
/** `Friday, 22 January, 14:00`; of a midnight both days, `midnight from Thursday to Friday, 22 January`. */
export function fullWhen(at: Temporal.PlainDateTime, form: ClockForm, today: Temporal.PlainDate): string {
  const date = at.toPlainDate();
  const year = date.year === today.year ? '' : ` ${date.year}`;
  const day = `${dayName(date)}, ${date.day} ${date.toLocaleString('en-GB', { month: 'long' })}${year}`;
  if (at.hour === 0 && at.minute === 0)
    return `midnight from ${dayName(date.subtract({ days: 1 }))} to ${day}`;
  return `${day}, ${fullTime(at.hour * 60 + at.minute, form)}`;
}

/** After a bare hour: the one tap that takes the other half, `2:00 at night instead`. */
export function otherHalf(
  { hour, minute, took }: BareHour,
  form: ClockForm,
): { time: string; label: string } {
  const minutes = hour24(hour, took === 'am' ? 'pm' : 'am') * 60 + minute;
  return { time: timeOf(minutes), label: `${fullTime(minutes, form)} instead` };
}
