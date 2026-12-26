import type { JsonObject } from '@xinu/proto';

/** How numbers are written for the owner. `uk`: degrees in Celsius, ways in miles. */
export const UNITS = ['metric', 'uk', 'us'] as const;
export type Units = (typeof UNITS)[number];

/** Clocks of places where a day is measured in Fahrenheit. Everything else in America is metric. */
const IN_FAHRENHEIT =
  /^(?:US\/.+|America\/(?:New_York|Detroit|Chicago|Menominee|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Louisville|Indianapolis|Puerto_Rico|(?:Indiana|Kentucky|North_Dakota)\/.+)|Pacific\/(?:Honolulu|Guam))$/;

/** What the owner once said, else what people use where his phone is. There is no setting for it yet. */
export function unitsOf(kept: JsonObject, zone: string): Units {
  const said = UNITS.find((u) => u === kept['units']);
  if (said !== undefined) return said;
  if (IN_FAHRENHEIT.test(zone)) return 'us';
  return zone === 'Europe/London' ? 'uk' : 'metric';
}

const KM_IN_MILE = 1.609344;
const MM_IN_INCH = 25.4;

/** Without `-0`. */
const whole = (n: number): number => Math.round(n) + 0;
const oneDecimal = (n: number): string => String(Math.round(n * 10) / 10);

export const degrees = (celsius: number, u: Units): string =>
  `${whole(u === 'us' ? (celsius * 9) / 5 + 32 : celsius)}°`;
export const degreeSign = (u: Units): string => (u === 'us' ? '°F' : '°C');
export const speed = (kmh: number, u: Units): string =>
  u === 'metric' ? `${whole(kmh)} km/h` : `${whole(kmh / KM_IN_MILE)} mph`;
export const rainfall = (mm: number, u: Units): string =>
  u === 'us' ? `${String(Math.round((mm / MM_IN_INCH) * 100) / 100)} in` : `${oneDecimal(mm)} mm`;
/** How far it is, as the crow flies. */
export function distance(km: number, u: Units): string {
  if (u !== 'metric') return `${oneDecimal(Math.max(0.1, km / KM_IN_MILE))} mi`;
  return km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)} m` : `${oneDecimal(km)} km`;
}

/** Minutes after midnight as a clock shows them: `14:05`, or `2:05 PM` where people write it so. */
export function clockText(minutes: number, u: Units): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  const [hour, minute] = [Math.floor(m / 60), String(m % 60).padStart(2, '0')];
  if (u !== 'us') return `${String(hour).padStart(2, '0')}:${minute}`;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
}
