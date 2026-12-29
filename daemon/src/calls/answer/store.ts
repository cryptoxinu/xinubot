import type { CallCaller, CallPromise, Labels } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Row, SqlValue, Tx } from '../../store/index.ts';

/** One call that somebody has made to the owner, and that the bot has taken. */
export interface InCall {
  id: string;
  /** The service's own id of it. */
  serviceId: string;
  endsAt: number;
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  cardId: string | null;
  state: InState;
  epoch: number;
  /** What the network says. It proves nothing. */
  number: string | null;
  caller: CallCaller;
  reservationId?: string;
  mostMicro: number;
  seconds: number | null;
  costMicro: number | null;
  note: string | null;
  /** It ended in its middle: a lost line, the limit, a pause or a stop. */
  isCut: boolean;
  labels: Labels;
  createdAt: number;
  /** A purge has taken its words, and nothing is written or shown of it any more. */
  isGone: boolean;
}
export type InState = 'taken' | 'connected' | 'done' | 'failed' | 'unknown';
export const RUNS: readonly InState[] = ['taken', 'connected'];

/** What a purge leaves of the caller. Of a call that is there at least its kind is known. */
const GONE = '{}';

const nullable = <T extends string | number>(v: unknown): T | null => (v ?? null) as T | null;
const inOf = (r: Row): InCall => ({
  ...{ id: String(r['call_id']), serviceId: String(r['service_id']), bot: String(r['bot']) },
  ...{ space: String(r['space']), threadId: String(r['thread_id']), runId: String(r['run_id']) },
  ...{ cardId: nullable<string>(r['card_id']), state: r['state'] as InState, epoch: Number(r['epoch']) },
  endsAt: Number(r['ends_at']),
  number: nullable<string>(r['number']),
  caller: { kind: 'call', ...(JSON.parse(String(r['caller'])) as Partial<CallCaller>) },
  ...(r['reservation_id'] === null ? {} : { reservationId: String(r['reservation_id']) }),
  ...{ mostMicro: Number(r['most_micro']), seconds: nullable<number>(r['seconds']) },
  ...{ costMicro: nullable<number>(r['cost_micro']), note: nullable<string>(r['note']) },
  isCut: r['is_cut'] === 1,
  ...{ labels: JSON.parse(String(r['labels'])) as Labels, createdAt: Number(r['created_at']) },
  isGone: r['caller'] === GONE,
});

export function findIn(r: Reader, id: string): InCall | null {
  const row = r.prepare('SELECT * FROM call_ins WHERE call_id = ?').get([id]);
  return row === undefined ? null : inOf(row);
}
export const insUnderWay = (r: Reader): InCall[] =>
  r.prepare("SELECT * FROM call_ins WHERE state IN ('taken', 'connected') ORDER BY rowid").all([]).map(inOf);
/** Whether this call of the service was taken before: it is told of until somebody takes it. */
export const isTaken = (r: Reader, serviceId: string): boolean =>
  r.prepare('SELECT 1 FROM call_ins WHERE service_id = ?').get([serviceId]) !== undefined;

