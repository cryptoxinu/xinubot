import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';

const RESTORED_FROM = 'restored_from';
/** What the last restore ended, until its report is written. */
const DID = 'restore_did';
/** Set in the restore transaction and taken away when the whole ledger has been gone through. */
const REPLAY = 'ledger_replay';
/** The devices that may know of a purge that this Mac cannot (S2). */
const WAITS = 'ledger_waits';

/** One restore that this database has been through. */
export interface Restored {
  kind: 'restore' | 'rollback';
  set: string;
  /** Of its journal: by this it is known again. */
  startedAt: number;
  /** The time of its transaction: what carries it as `revoked_at` was revoked by the restore alone. */
  at: number;
  /** The one that it began. No other restore has it, so it names this one to the owner's devices and to Xinu Host. */
  epoch: number;
  /** When the set was taken. */
  setAt: number;
  /** The last row of the audit log that came back. */
  auditN: number;
  /** By name: the files that its set should have had and that did not open, and those that the set itself lacked. */
  lost: string[];
  lostBefore: string[];
  /** When the owner has read what it changed, and where. Until then nothing goes on (R-564). */
  seen?: { at: number; by: string };
}
/** What a restore ended, by id and number. */
export interface Did {
  expired: number;
  unconfirmed: string[];
  devicesRevoked: number;
  draftsExpired: number;
  grantsSuspended: string[];
  automationsHeld: number;
  accountsToSignIn: string[];
}

/** All of them, the newest last. */
export function restoresIn(r: Reader): Restored[] {
  const text = metaOf(r, RESTORED_FROM);
  return text === null ? [] : (JSON.parse(text) as Restored[]);
}
/** So long the set of a restore stays, should the first new sets turn out to lack something. */
const HELD_MS = 14 * 24 * 60 * 60 * 1000;
export const heldSets = (r: Reader, now: number): string[] =>
  restoresIn(r)
    .filter((one) => one.kind === 'restore' && now - one.at < HELD_MS)
    .map((one) => one.set);
/** The newest one, a way back of an update among them. */
export const lastRestore = (r: Reader): Restored | undefined => restoresIn(r).at(-1);
/**
 * The newest that came from a backup: the owner reads what it changed (R-564). A way back asks for nothing (R-542, point
 * 20), and takes the question of a restore before it from nobody. The answer stands in its row, so it counts for no other.
 */
const readable = (all: Restored[]): Restored | undefined => all.findLast((one) => one.kind === 'restore');
export const restoreToRead = (r: Reader): Restored | undefined => {
  const last = readable(restoresIn(r));
  return last?.seen === undefined ? last : undefined;
};
/** Why nothing goes on until then. The apps open the page `put-back` for the reason. */
export const RESTORE_UNREAD = {
  reason: 'restore_unread',
  text: 'this Mac came back from a backup. First read what that changed, on your phone or in Xinu Host',
};
/**
 * This one, and before it each restore that nobody had read when the next one came, the oldest first: that one's set was
 * made after it and holds what it changed. So the gap that the owner reads of begins with the first of them.
 */
export function readWith(r: Reader, last: Restored): Restored[] {
  if (last.kind === 'rollback') return [last];
  const all = restoresIn(r).filter((one) => one.kind === 'restore');
  return all.slice(all.slice(0, -1).findLastIndex((one) => one.seen !== undefined) + 1);
}
/** The owner has read what this restore changed. False: they had said so before. */
export function noteSeen(t: Tx, epoch: number, by: string, now: number): boolean {
  const all = restoresIn(t);
  const last = readable(all);
  if (last === undefined) throw new XinuError('not_found', 'nothing was restored here');
  if (last.epoch !== epoch) throw new XinuError('conflict', 'that is not the last restore of this Mac');
  if (last.seen !== undefined) return false;
  last.seen = { at: now, by };
  putMeta(t, RESTORED_FROM, JSON.stringify(all), now);
  return true;
}
export function noteRestored(t: Tx, one: Restored, did: Did): void {
  putMeta(t, RESTORED_FROM, JSON.stringify([...restoresIn(t), one]), one.at);
  putMeta(t, DID, JSON.stringify(did), one.at);
  putMeta(t, REPLAY, '1', one.at);
}
export const didIn = (r: Reader): Did | null => {
  const text = metaOf(r, DID);
  return text === null ? null : (JSON.parse(text) as Did);
};
export const mustReplayAll = (r: Reader): boolean => metaOf(r, REPLAY) !== null;
export const replayedAll = (t: Tx, now: number): void => putMeta(t, REPLAY, null, now);

/** When the newest restore was; 0: there was none. */
export const restoredAt = (r: Reader): number => lastRestore(r)?.at ?? 0;

const waitsIn = (r: Reader): string[] => JSON.parse(metaOf(r, WAITS) ?? '[]') as string[];
/** Of these devices each but a node, which keeps no ledger. */
export function waitFor(t: Tx, devices: readonly string[], now: number): void {
  const those = t
    .prepare(
      "SELECT id FROM devices WHERE kind <> 'node' AND id IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .all([JSON.stringify(devices)])
    .map((d) => String(d['id']));
  putMeta(t, WAITS, those.length === 0 ? null : JSON.stringify(those), now);
}
/** Whether the set came without its ledger, and devices of it could know more. */
export const isAwaited = (r: Reader): boolean => metaOf(r, WAITS) !== null;
/**
 * After a restore without its ledger: the devices that have neither come back with what they know nor been given up by
 * the owner, who then revokes them for good. While there is one the system stays paused and local (S2, R-267).
 */
export function stillAwaited(
  r: Reader,
  givenUp: (deviceId: string) => boolean,
  merged: readonly string[],
): string[] {
  const those = waitsIn(r);
  if (those.length === 0) return [];
  const back = r.prepare(
    `SELECT 1 FROM devices old JOIN devices new ON new.sign_pub = old.sign_pub AND new.id <> old.id
     WHERE old.id = ? AND new.id IN (SELECT value FROM json_each(?)) LIMIT 1`,
  );
  const list = JSON.stringify(merged);
  return those.filter((id) => !givenUp(id) && back.get([id, list]) === undefined);
}
