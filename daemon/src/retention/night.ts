import type { ActionPurge } from '../engine/types.ts';
import { dayStart, monthOf, ownerZone } from '../engine/zone.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';

export const DAY_MS = 24 * 60 * 60_000;
const DETAIL_DAYS = 30;

export interface NightParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  actionPurge: () => ActionPurge;
  /** The daemon stops: nothing more begins. What is left is done the next night. */
  stopping: () => boolean;
}

export interface Night extends NightParts {
  now: number;
  zone: string;
  /**
   * The detail of what ended before this goes: thirty days, and never a part of the month that is running or of the days
   * that the usage shows, so that both are still counted from the rows.
   */
  before: number;
}

export function nightOf(p: NightParts): Night {
  const now = p.clock.now();
  const zone = p.store().readTx(ownerZone);
  return { ...p, now, zone, before: Math.min(dayStart(now, zone, -DETAIL_DAYS), monthOf(now, zone).from) };
}

/** Drops the reference to a file, unless a purge has taken it. */
export function letGo(t: Tx, blobs: BlobStore, sha256: string): void {
  const row = t.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256]);
  if (Number(row?.['refs'] ?? 0) > 0) blobs.dropRef(t, sha256);
}
