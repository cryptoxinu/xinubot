import type { CallOutcome, CallSheet, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Row, SqlValue, Tx } from '../store/index.ts';
import type { Call, CallState, Looked, Request } from './types.ts';

const parsed = <T>(v: unknown): T | null => {
  const value = typeof v === 'string' ? (JSON.parse(v) as T) : null;
  // A purge leaves an empty object in the place of the words.
  return value === null || Object.keys(value as object).length === 0 ? null : value;
};
const some = (r: Row, names: Readonly<Record<string, string>>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(names).flatMap(([name, column]) => (r[column] === null ? [] : [[name, r[column]]])),
  );

function callOf(r: Row): Call {
  return {
    ...(some(r, {
      ...{ cardId: 'card_id', signedAt: 'signed_at', diallingAt: 'dialling_at', serviceId: 'service_id' },
      ...{ reservationId: 'reservation_id', outcome: 'outcome', seconds: 'seconds', note: 'note' },
      costMicro: 'cost_micro',
    }) as Partial<Call>),
    ...{ id: String(r['action_id']), space: String(r['space']), bot: String(r['bot']) },
    ...{ runId: String(r['run_id']), threadId: String(r['thread_id']), state: r['state'] as CallState },
    ...{ epoch: Number(r['epoch']), request: parsed<Request>(r['request']) },
    ...{
      sheet: parsed<CallSheet>(r['sheet']),
      authority: parsed<NonNullable<Call['authority']>>(r['authority']),
    },
    looked: JSON.parse(String(r['looked'])) as Looked[],
    ...{ lookUps: Number(r['look_ups']), lookUpsMicro: Number(r['look_ups_micro']) },
    ...{ labels: JSON.parse(String(r['labels'])) as Labels, createdAt: Number(r['created_at']) },
  };
}

export function findCall(r: Reader, id: string): Call | null {
  const row = r.prepare('SELECT * FROM calls WHERE action_id = ?').get([id]);
  return row === undefined ? null : callOf(row);
}
export function readCall(r: Reader, id: string): Call {
  const call = findCall(r, id);
  if (call === null) throw new XinuError('not_found', 'no such call');
  return call;
}
export const callsIn = (r: Reader, states: readonly CallState[]): Call[] =>
  r
    .prepare('SELECT * FROM calls WHERE state IN (SELECT value FROM json_each(?)) ORDER BY rowid')
    .all([JSON.stringify(states)])
    .map(callOf);

export function insertCall(
  t: Tx,
  c: Pick<Call, 'id' | 'space' | 'bot' | 'runId' | 'threadId' | 'epoch' | 'labels'> & {
    request: Request;
    looked: Looked[];
    lookUpsMicro: number;
  },
  now: number,
): Call {
  t.prepare(
    `INSERT INTO calls (action_id, space, bot, run_id, thread_id, state, epoch, request, looked, look_ups,
       look_ups_micro, labels, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'preparing', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[c.id, c.space, c.bot, c.runId, c.threadId, c.epoch, JSON.stringify(c.request)],
    ...[JSON.stringify(c.looked), c.looked.filter((x) => x.kind === 'line').length, c.lookUpsMicro],
    ...[JSON.stringify(c.labels), now, now],
  ]);
  return readCall(t, c.id);
}

export interface CallPatch {
  cardId?: string;
  request?: Request;
  sheet?: CallSheet | null;
  authority?: NonNullable<Call['authority']>;
  signedAt?: number;
  diallingAt?: number;
  serviceId?: string;
  reservationId?: string;
  outcome?: CallOutcome;
  seconds?: number;
  costMicro?: number;
  looked?: Looked[];
  note?: string | null;
}
const COLUMN: Readonly<Record<keyof CallPatch, string>> = {
  ...{ cardId: 'card_id', request: 'request', sheet: 'sheet', authority: 'authority', note: 'note' },
  ...{ signedAt: 'signed_at', diallingAt: 'dialling_at', serviceId: 'service_id', outcome: 'outcome' },
  ...{ reservationId: 'reservation_id', seconds: 'seconds', costMicro: 'cost_micro' },
  looked: 'looked',
};
const valueOf = (v: unknown): SqlValue =>
  typeof v === 'object' && v !== null ? JSON.stringify(v) : (v as SqlValue);

/** The newest call of this thread to this business, whatever became of it. */
export function lastTo(r: Reader, threadId: string, business: string): Call | null {
  const row = r
    .prepare(
      `SELECT * FROM calls WHERE thread_id = ? AND json_extract(request, '$.business') = ? AND sheet IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get([threadId, business]);
  return row === undefined ? null : callOf(row);
}

/** The newest calls of this thread, the newest first. A purge leaves a row and none of its words. */
export const callsOfThread = (r: Reader, threadId: string, most: number): Call[] =>
  r
    .prepare("SELECT * FROM calls WHERE thread_id = ? AND request <> '{}' ORDER BY rowid DESC LIMIT ?")
    .all([threadId, most])
    .map(callOf);

/** What a purge takes out. Whatever was still on its way to be written then stays away too. */
const WORDS: ReadonlySet<keyof CallPatch> = new Set(['request', 'sheet', 'authority', 'looked', 'note']);
const setOf = (k: keyof CallPatch): string =>
  WORDS.has(k) ? `${COLUMN[k]} = iif(request = '{}', ${COLUMN[k]}, ?)` : `${COLUMN[k]} = ?`;

/**
 * Takes a call from one state to the next, with what is known by then. Null when it is in none of the states that it is
 * taken from: whoever comes second changes nothing.
 */
export function move(
  t: Tx,
  id: string,
  { from, to, now }: { from: readonly CallState[]; to: CallState; now: number },
  patch: CallPatch = {},
): Call | null {
  const set = Object.entries(patch) as [keyof CallPatch, unknown][];
  const { changes } = t
    .prepare(
      `UPDATE calls SET state = ?, updated_at = ?${set.map(([k]) => `, ${setOf(k)}`).join('')}
       WHERE action_id = ? AND state IN (SELECT value FROM json_each(?))`,
    )
    .run([to, now, ...set.map(([, v]) => valueOf(v)), id, JSON.stringify(from)]);
  return Number(changes) === 1 ? readCall(t, id) : null;
}
