import type { CallHours } from '@xinu/proto';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 24 * 60 * 60_000;
/** Of the United States, by their names in the list of the world's time zones. */
const ZONES = new Set(
  [
    ...[
      'New_York',
      'Detroit',
      'Chicago',
      'Menominee',
      'Denver',
      'Boise',
      'Phoenix',
      'Los_Angeles',
      'Anchorage',
    ],
    ...['Juneau', 'Sitka', 'Metlakatla', 'Yakutat', 'Nome', 'Adak'],
    ...['Louisville', 'Monticello'].map((x) => `Kentucky/${x}`),
    ...['Indianapolis', 'Vincennes', 'Winamac', 'Marengo', 'Petersburg', 'Vevay', 'Tell_City', 'Knox'].map(
      (x) => `Indiana/${x}`,
    ),
    ...['Center', 'New_Salem', 'Beulah'].map((x) => `North_Dakota/${x}`),
  ]
    .map((x) => `America/${x}`)
    .concat('Pacific/Honolulu'),
);

const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Why these are no opening hours; null: they are. */
export function faultIn(h: CallHours): string | null {
  if (!ZONES.has(h.zone)) return 'the time zone is none of the United States';
  if (h.open.length === 0 || h.open.every((o) => o.days.length === 0)) return 'it says no opening hours';
  const isRight = h.open.every(
    ({ from, to }) => TIME.test(from) && (TIME.test(to) || to === '24:00') && minutes(from) < minutes(to),
  );
  return isRight ? null : 'each time goes from HH:MM to a later HH:MM of the same day, or to 24:00';
}

/** The day of the week and the minute there. */
function there(zone: string, at: number): { day: number; minute: number } {
  const z = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return { day: z.dayOfWeek % 7, minute: z.hour * 60 + z.minute };
}

/** When the business closes, if it is open at this moment; null: it is closed. */
export function closesAt(h: CallHours, at: number): number | null {
  const { day, minute } = there(h.zone, at);
  const now = h.open.find((o) => o.days.includes(day) && minutes(o.from) <= minute && minute < minutes(o.to));
  if (now === undefined) return null;
  const z = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(h.zone);
  const date = now.to === '24:00' ? z.toPlainDate().add({ days: 1 }) : z.toPlainDate();
  const time = Temporal.PlainTime.from(now.to === '24:00' ? '00:00' : now.to);
  return date.toZonedDateTime({ timeZone: h.zone, plainTime: time }).epochMilliseconds;
}

/** When it opens next, in words. */
export function opensNext(h: CallHours, at: number): string {
  const { day, minute } = there(h.zone, at);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const on = (day + ahead) % 7;
    const [first] = h.open
      .filter((o) => o.days.includes(on) && (ahead > 0 || minutes(o.from) > minute))
      .map((o) => o.from)
      .sort();
    if (first !== undefined) return `${ahead === 0 ? 'today' : (DAYS[on] ?? '')} at ${first} (${h.zone})`;
  }
  return 'at no time that it says';
}

/** The end of a sheet: when the business closes, and within a day in any case. */
export const endOf = (closes: number, now: number): number => Math.min(closes, now + DAY_MS);
