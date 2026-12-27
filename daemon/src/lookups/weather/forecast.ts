import type { JsonObject } from '@xinu/proto';
import type { LookupDesk } from '../desk.ts';

declare module '../../host.ts' {
  interface PortMap {
    /** The weather at a place, for the tool, for reminders (L91a) and for what a day needs (L91b). */
    forecast: ForecastPort;
  }
}

export interface Point {
  lat: number;
  lon: number;
}
export interface Town extends Point {
  name: string;
  /** Where it is, so that one of the same name elsewhere is told apart: "Lisbon, Portugal". */
  within: string;
}
/** Everything in metric units, and every time as a clock at the place shows it. */
export interface Hour {
  /** `2026-12-26T14:00`. */
  at: string;
  temperature: number | null;
  /** In percent. The service leaves it out for days that are far away. */
  chance: number | null;
  rain: number;
  code: number;
  wind: number | null;
}
export interface Day {
  /** `2026-12-26`. */
  date: string;
  code: number;
  high: number | null;
  low: number | null;
  rain: number;
  chance: number | null;
  wind: number | null;
  uv: number | null;
  sunrise: string | null;
  sunset: string | null;
}
export interface Forecast {
  /** The name of the time zone there. */
  zone: string;
  now: { temperature: number | null; feels: number | null; rain: number; code: number; wind: number | null };
  hours: Hour[];
  days: Day[];
  /** When it was read. Whoever shows it says so when that is not just now. */
  readAt: number;
}
export interface ForecastPort {
  /** Whether the owner has it switched on. Without that nothing is asked, and both others throw. */
  isOn(): boolean;
  /**
   * The next ten days there. The place is rounded to a tenth of a degree before anything leaves. `maxAgeMs`: how old an
   * answer may be before the service is asked again; when it is silent the last one is given as long as it is no older
   * than `KEPT_MS`, so whoever acts on it looks at `readAt`. `isKept` is false for the place of the owner's phone.
   */
  at(
    place: Point,
    o: { space: string; signal: AbortSignal; maxAgeMs?: number; isKept?: boolean },
  ): Promise<Forecast>;
  /** The towns of this name, or with this postcode, the best known first. */
  towns(name: string, o: { space: string; signal: AbortSignal }): Promise<Town[]>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The service has a new forecast about once an hour. */
const FRESH_MS = 30 * MINUTE;
/** An older one fires no reminder either (L91a, rule 44). */
export const KEPT_MS = 6 * HOUR;

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {};
const wrong = (what: string): never => {
  throw new TypeError(`the forecast has no ${what}`);
};
const numberOr = <T>(v: unknown, other: T): number | T =>
  typeof v === 'number' && Number.isFinite(v) ? v : other;
const codeOf = (v: unknown): number => {
  const n = numberOr(v, null);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 99 ? n : -1;
};
const DATE = /^\d{4}-\d\d-\d\d$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
const timeOr = (v: unknown): string | null => (typeof v === 'string' && TIME.test(v) ? v : null);

/** The rows of a block of lists, all of the length of `time`. */
function rowsOf(block: unknown, form: RegExp, names: readonly string[]): Fields[] {
  const all = fields(block);
  const { time } = all;
  if (!Array.isArray(time) || time.length === 0) return wrong('times');
  return time.map((at: unknown, i) => {
    if (typeof at !== 'string' || !form.test(at)) return wrong('time of a row');
    const row = names.map((name) => {
      const list = all[name];
      return [name, Array.isArray(list) && list.length === time.length ? list[i] : wrong(name)] as const;
    });
    return { at, ...Object.fromEntries(row) };
  });
}

/** Holds the answer to the form of the documentation. What is missing is never made up. */
export function readForecast(answer: unknown): Omit<Forecast, 'readAt'> {
  const { timezone, current, hourly, daily } = fields(answer);
  if (typeof timezone !== 'string') return wrong('time zone');
  // Throws at a name that is none.
  Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timezone);
  const now = fields(current);
  const hours = rowsOf(hourly, TIME, [
    ...['temperature_2m', 'precipitation_probability', 'precipitation', 'weather_code', 'wind_speed_10m'],
  ]);
  const days = rowsOf(daily, DATE, [
    ...['weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum'],
    ...['precipitation_probability_max', 'wind_speed_10m_max', 'uv_index_max', 'sunrise', 'sunset'],
  ]);
  return {
    zone: timezone,
    now: {
      temperature: numberOr(now['temperature_2m'], null),
      feels: numberOr(now['apparent_temperature'], null),
      rain: numberOr(now['precipitation'], 0),
      code: codeOf(now['weather_code']),
      wind: numberOr(now['wind_speed_10m'], null),
    },
    hours: hours.map((h) => ({
      at: String(h['at']),
      temperature: numberOr(h['temperature_2m'], null),
      chance: numberOr(h['precipitation_probability'], null),
      rain: numberOr(h['precipitation'], 0),
      code: codeOf(h['weather_code']),
      wind: numberOr(h['wind_speed_10m'], null),
    })),
    days: days.map((d) => ({
      date: String(d['at']),
      code: codeOf(d['weather_code']),
      high: numberOr(d['temperature_2m_max'], null),
      low: numberOr(d['temperature_2m_min'], null),
      rain: numberOr(d['precipitation_sum'], 0),
      chance: numberOr(d['precipitation_probability_max'], null),
      wind: numberOr(d['wind_speed_10m_max'], null),
      uv: numberOr(d['uv_index_max'], null),
      sunrise: timeOr(d['sunrise']),
      sunset: timeOr(d['sunset']),
    })),
  };
}

const NAME = 80;
const named = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
        .trim()
        .slice(0, NAME)
    : '';

/** Without a match the service leaves the list out. */
export function readTowns(answer: unknown): Town[] {
  const { results = [] } = fields(answer);
  if (!Array.isArray(results)) return wrong('list of towns');
  return results.flatMap((x: unknown) => {
    const { name, latitude, longitude, country, admin1 } = fields(x);
    const [lat, lon] = [numberOr(latitude, null), numberOr(longitude, null)];
    if (named(name) === '' || lat === null || lon === null) return [];
    const parts = [named(admin1), named(country)].filter((p) => p !== '' && p !== named(name));
    return [{ ...{ name: named(name), lat, lon }, within: parts.join(', ') }];
  });
}

/** About 11 kilometres: more is not told to the service (SEC-410). */
const tenth = (n: number): number => Number(n.toFixed(1)) + 0;

export function forecastPort(desk: LookupDesk, isOn: () => boolean): ForecastPort {
  return {
    isOn,
    async at({ lat, lon }, { space, signal, maxAgeMs = FRESH_MS, isKept = true }) {
      const { value, readAt } = await desk.ask({
        ...{ service: 'weather', row: 'forecast', space, signal, freshMs: maxAgeMs, keepMs: KEPT_MS },
        isKept,
        values: { latitude: tenth(lat), longitude: tenth(lon) },
        read: (answer) => readForecast(answer) as unknown as JsonObject,
      });
      return { ...(value as unknown as Omit<Forecast, 'readAt'>), readAt };
    },
    async towns(name, { space, signal }) {
      const { value } = await desk.ask({
        // A town stays where it is.
        ...{ service: 'weather', row: 'towns', space, signal, freshMs: 30 * DAY, keepMs: 30 * DAY },
        values: { name },
        read: (answer) => readTowns(answer) as unknown as JsonObject[],
      });
      return value as unknown as Town[];
    },
  };
}
