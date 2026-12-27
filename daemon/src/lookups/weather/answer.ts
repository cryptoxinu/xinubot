import type { JsonObject } from '@xinu/proto';
import { given } from '../parts.ts';
import { type Units, clockText, degreeSign, degrees, rainfall, speed } from '../units.ts';
import type { Day, Forecast, Hour } from './forecast.ts';
import { skyOf } from './sky.ts';

/** Whether something falls that day, worked out here and not by a model: one takes an umbrella for `likely`. */
export type Wet = 'likely' | 'possible' | 'unlikely';
export interface DayAnswer {
  day: Day;
  /** Of today: from now on. */
  hours: Hour[];
  wet: Wet;
  chance: number | null;
  rain: number;
  /** From the first hour that may be wet to the end of the last one, in minutes after midnight. */
  window: { from: number; to: number } | null;
  isToday: boolean;
}

const minutesOf = (at: string): number => Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
/** In an hour like this somebody gets wet. */
const isWet = (h: Hour): boolean =>
  h.rain >= 0.3 || (h.rain >= 0.1 && (h.chance ?? 0) >= 40) || (h.chance ?? 0) >= 60;

/** The clock at the place, `2026-12-26T14:05`. */
export const clockAt = (now: number, zone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(zone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });

export function dayAnswer(f: Forecast, day: Day, now: number): DayAnswer {
  const clock = clockAt(now, f.zone);
  const isToday = clock.slice(0, 10) === day.date;
  const all = f.hours.filter((h) => h.at.slice(0, 10) === day.date);
  // What fell this morning gets nobody wet tonight. The hour that has begun still counts.
  const hours = isToday ? all.filter((h) => h.at.slice(0, 13) >= clock.slice(0, 13)) : all;
  const chances = hours.flatMap((h) => h.chance ?? []);
  const chance = chances.length > 0 ? Math.max(...chances) : isToday ? null : day.chance;
  const rain = hours.length > 0 ? hours.reduce((n, h) => n + h.rain, 0) : day.rain;
  const wetHours = hours.filter(isWet);
  const [first, last] = [wetHours[0], wetHours.at(-1)];
  return {
    ...{ day, hours, chance, rain, isToday },
    wet: wetOf(chance, rain),
    window:
      first === undefined || last === undefined
        ? null
        : { from: minutesOf(first.at), to: minutesOf(last.at) + 60 },
  };
}
function wetOf(chance: number | null, rain: number): Wet {
  if (rain >= 2 || (rain >= 0.3 && (chance ?? 100) >= 60)) return 'likely';
  return rain >= 0.3 || (chance ?? 0) >= 30 ? 'possible' : 'unlikely';
}

const dayName = (date: string): string =>
  Temporal.PlainDate.from(date).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = (date: string): string =>
  Temporal.PlainDate.from(date).toLocaleString('en-GB', { weekday: 'short', day: 'numeric' });
/** "all day", "14:00 to 18:00". */
const windowText = ({ window: w, isToday }: DayAnswer, u: Units): string | null => {
  if (w === null) return null;
  if (w.from === 0 && w.to >= 1440) return 'all day';
  const start = isToday && w.from <= 0 ? 'now' : clockText(w.from, u);
  return w.to >= 1440 ? `from ${start}` : `${start} to ${clockText(w.to, u)}`;
};
const range = ({ low, high }: Day, u: Units): string | null =>
  low === null || high === null ? null : `${degrees(low, u)} to ${degrees(high, u)}`;
const fallsOf = (d: Day): string => (skyOf(d.code).falls === 'snow' ? 'Snow' : 'Rain');
/** Never "0%" for a chance that nobody has told. */
const percent = (n: number | null): string | null => (n === null ? null : `${Math.round(n)}%`);