export function insertIn(
  t: Tx,
  c: Omit<InCall, 'cardId' | 'state' | 'seconds' | 'costMicro' | 'note' | 'isCut' | 'createdAt' | 'isGone'>,
  now: number,
): void {
  t.prepare(
    `INSERT INTO call_ins (call_id, service_id, bot, space, thread_id, run_id, state, epoch, number, caller,
       reservation_id, most_micro, labels, created_at, updated_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, 'taken', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[c.id, c.serviceId, c.bot, c.space, c.threadId, c.runId, c.epoch, c.number],
    ...[
      JSON.stringify(c.caller),
      c.reservationId ?? null,
      c.mostMicro,
      JSON.stringify(c.labels),
      now,
      now,
      c.endsAt,
    ],
  ]);
}

export interface InPatch {
  state?: InState;
  cardId?: string;
  caller?: CallCaller;
  seconds?: number;
  costMicro?: number;
  note?: string;
  isCut?: 0 | 1;
}
const COLUMN: Readonly<Record<keyof InPatch, string>> = {
  ...{ state: 'state', cardId: 'card_id', caller: 'caller', seconds: 'seconds', costMicro: 'cost_micro' },
  ...{ note: 'note', isCut: 'is_cut' },
};
const setOf = (k: keyof InPatch): string =>
  k === 'caller' || k === 'note' || k === 'cardId'
    ? `${COLUMN[k]} = iif(caller = '${GONE}', ${COLUMN[k]}, ?)`
    : `${COLUMN[k]} = ?`;
/** Null where it is in none of these states any more. What a purge has taken does not come back with it. */
export function moveIn(
  t: Tx,
  id: string,
  from: readonly InState[],
  patch: InPatch,
  now: number,
): InCall | null {
  const all = Object.entries(patch) as [keyof InPatch, unknown][];
  const { changes } = t
    .prepare(
      `UPDATE call_ins SET updated_at = ?${all.map(([k]) => `, ${setOf(k)}`).join('')}
       WHERE call_id = ? AND state IN (SELECT value FROM json_each(?))`,
    )
    .run([
      now,
      ...all.map(([, v]): SqlValue => (typeof v === 'object' ? JSON.stringify(v) : (v as SqlValue))),
      ...[id, JSON.stringify(from)],
    ]);
  return Number(changes) === 1 ? findIn(t, id) : null;
}

// -- What was promised

export type PromiseState = 'making' | CallPromise['state'];
/** What it takes to take an appointment back: the event as it was left, and as it was before a move. */
export interface Kept {
  calendarId: string;
  title: string;
  start: number;
  end: number;
  zone: string;
  eventId?: string;
  version?: string;
  /** Of a move. */
  before?: { start: number; end: number };
}
export interface Promised {
  id: string;
  callId: string;
  kind: 'message' | 'call_back' | 'appointment' | 'move';
  what: string;
  state: PromiseState;
  accountId: string | null;
  event: Kept | null;
  createdAt: number;
}
const promisedOf = (r: Row): Promised => ({
  ...{ id: String(r['id']), callId: String(r['call_id']), kind: r['kind'] as Promised['kind'] },
  ...{
    what: String(r['what']),
    state: r['state'] as PromiseState,
    accountId: nullable<string>(r['account_id']),
  },
  event: r['event'] === null ? null : (JSON.parse(String(r['event'])) as Kept),
  createdAt: Number(r['created_at']),
});
export const promisesOf = (r: Reader, callId: string): Promised[] =>
  r.prepare('SELECT * FROM call_promises WHERE call_id = ? ORDER BY rowid').all([callId]).map(promisedOf);
/** Those of which nobody has written down what came of them. */
export const unsettled = (r: Reader): Promised[] =>
  r
    .prepare("SELECT * FROM call_promises WHERE state IN ('making', 'undoing') ORDER BY rowid")
    .all([])
    .map(promisedOf);
/** Whether a promise of ours stands in this time, which the calendar may not show yet. `but`: an event that gives way itself. */
export const isReserved = (
  r: Reader,
  accountId: string,
  time: { start: number; end: number },
  o: { since: number; but?: string },
): boolean =>
  r
    .prepare(
      `SELECT 1 FROM call_promises
       WHERE account_id = ? AND json_extract(event, '$.start') < ? AND json_extract(event, '$.end') > ?
         AND (state IN ('making', 'unsure') OR (state = 'made' AND created_at > ?))
         AND coalesce(json_extract(event, '$.eventId'), '') <> ?`,
    )
    .get([accountId, time.end, time.start, o.since, o.but ?? '-']) !== undefined;
export function findPromise(r: Reader, id: string): Promised | null {
  const row = r.prepare('SELECT * FROM call_promises WHERE id = ?').get([id]);
  return row === undefined ? null : promisedOf(row);
}
/** Something that code has noted for a caller, and that is settled before it was needed. */
export const dropPromise = (t: Tx, id: string): void =>
  void t.prepare("DELETE FROM call_promises WHERE id = ? AND state = 'open'").run([id]);
export function putPromise(t: Tx, p: Promised): void {
  t.prepare(
    `INSERT INTO call_promises (id, call_id, kind, what, state, account_id, event, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[p.id, p.callId, p.kind, p.what, p.state, p.accountId],
    ...[p.event === null ? null : JSON.stringify(p.event), p.createdAt],
  ]);
}
/** False where it stands in none of these states any more. */
export function setPromise(
  t: Tx,
  id: string,
  from: readonly PromiseState[],
  to: { state: PromiseState; event?: Kept },
): boolean {
  const { changes } = t
    .prepare(
      `UPDATE call_promises SET state = ?, event = coalesce(?, event)
       WHERE id = ? AND state IN (SELECT value FROM json_each(?))`,
    )
    .run([to.state, to.event === undefined ? null : JSON.stringify(to.event), id, JSON.stringify(from)]);
  return Number(changes) === 1;
}
