import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

const RESTORED_FROM = 'restored_from';
/** Set in the restore transaction and taken away when the whole ledger has been gone through. */
const REPLAY = 'ledger_replay';

/** One restore that this database has been through. */
export interface Restored {
  kind: 'restore' | 'rollback';
  set: string;
  /** Of its journal: by this it is known again. */
  startedAt: number;
  /** The time of its transaction: what carries it as `revoked_at` was revoked by the restore alone. */
  at: number;
}

/** All of them, the newest last. */
export function restoresIn(r: Reader): Restored[] {
  const text = metaOf(r, RESTORED_FROM);
  return text === null ? [] : (JSON.parse(text) as Restored[]);
}
export function noteRestored(t: Tx, one: Restored): void {
  putMeta(t, RESTORED_FROM, JSON.stringify([...restoresIn(t), one]), one.at);
  putMeta(t, REPLAY, '1', one.at);
}
export const mustReplayAll = (r: Reader): boolean => metaOf(r, REPLAY) !== null;
export const replayedAll = (t: Tx, now: number): void => putMeta(t, REPLAY, null, now);
