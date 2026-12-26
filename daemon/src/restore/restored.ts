import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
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
export const restoredAt = (r: Reader): number => restoresIn(r).at(-1)?.at ?? 0;

const waitsIn = (r: Reader): string[] => JSON.parse(metaOf(r, WAITS) ?? '[]') as string[];
/**
 * Every device of the set but a node, which keeps no ledger, and those that the set itself was still waiting for, when it
 * was made after another restore.
 */
export function waitFor(t: Tx, devices: readonly string[], now: number): void {
  const those = t
    .prepare(
      "SELECT id FROM devices WHERE kind <> 'node' AND id IN (SELECT value FROM json_each(?)) ORDER BY id",
    )
    .all([JSON.stringify([...devices, ...waitsIn(t)])])
    .map((d) => String(d['id']));
  putMeta(t, WAITS, those.length === 0 ? null : JSON.stringify(those), now);
}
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
