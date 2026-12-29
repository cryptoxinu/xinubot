import { isOfNow, stateOf } from '../model.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Tx } from '../../store/index.ts';
import type { House } from '../house.ts';
import { readGroups, readParts } from '../rows.ts';
import { isSomebodyHome, readPhones } from './presence.ts';
import { partIn } from './reach.ts';
import type { Place, RuleHouse } from './types.ts';
import type { Moment } from './when.ts';

/** Where the house is, for the sun: two numbers rounded to a tenth of a degree. Null: the owner has not said it. */
export function placeOf(r: Reader): Place | null {
  const row = r.prepare('SELECT lat_tenths, lon_tenths, tz FROM house WHERE id = 1').get([]);
  const [lat, lon, tz] = [row?.['lat_tenths'], row?.['lon_tenths'], row?.['tz']];
  return typeof lat === 'number' && typeof lon === 'number' && typeof tz === 'string'
    ? { lat, lon, tz }
    : null;
}
export function setPlace(t: Tx, { label, lat, lon, tz }: Place & { label: string }, now: number): void {
  t.prepare(
    `INSERT INTO house (id, name, marks, place_label, lat_tenths, lon_tenths, tz, created_at)
     VALUES (1, 'Home', '[]', ?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (id) DO UPDATE SET place_label = excluded.place_label, lat_tenths = excluded.lat_tenths,
       lon_tenths = excluded.lon_tenths, tz = excluded.tz`,
  ).run([label, lat, lon, tz, now]);
}
/** The zone in which its hours are told. */
export const zoneOfHouse = (r: Reader): string => placeOf(r)?.tz ?? ownerZone(r);

/** The house as a rule sees it. */
export const houseOf = (house: Pick<House, 'shown'>, r: Reader): RuleHouse => ({
  parts: house.shown(readParts(r)),
  groups: readGroups(r),
  place: placeOf(r),
});
/** As it is now. What a thing said before it went silent is no word of now, so no condition holds by it. */
export function momentOf(h: RuleHouse, r: Reader, at: number): Moment {
  return {
    ...{ at, place: h.place, zone: ownerZone(r), isHome: isSomebodyHome(readPhones(r, at)) },
    valueOf(part, ability) {
      const p = partIn(h, part);
      return p !== undefined && isOfNow(p.reach) ? stateOf(p.state, ability)?.value : undefined;
    },
  };
}
