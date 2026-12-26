import type { ReleaseEntry, UpdateState } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Night } from './night.ts';
import { type TakenAway, joined } from './taken.ts';

/** The kept build before, with its data where that is needed. */
export interface Kept {
  version: string;
  until: number;
  /** The build after it changed the database, so the data has to go back as well. */
  newSchema: boolean;
}

const read = <T>(r: Reader, key: string): T | null => {
  const text = metaOf(r, key);
  return text === null ? null : (JSON.parse(text) as T);
};
const write = (t: Tx, key: string, v: object | null, now: number): void =>
  putMeta(t, key, v === null ? null : JSON.stringify(v), now);

export const offerIn = (r: Reader): ReleaseEntry | null => read<ReleaseEntry>(r, 'update_offer');
export const putOffer = (t: Tx, v: ReleaseEntry | null, now: number): void =>
  write(t, 'update_offer', v, now);
export const keptIn = (r: Reader): Kept | null => read<Kept>(r, 'update_previous');
export const putKept = (t: Tx, v: Kept | null, now: number): void => write(t, 'update_previous', v, now);
/** The update that the owner has signed for tonight. */
export const nightIn = (r: Reader): Night | null => read<Night>(r, 'update_night');
export const putNight = (t: Tx, v: Night | null, now: number): void => write(t, 'update_night', v, now);
/** The newest version of which the owner was told that it repairs a fault in safety. */
export const safetyTold = (r: Reader): string | null => metaOf(r, 'update_safety_told');
export const putSafetyTold = (t: Tx, version: string, now: number): void =>
  putMeta(t, 'update_safety_told', version, now);
export const stateIn = (r: Reader): UpdateState | null => read<UpdateState>(r, 'update_state');
/** What was taken away after the copy that this data comes from, and is still to be taken away here (R-542). */
export const againIn = (r: Reader): TakenAway => read<TakenAway>(r, 'update_again') ?? {};
export function putAgain(t: Tx, v: TakenAway, now: number): void {
  write(t, 'update_again', Object.keys(v).length === 0 ? null : v, now);
}
/** What an earlier way back has left to do is still to be done. */
export const addAgain = (t: Tx, v: TakenAway, now: number): void => putAgain(t, joined(againIn(t), v), now);
export const checkedAt = (r: Reader): number | null => {
  const at = metaOf(r, 'update_checked_at');
  return at === null ? null : Number(at);
};
export const putChecked = (t: Tx, now: number): void => putMeta(t, 'update_checked_at', now, now);

/** Where the update stands, for the page and for every device that listens. */
export function putState(t: Tx, s: UpdateState): void {
  write(t, 'update_state', s, s.at);
  t.append({ type: 'update.state', payload: s });
}

/** Where nothing goes on any more and nothing has to be told. */
export const clearState = (t: Tx, now: number): void => write(t, 'update_state', null, now);

const UNDER_WAY = ['checking', 'verified', 'installing', 'trial'];
export const isUnderWay = (s: UpdateState | null): boolean => s !== null && UNDER_WAY.includes(s.state);
