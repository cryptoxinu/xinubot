import { createHash, randomUUID } from 'node:crypto';
import type { ActionState } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { EventDraft, EventTime } from '../../connectors/calendar/index.ts';
import { plainText } from '../../connectors/calendar/like.ts';
import { utcOf } from '../../connectors/calendar/time.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';

// The number by which a service knows a new event (R-633, point 2). It comes from what is made and where, so the same one
// asked for twice has the same number, also when both are prepared at once, after a restart and a month later. The service
// then refuses a second one by itself.

/** The number of an event with these values: nothing of it depends on the order of the guests or on a field left empty. */
export function kindOf(account: string, calendarId: string, d: EventDraft, owners: string): string {
  const repeats = plainText(d.recurrence);
  // One that repeats goes on by the clock of its zone, and one that does not is a moment.
  const time = (t: EventTime): string =>
    t.kind === 'all_day' ? t.date : `${utcOf(t, owners)}${repeats === '' ? '' : ` ${t.timeZone}`}`;
  const guests = [...new Set(d.attendees.map((x) => x.toLowerCase()))].sort();
  const said = [
    ...[account, calendarId, plainText(d.title), time(d.start), time(d.end)],
    ...[plainText(d.location), plainText(d.notes), repeats, ...guests],
  ];
  return createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 32);
}
/** The next number after one that is used up. Whoever looks at the same moment comes to the same. */
export function nextNumber(mark: string): string {
  const [, before, n] = /^(.+)\.(\d+)$/.exec(mark) ?? [];
  return before === undefined ? `${mark}.1` : `${before}.${Number(n) + 1}`;
}
/** That of one more like it, which the owner has asked for beside the first. */
export const anotherOf = (kind: string): string => `${kind}.r${randomUUID().slice(0, 8)}`;

/** A try to make an event of this kind, the newest first. */
export interface Try {
  id: string;
  state: ActionState;
  mark: string;
  /** When it went out, or was wanted. */
  at: number;
}
type Owner = Pick<Account, 'id' | 'binding'>;
const MOST_PER_OUTCOME = 50;
/** Keep every unresolved try. Failures and confirmations have separate limits so neither can hide the other. */
export const triesOf = (r: Reader, { id, binding }: Owner, kind: string): Try[] =>
  r
    .prepare(
      `WITH matching AS (
         SELECT rowid AS seq, id, state, json_extract(target, '$.mark') AS mark, ifnull(dispatched_at, created_at) AS at
         FROM actions WHERE tool = 'calendar' AND operation = 'create' AND account = ? AND binding = ?
           AND substr(json_extract(target, '$.mark'), 1, ?) = ?
       ), confirmed AS (
         SELECT * FROM matching WHERE state = 'confirmed' ORDER BY seq DESC LIMIT ?
       ), failed AS (
         SELECT * FROM matching WHERE state = 'failed' ORDER BY seq DESC LIMIT ?
       )
       SELECT * FROM matching WHERE state IN ('dispatched', 'unconfirmed')
       UNION ALL SELECT * FROM confirmed
       UNION ALL SELECT * FROM failed ORDER BY seq DESC`,
    )
    .all([id, binding, kind.length, kind, MOST_PER_OUTCOME, MOST_PER_OUTCOME])
    .map((x) => ({
      ...{ id: String(x['id']), state: String(x['state']) as ActionState },
      ...{ mark: String(x['mark']), at: Number(x['at']) },
    }));
/** Whether something of it went out: then the service can have made it, whatever was heard of it. */
export const hasGoneOut = ({ state }: Pick<Try, 'state'>): boolean =>
  ['dispatched', 'confirmed', 'unconfirmed', 'failed'].includes(state);
/** Nobody knows yet what came of it. */
export const isOpen = ({ state }: Pick<Try, 'state'>): boolean =>
  state === 'dispatched' || state === 'unconfirmed';

// -- Numbers that are used up: the event was made and deleted, and the service takes them for no other one

const stream = (binding: number, mark: string): string => `spent:${binding}:${mark}`;
/** So long this is kept. After that the service says it once more. */
const KEPT_MS = 60 * 24 * 60 * 60_000;

/** Keep the binding of the write even when its answer comes after another sign-in. */
export function noteSpent(t: Tx, owner: Owner, mark: string, by: string, now: number): void {
  t.prepare(
    'INSERT OR IGNORE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([owner.id, stream(owner.binding, mark), JSON.stringify({ by }), now]);
}
/** By which try it was found out, and when. */
function spentAt(r: Reader, { id, binding }: Owner, mark: string): { by: string; at: number } | null {
  // Older cursors name only the action that learned of the deletion. It still names the binding.
  const row = r
    .prepare(
      `SELECT position, created_at FROM cursors WHERE account_id = ?1 AND stream = ?2
       UNION ALL
       SELECT c.position, c.created_at FROM cursors c JOIN actions a ON a.id = (c.position ->> '$.by')
       WHERE c.account_id = ?1 AND c.stream = ?3 AND a.account = ?1 AND a.binding = ?4
         AND a.tool = 'calendar' AND a.operation = 'create' LIMIT 1`,
    )
    .get([id, stream(binding, mark), `spent:${mark}`, binding]);
  if (row === undefined) return null;
  return { ...(JSON.parse(String(row['position'])) as { by: string }), at: Number(row['created_at']) };
}
/** The number that holds for this one now. */
export function numberNow(r: Reader, account: Owner, mark: string): string {
  let now = mark;
  while (spentAt(r, account, now) !== null) now = nextNumber(now);
  return now;
}
/** Every number that a try with this one can have gone out with. */
export function numbersOf(r: Reader, account: Owner, mark: string): string[] {
  const all = [mark];
  for (let now = mark; spentAt(r, account, now) !== null;) all.push((now = nextNumber(now)));
  return all;
}
/** Whether what this try has made was deleted before a later one of the same found that out. */
export function isSpentBefore(
  r: Reader,
  account: Owner,
  mark: string,
  a: { id: string; at: number },
): boolean {
  const spent = spentAt(r, account, mark);
  return spent !== null && spent.by !== a.id && a.at <= spent.at;
}
export const dropSpent = (t: Tx, now: number): void =>
  void t.prepare("DELETE FROM cursors WHERE stream GLOB 'spent:*' AND created_at < ?").run([now - KEPT_MS]);
