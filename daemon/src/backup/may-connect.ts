import type { Reader } from '../engine/rows.ts';
import { drillDueAt, lastDrillAt, lastGoodAt, lastTested, placeOf } from './known.ts';

export type NotYet = 'restore_not_proven' | 'drill_overdue';
/** What is missing before the first real account, in the order in which the owner meets it. */
export type Missing = 'destination' | 'first_set' | 'test';

export function missingIn(r: Reader): Missing | null {
  // Xinu Host names the place only after the owner has typed the three groups back.
  if (placeOf(r) === null) return 'destination';
  if (lastGoodAt(r) === null) return 'first_set';
  return lastTested(r) === null ? 'test' : null;
}

/**
 * Whether a real account may be connected (rule 40). It reads local rows only, so that it can be asked again inside the
 * transaction that puts an identity in force. Null: it may.
 */
export function mayConnectIn(r: Reader, now: number): NotYet | null {
  if (missingIn(r) !== null) return 'restore_not_proven';
  const due = drillDueAt(r);
  return due !== null && due <= now && lastDrillAt(r) === null ? 'drill_overdue' : null;
}
