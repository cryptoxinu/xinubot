import type { HealthKind, HealthState, Json, OwnDay } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { epochOf, readMeta, writeMeta } from '../gateway/meta.ts';
import { dayIn } from '../memory/dates.ts';
import { checkSigned } from '../policy/keys.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { HEALTH } from '../tools/labels.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** Named in a purge: every number from Apple Health, and all that was made with one. */
export const ALL_NUMBERS = `from:${HEALTH}`;

/** What was signed as the owner sent it, so that it is checked again each time it counts. */
export interface SignedKinds {
  body: string;
  keyId: string;
  signature: string;
}
/** The owner has asked for days again that a purge had taken. `purge`: the last one that they knew of then. */
interface Again {
  from: OwnDay;
  purge: string | null;
}
type Kept = {
  revision: number;
  signed: SignedKinds | null;
  again: Again | null;
};
const NOTHING: Kept = { revision: 0, signed: null, again: null };

/**
 * The switch counts on from here after a restore, which begins a new epoch: a number that a phone still holds from before
 * is never one of now, although the set was older than it.
 */
const IN_AN_EPOCH = 1_000_000;

function keptIn(r: Reader): Kept {
  const kept = readMeta<Kept & Json>(r, 'health_kinds', NOTHING);
  return { ...kept, revision: Math.max(kept.revision, epochOf(r) * IN_AN_EPOCH) };
}

/** What the owner's signature allows now. A key that was withdrawn, another epoch or a lost signature switch it off. */
function allowed(r: Reader, { signed }: Kept): HealthKind[] {
  if (signed === null) return [];
  try {
    const body = parseSignedBody(signed.body, ['health_kinds']);
    checkSigned(r, signed, body);
    return body.kinds;
  } catch (e) {
    if (e instanceof XinuError) return [];
    throw e;
  }
}
export const kindsNow = (r: Reader): HealthKind[] => allowed(r, keptIn(r));
export const isHealthOn = (r: Reader): boolean => kindsNow(r).length > 0;

/** The last deletion of all numbers: its tombstone, which a restore reads out of the ledger again. */
function lastPurge(r: Reader): { id: string; at: number } | null {
  const row = r
    .prepare(
      `SELECT t.id, t.created_at FROM tombstones t WHERE t.mode = 'purge'
         AND EXISTS (SELECT 1 FROM json_each(t.match, '$.refs') WHERE value = ?)
       ORDER BY t.created_at DESC, t.id DESC LIMIT 1`,
    )
    .get([ALL_NUMBERS]);
  return row === undefined ? null : { id: String(row['id']), at: Number(row['created_at']) };
}
const isUnderWay = (r: Reader, id: string): boolean =>
  r.prepare("SELECT 1 AS n FROM memory_audit WHERE op = 'purge_done' AND target = ?").get([id]) === undefined;

export const plus = (day: OwnDay, days: number): OwnDay =>
  Temporal.PlainDate.from(day).add({ days }).toString();

/** The first day that is taken and shown. After a deletion it is the day behind it, until the owner asks for older ones. */
export function firstDay(r: Reader): OwnDay | undefined {
  const { again } = keptIn(r);
  const purge = lastPurge(r);
  if (again !== null && again.purge === (purge?.id ?? null)) return again.from;
  return purge === null ? undefined : plus(dayIn(purge.at, ownerZone(r)), 1);
}

export function stateOf(r: Reader): HealthState {
  const kept = keptIn(r);
  const first = firstDay(r);
  const holds =
    r
      .prepare('SELECT 1 AS n FROM health_days WHERE value IS NOT NULL AND day >= ? LIMIT 1')
      .get([first ?? '']) !== undefined;
  return {
    ...{ revision: kept.revision, kinds: allowed(r, kept), holds },
    ...(first === undefined ? {} : { first }),
  };
}

/** Of a request that speaks of another state of the switch than the one that is there now. */
export const stale = (): XinuError =>
  new XinuError('conflict', 'The switch for Apple Health has changed since. Nothing was taken', {
    reason: 'stale',
  });

/** The gateway has checked the signature, its time and its nonce. */
export function switchOn(t: Tx, signed: SignedKinds, now: number): HealthState {
  const { kinds, revision, from } = parseSignedBody(signed.body, ['health_kinds']);
  const kept = keptIn(t);
  if (revision !== kept.revision + 1) throw stale();
  if (kinds.length === 0) throw new XinuError('invalid_argument', 'no number is chosen');
  const purge = lastPurge(t);
  if (from !== undefined && purge !== null && isUnderWay(t, purge.id))
    throw new XinuError('conflict', 'The deletion is still under way. Try again in a minute');
  const again = from === undefined ? kept.again : { from, purge: purge?.id ?? null };
  return put(t, { revision, signed, again }, now);
}
export function switchOff(t: Tx, now: number): HealthState {
  const kept = keptIn(t);
  if (kept.signed === null) return stateOf(t);
  return put(t, { ...kept, revision: kept.revision + 1, signed: null }, now);
}
/** With a deletion of all numbers: whatever a phone has read until now is of an older revision from here on. */
export function countOn(t: Tx, now: number): HealthState {
  const kept = keptIn(t);
  return put(t, { ...kept, revision: kept.revision + 1 }, now);
}
function put(t: Tx, kept: Kept, now: number): HealthState {
  writeMeta(t, 'health_kinds', kept as unknown as Json, now);
  return tell(t);
}
/** Each app drops the numbers that it shows, and asks again. */
export function tell(t: Tx): HealthState {
  const state = stateOf(t);
  t.append({ type: 'numbers.changed', payload: { state } });
  return state;
}
