/**
 * The time zones that a place can lie in, by its country and state, without asking anybody. Most countries have one. For a
 * state with two both are named, and whoever works with them says only what is true in each.
 */

const [EAST, CENTRAL, MOUNTAIN, WEST] = [
  ...['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'],
] as const;
const inEach = (codes: string, ...zones: string[]): [string, string[]][] =>
  codes.split(' ').map((code) => [code, zones]);

const STATES: ReadonlyMap<string, readonly string[]> = new Map([
  ...inEach('US-ME US-NH US-VT US-MA US-RI US-CT US-NY US-NJ US-PA US-DE US-MD US-DC', EAST),
  ...inEach('US-VA US-WV US-NC US-SC US-GA US-OH', EAST),
  ...inEach('US-MI', 'America/Detroit', 'America/Menominee'),
  ...inEach('US-IN', 'America/Indianapolis', CENTRAL),
  ...inEach('US-KY US-TN US-FL', EAST, CENTRAL),
  ...inEach('US-AL US-MS US-LA US-AR US-MO US-IA US-WI US-MN US-IL US-OK', CENTRAL),
  ...inEach('US-TX US-KS US-NE US-SD US-ND', CENTRAL, MOUNTAIN),
  ...inEach('US-MT US-WY US-CO US-UT US-NM', MOUNTAIN),
  ...inEach('US-AZ', 'America/Phoenix', MOUNTAIN),
  ...inEach('US-ID', 'America/Boise', WEST),
  ...inEach('US-OR', WEST, 'America/Boise'),
  ...inEach('US-NV', WEST, MOUNTAIN),
  ...inEach('US-WA US-CA', WEST),
  ...inEach('US-AK', 'America/Anchorage', 'America/Adak'),
  ...inEach('US-HI', 'Pacific/Honolulu'),
  ...inEach('CA-ON', 'America/Toronto', 'America/Winnipeg'),
  ...inEach('CA-QC', 'America/Toronto', 'America/Halifax'),
  ...inEach('CA-BC', 'America/Vancouver', 'America/Edmonton', 'America/Phoenix'),
  ...inEach('CA-AB', 'America/Edmonton'),
  ...inEach('CA-SK', 'America/Regina', 'America/Edmonton'),
  ...inEach('CA-MB', 'America/Winnipeg'),
  ...inEach('CA-NS CA-NB CA-PE', 'America/Halifax'),
  ...inEach('CA-NL', 'America/St_Johns', 'America/Halifax'),
  ...inEach('AU-NSW', 'Australia/Sydney', 'Australia/Broken_Hill'),
  ...inEach('AU-VIC', 'Australia/Melbourne'),
  ...inEach('AU-QLD', 'Australia/Brisbane'),
  ...inEach('AU-SA', 'Australia/Adelaide'),
  ...inEach('AU-WA', 'Australia/Perth', 'Australia/Eucla'),
  ...inEach('AU-TAS', 'Australia/Hobart'),
  ...inEach('AU-NT', 'Australia/Darwin'),
  ...inEach('AU-ACT', 'Australia/Sydney'),
  ...inEach('PT-20', 'Atlantic/Azores'),
  ...inEach('PT-30', 'Atlantic/Madeira'),
  ...inEach('ES-CN', 'Atlantic/Canary'),
]);
/** Where every state that is not named above has the same clock. */
const ELSEWHERE: Readonly<Record<string, string>> = { PT: 'Europe/Lisbon', ES: 'Europe/Madrid' };

/** `country`: `PT`. `state`: `PT-11`, where the source tells it. None: nobody knows. */
export function zonesOf(country: string, state?: string): readonly string[] {
  const own = state === undefined ? undefined : STATES.get(state);
  if (own !== undefined) return own;
  const main = ELSEWHERE[country];
  if (main !== undefined && state !== undefined) return [main];
  if (!/^[A-Z]{2}$/.test(country)) return [];
  const place = new Intl.Locale(`und-${country}`) as Intl.Locale & { getTimeZones?(): string[] | undefined };
  return place.getTimeZones?.() ?? [];
}
