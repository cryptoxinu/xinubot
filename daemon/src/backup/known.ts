import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { metaOf, putMeta } from './claim.ts';

/** What `meta` keeps of the backups of this Mac. */
export interface Place {
  label: string;
  fingerprint: string;
  /** When the owner chose it. */
  at: number;
}
export interface Tested {
  at: number;
  set: string;
}

export const DRILL_EVERY_MS = 90 * 24 * 60 * 60 * 1000;
export const FIRST_DRILL_MS = 7 * 24 * 60 * 60 * 1000;

const read = <T>(r: Reader, key: string): T | null => {
  const text = metaOf(r, key);
  return text === null ? null : (JSON.parse(text) as T);
};
const numberOf = (r: Reader, key: string): number | null => read<number>(r, key);

export const placeOf = (r: Reader): Place | null => read<Place>(r, 'backup_destination');
export const lastGoodAt = (r: Reader): number | null => numberOf(r, 'backup_last_good_at');
export const lastTested = (r: Reader): Tested | null => read<Tested>(r, 'restore_last_tested_at');
export const lastDrillAt = (r: Reader): number | null => numberOf(r, 'restore_last_drill_at');
export const drillDueAt = (r: Reader): number | null => numberOf(r, 'restore_drill_due_at');

/**
 * The owner chose a place, or another one. Under another key everything that was proven belongs to the old one: a set, a
 * test and a drill are asked for again (rule 40).
 */
export function choosePlace(t: Tx, p: Omit<Place, 'at'>, now: number): void {
  const before = placeOf(t);
  if (before?.fingerprint !== p.fingerprint) {
    for (const key of ['backup_last_good_at', 'restore_last_tested_at', 'restore_last_drill_at'])
      putMeta(t, key, null, now);
    if (drillDueAt(t) !== null) putMeta(t, 'restore_drill_due_at', now + FIRST_DRILL_MS, now);
  }
  putMeta(t, 'backup_destination', JSON.stringify({ ...p, at: now } satisfies Place), now);
}

export function noteTested(t: Tx, set: string, now: number): void {
  putMeta(t, 'restore_last_tested_at', JSON.stringify({ at: now, set } satisfies Tested), now);
}
export function noteDrill(t: Tx, now: number): void {
  putMeta(t, 'restore_last_drill_at', now, now);
  putMeta(t, 'restore_drill_due_at', now + DRILL_EVERY_MS, now);
}

/** A sentence for the audit log, which never names the folder. */
export const chosen = (p: Omit<Place, 'at'>): JsonObject => ({ did: 'configure', key: p.fingerprint });
