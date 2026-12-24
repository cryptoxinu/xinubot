import { dayOf } from '../engine/zone.ts';
import { type SetName, inOrder } from './set.ts';

export const DAYS_KEPT = 14;
export const WEEKS_KEPT = 8;
/** A set that still holds what a purge removed goes this long after the purge. */
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** From this day on a new set is tried for, so that the old ones can go in time. */
export const RENEW_MS = 5 * 24 * 60 * 60 * 1000;

const weekOf = (at: number, zone: string): string => {
  const day = Temporal.PlainDate.from(dayOf(at, zone).name);
  return day.subtract({ days: day.dayOfWeek - 1 }).toString();
};

/**
 * The sets that stay: the newest of each of the 14 most recent days that have one, and of each of the 8 most recent
 * weeks before those. It counts sets in the order in which they were made and asks no clock what day it is, so a wrong
 * clock never empties the destination.
 */
export function keptByAge(sets: readonly SetName[], zone: string): Set<string> {
  const kept = new Set<string>();
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const s of sets.toSorted(inOrder).toReversed()) {
    const day = dayOf(s.at, zone).name;
    if (days.has(day)) continue;
    if (days.size < DAYS_KEPT) {
      days.add(day);
      kept.add(s.name);
      continue;
    }
    const week = weekOf(s.at, zone);
    if (weeks.has(week) || weeks.size === WEEKS_KEPT) continue;
    weeks.add(week);
    kept.add(s.name);
  }
  return kept;
}

/** A purge as a line of the ledger. */
export interface PurgeLine {
  n: number;
  id: string;
  at: number;
}
/** What is known of a set at the destination. `kept`: the purges in spite of which the owner keeps it; null: not kept. */
export interface KnownSet extends SetName {
  ledgerN: number;
  kept: string[] | null;
}

/** The purges that a set does not know, less those that the owner has accepted for it. */
export const missedBy = (s: KnownSet, purges: readonly PurgeLine[]): PurgeLine[] =>
  purges.filter((p) => p.n > s.ledgerN && s.kept?.includes(p.id) !== true);
export const isStale = (s: KnownSet, purges: readonly PurgeLine[]): boolean => missedBy(s, purges).length > 0;

/**
 * What may be removed now. `verified`: the newest set that was read back whole; it never goes, and a stale one goes only
 * when that one is newer and knows the purge. `held`: a restore began from it, so it is not counted for a while, and only
 * a purge takes it away.
 */
export function toRemove(o: {
  sets: readonly KnownSet[];
  purges: readonly PurgeLine[];
  verified: string;
  held?: readonly string[];
  now: number;
  zone: string;
}): string[] {
  const best = o.sets.find((s) => s.name === o.verified);
  if (best === undefined) return [];
  const stays = (s: KnownSet): boolean => s.kept !== null || o.held?.includes(s.name) === true;
  const kept = keptByAge(
    o.sets.filter((s) => !stays(s)),
    o.zone,
  );
  return o.sets
    .filter((s) => {
      if (s.name === best.name || inOrder(s, best) > 0) return false;
      const due = missedBy(s, o.purges).some((p) => p.n <= best.ledgerN && p.at + STALE_MS <= o.now);
      return due || (!stays(s) && !kept.has(s.name));
    })
    .map((s) => s.name);
}

/** When the first of the stale sets is due to go; null when none is stale. */
export function staleBy(sets: readonly KnownSet[], purges: readonly PurgeLine[]): number | null {
  const times = sets.flatMap((s) => missedBy(s, purges)).map((p) => p.at + STALE_MS);
  return times.length === 0 ? null : Math.min(...times);
}
