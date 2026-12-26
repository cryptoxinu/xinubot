import type { Reader } from '../engine/rows.ts';
import { nextLocal, ownerZone } from '../engine/zone.ts';

/** From this hour to that one nothing speaks that can wait (contracts, section 11). */
export const QUIET_FROM = 22;
export const QUIET_TO = 7;

/** When the quiet hours end in which this moment lies; null: it lies in none. */
export function quietUntil(r: Reader, at: number): number | null {
  const zone = ownerZone(r);
  const { hour } = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return hour >= QUIET_FROM || hour < QUIET_TO ? nextLocal(at, zone, QUIET_TO, 0) : null;
}
