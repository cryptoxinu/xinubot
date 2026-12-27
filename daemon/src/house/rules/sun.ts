import type { Place, WhenSun } from './types.ts';

// Rise and set by the equations of NOAA, from two numbers and the date. No request leaves for it (R-480). A place that is
// rounded to a tenth of a degree moves them by less than a minute.

const DAY = 86_400_000;
const MINUTE = 60_000;
const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const deg = (radians: number): number => (radians * 180) / Math.PI;
/** Half of the disc and what the air bends: then its upper edge touches the horizon. */
const HORIZON = -0.833;
/** So many days on it has risen again, also where a night lasts for months. */
const MOST_DAYS = 200;

/** `turn`: the equation of time in minutes; `height`: how far the sun stands from the equator, in degrees. */
function sunAt(at: number): { turn: number; height: number } {
  const t = (at / DAY + 2_440_587.5 - 2_451_545) / 36_525;
  const long = (280.46646 + t * (36_000.76983 + t * 0.0003032)) % 360;
  const anomaly = 357.52911 + t * (35_999.05029 - 0.0001537 * t);
  const round = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = rad(anomaly);
  const centre =
    Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m) * 0.000289;
  const node = rad(125.04 - 1934.136 * t);
  const seen = rad(long + centre - 0.00569 - 0.00478 * Math.sin(node));
  const tilt = rad(
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(node),
  );
  const y = Math.tan(tilt / 2) ** 2;
  const l = rad(long);
  const turn =
    4 *
    deg(
      y * Math.sin(2 * l) -
        2 * round * Math.sin(m) +
        4 * round * y * Math.sin(m) * Math.cos(2 * l) -
        0.5 * y * y * Math.sin(4 * l) -
        1.25 * round * round * Math.sin(2 * m),
    );
  return { turn, height: deg(Math.asin(Math.sin(tilt) * Math.sin(seen))) };
}

const degreesOf = ({ lat, lon }: Place): { lat: number; lon: number } => ({ lat: lat / 10, lon: lon / 10 });

/** When it rises or sets on that day of the house. Null: it does neither, near the poles. */
export function sunOn(day: string, sun: 'rise' | 'set', place: Place): number | null {
  const { lat, lon } = degreesOf(place);
  const noon = Temporal.PlainDate.from(day).toZonedDateTime({
    ...{ timeZone: place.tz, plainTime: '12:00' },
  }).epochMilliseconds;
  // The moment at which it stands highest there, next to the noon of that day.
  const start = Math.round((noon - (720 - 4 * lon) * MINUTE) / DAY) * DAY;
  let at = noon;
  for (let i = 0; i < 3; i++) {
    const { turn, height } = sunAt(at);
    const cos =
      Math.sin(rad(HORIZON)) / (Math.cos(rad(lat)) * Math.cos(rad(height))) -
      Math.tan(rad(lat)) * Math.tan(rad(height));
    if (cos < -1 || cos > 1) return null;
    const half = deg(Math.acos(cos)) * 4;
    at = start + (720 - 4 * lon - turn + (sun === 'rise' ? -half : half)) * MINUTE;
  }
  return Math.round(at / MINUTE) * MINUTE;
}

const dayAt = (at: number, tz: string): Temporal.PlainDate =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(tz).toPlainDate();

export interface SunTime {
  at: number;
  /** Of the house, as `2027-01-22`. */
  day: string;
}
/** The first time after `after` for a trigger. Null: not in half a year. */
export function nextSun({ sun, offset }: WhenSun, place: Place, after: number): SunTime | null {
  // The day before counts too: its sunset with three hours on it can lie after midnight.
  const first = dayAt(after, place.tz).subtract({ days: 1 });
  for (let i = 0; i <= MOST_DAYS; i++) {
    const day = first.add({ days: i }).toString();
    const at = sunOn(day, sun, place);
    if (at !== null && at + offset * 1000 > after) return { at: at + offset * 1000, day };
  }
  return null;
}

export function isSunUp(at: number, place: Place): boolean {
  const { lat, lon } = degreesOf(place);
  const { turn, height } = sunAt(at);
  const minutes = (at % DAY) / MINUTE + turn + 4 * lon;
  const hour = rad(minutes / 4 - 180);
  const up =
    Math.sin(rad(lat)) * Math.sin(rad(height)) + Math.cos(rad(lat)) * Math.cos(rad(height)) * Math.cos(hour);
  return deg(Math.asin(up)) > HORIZON;
}
