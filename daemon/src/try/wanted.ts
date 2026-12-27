import { randomBytes } from 'node:crypto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { isTryId } from './folder.ts';

export const TRY_WANTED = 'try_wanted';

/**
 * The one copy that the owner wants, in the store of the real daemon. What asks for one and what ends one is written here in
 * the transaction of the request, so a request that comes twice, after another device has made or ended one, changes
 * nothing: what is done afterwards goes by what stands here, and never by what was asked.
 */
export interface Wanted {
  id: string;
  model: boolean;
  /** Of the release that is tried before it is installed. */
  version?: string;
}

export function wantedIn(r: Reader): Wanted | null {
  const text = metaOf(r, TRY_WANTED);
  if (text === null) return null;
  const w = JSON.parse(text) as Partial<Wanted>;
  return isTryId(w.id) && typeof w.model === 'boolean' ? (w as Wanted) : null;
}
export function wants(t: Tx, w: Omit<Wanted, 'id'>, now: number): Wanted {
  const wanted = { id: randomBytes(4).toString('hex'), ...w };
  putMeta(t, TRY_WANTED, JSON.stringify(wanted), now);
  return wanted;
}
/** `id`: only when it is still this one. */
export function wantsNone(t: Tx, now: number, id?: string): void {
  if (id === undefined || wantedIn(t)?.id === id) putMeta(t, TRY_WANTED, null, now);
}

/** So many things were forgotten for good. No such line ever goes, so a copy made at a lower number may still say them. */
export const forgottenIn = (r: Reader): number =>
  Number(r.prepare("SELECT count(*) AS n FROM tombstones WHERE mode = 'purge'").get()?.['n']);