/** One day for the model: words and numbers as they stand on the card, so that both say the same. */
export function dayFacts(a: DayAnswer, u: Units): JsonObject {
  const { day } = a;
  return given({
    ...{ date: day.date, name: dayName(day.date), sky: skyOf(day.code).words },
    temperature: range(day, u),
    ...{ [fallsOf(day).toLowerCase()]: a.wet, chance: percent(a.chance), amount: rainfall(a.rain, u) },
    ...{ wet: windowText(a, u), wind: day.wind === null ? null : speed(day.wind, u) },
    uv: day.uv === null ? null : Math.round(day.uv),
    sunset: day.sunset === null ? null : clockText(minutesOf(day.sunset), u),
  });
}
export const nowFacts = ({ now }: Forecast, u: Units): JsonObject =>
  given({
    sky: skyOf(now.code).words,
    temperature: now.temperature === null ? null : degrees(now.temperature, u),
    feels: now.feels === null ? null : degrees(now.feels, u),
    wind: now.wind === null ? null : speed(now.wind, u),
  });

const stat = (id: string, label: string, value: string, note: string | null): JsonObject => ({
  ...{ type: 'stat', id, label, value },
  ...(note === null ? {} : { note }),
});

/** What stands for the place of the owner's phone, which nobody names. */
export const HERE = 'where you are';
const titleOf = (place: string): string =>
  (place === HERE ? `Weather ${HERE}` : `Weather in ${place}`).slice(0, 80);

/** The card: one day as its two numbers that matter, several days as rows. */
export function weatherView(o: {
  place: string;
  forecast: Forecast;
  days: readonly DayAnswer[];
  units: Units;
  credit: string;
}): JsonObject {
  const { place, forecast, days, units: u, credit } = o;
  const [first] = days;
  const foot = { type: 'text', id: 'source', text: `${credit}. Temperatures in ${degreeSign(u)}.` };
  if (first === undefined || days.length > 1)
    return {
      ...{ title: titleOf(place), lead: 'days' },
      blocks: [{ type: 'list', id: 'days', lead: 'emoji', rows: days.map((a) => rowOf(a, u)) }, foot],
    };
  const { day, isToday } = first;
  const sky = skyOf(isToday ? forecast.now.code : day.code);
  const windy = day.wind === null ? null : `Wind up to ${speed(day.wind, u)}`;
  const nowText =
    isToday && forecast.now.temperature !== null ? `${degrees(forecast.now.temperature, u)} now` : null;
  const wet = windowText(first, u);
  const amount = first.rain < 0.1 ? null : rainfall(first.rain, u);
  const numbers = [
    stat(
      'rain',
      isToday ? `${fallsOf(day)}, rest of today` : fallsOf(day),
      percent(first.chance) ?? { likely: 'Likely', possible: 'Possible', unlikely: 'Unlikely' }[first.wet],
      [amount, wet].filter((x) => x !== null).join(', ') ||
        (first.wet === 'unlikely' ? 'Likely dry' : 'A few drops'),
    ),
    stat('temperature', 'Temperature', range(day, u) ?? 'Not known', nowText ?? windy),
  ];
  return {
    ...{ title: titleOf(place), aside: dayName(day.date), lead: 'sky' },
    blocks: [
      {
        type: 'text',
        id: 'sky',
        strong: `${sky.emoji} ${sky.words}`,
        text: windy === null ? (place === HERE ? 'Where you are' : place) : `${windy}.`,
      },
      { type: 'columns', id: 'numbers', blocks: ['rain', 'temperature'] },
      ...numbers,
      foot,
    ],
  };
}
function rowOf(a: DayAnswer, u: Units): JsonObject {
  const { day } = a;
  const sky = skyOf(day.code);
  const chance = percent(a.chance);
  const wet = a.wet === 'unlikely' ? null : windowText(a, u);
  return {
    ...{ id: day.date, emoji: sky.emoji, title: a.isToday ? 'Today' : shortDay(day.date) },
    detail: [sky.words, wet].filter((x) => x !== null).join(', '),
    end: range(day, u) ?? 'Not known',
    ...(chance === null ? {} : { endNote: `${fallsOf(day)} ${chance}` }),
  };
}
