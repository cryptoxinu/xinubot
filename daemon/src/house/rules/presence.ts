import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { type Presence, REPLAY_DAYS } from './types.ts';

/** "Home" and "away" with a time, from a phone that watches one region itself. Where that is stays on the phone (R-485). */
export type Whereabouts = 'home' | 'away';
/** `unknown`: it says such things, and its last word is older than 30 days. */
export type Known = Whereabouts | 'unknown';
/** What each phone said last. */
export type Phones = ReadonlyMap<string, Known>;

/** Null: nobody can say it. In doubt nobody has left. */
export function isSomebodyHome(phones: Phones): boolean | null {
  const all = [...phones.values()];
  if (all.includes('home')) return true;
  return all.length === 0 || all.includes('unknown') ? null : false;
}

/** What it means for the house that this phone says this now. The first word of all fires nothing: nobody saw it come. */
export function meansOf(before: Phones, device: string, state: Known): Presence[] {
  const was = before.get(device);
  if (was === undefined || was === 'unknown' || state === 'unknown' || was === state) return [];
  const after = new Map([...before, [device, state] as const]);
  if (state === 'home')
    return ['i_arrive', ...(isSomebodyHome(before) === true ? [] : (['first_arrives'] as const))];
  return ['i_leave', ...(isSomebodyHome(after) === false ? (['last_leaves'] as const) : [])];
}

const DAY_MS = 24 * 60 * 60_000;
const KEEP_MS = 30 * DAY_MS;

export interface PresenceRow {
  id: number;
  device: string;
  state: Known;
  at: number;
  /** The host cannot act on a report before it arrives. */
  receivedAt: number;
}
// Cleanup inserts an unknown marker for the expired history, not a report received at cleanup.
const RECEIVED = "CASE WHEN state = 'unknown' THEN at ELSE created_at END";
const rowOf = (row: Record<string, unknown>): PresenceRow => ({
  ...{ id: Number(row['id']), device: String(row['device_id']) },
  ...{ state: row['state'] as Known, at: Number(row['at']) },
  receivedAt: Number(row['received_at'] ?? row['created_at']),
});
/** Only of phones that are the owner's now: one that was sent away keeps nobody at home. */
const THEIRS = `EXISTS (SELECT 1 FROM devices d WHERE d.id = p.device_id AND d.state = 'enrolled' AND d.is_owners = 1)`;
/** A silent phone becomes unknown at the same age in a replay as it does in the live house. */
export function knownAt(reports: Iterable<PresenceRow>, now: number): Phones {
  const phones = new Map<string, Known>();
  for (const { device, at, state } of reports) phones.set(device, at < now - KEEP_MS ? 'unknown' : state);
  return phones;
}
export function readPhones(r: Reader, now: number): Phones {
  const sql = `SELECT p.* FROM house_presence p WHERE ${THEIRS} ORDER BY p.at, p.id`;
  const rows = r.prepare(sql).all([]);
  return knownAt(rows.map(rowOf), now);
}
const HISTORY = `SELECT p.*, ${RECEIVED} AS received_at FROM house_presence p WHERE ${THEIRS}`;
export const presenceSince = (r: Reader, from: number): PresenceRow[] =>
  r.prepare(`${HISTORY} AND ${RECEIVED} >= ? ORDER BY received_at, p.id`).all([from]).map(rowOf);
/** What each phone had said before that. */
export const reportsBefore = (r: Reader, at: number): ReadonlyMap<string, PresenceRow> =>
  new Map(
    r
      .prepare(`${HISTORY} AND ${RECEIVED} < ? ORDER BY received_at, p.id`)
      .all([at])
      .map(rowOf)
      .map((row) => [row.device, row]),
  );

/**
 * Null: it had said the same already, or something newer, and nothing starts. An app says the same again now and then, so
 * that it stays known (R-485): once a day such a word is a row of its own.
 */
export function writePresence(
  t: Tx,
  p: Pick<PresenceRow, 'device' | 'at'> & { state: Whereabouts },
  now: number,
): PresenceRow | null {
  const last = t
    .prepare('SELECT * FROM house_presence WHERE device_id = ? ORDER BY at DESC, id DESC LIMIT 1')
    .get([p.device]);
  const isSame = last?.['state'] === p.state;
  const at = Number(last?.['at'] ?? -Infinity);
  if (at > p.at || (isSame && p.at - at < DAY_MS)) return null;
  const row = t
    .prepare('INSERT INTO house_presence (device_id, state, at, created_at) VALUES (?, ?, ?, ?) RETURNING *')
    .get([p.device, p.state, p.at, now]);
  return isSame || row === undefined ? null : rowOf(row);
}

/**
 * After 30 days a word is gone, the last one of a phone too (R-485). What stays of that phone is that nobody knows where it
 * is, with the time of the day that went, until it says so again: so that nobody counts as gone because it was silent.
 * What a phone said that is the owner's no more is gone at once.
 */
export function keepPresenceSmall(t: Tx, now: number): void {
  const from = now - KEEP_MS;
  t.prepare(`DELETE FROM house_presence AS p WHERE NOT ${THEIRS}`).run([]);
  // A report during the replay week tells us nothing about the gap before it. Keep one
  // unknown marker until a retained report already covers the start of that week.
  const gaps = t
    .prepare(
      `SELECT device_id FROM house_presence WHERE at < ?
       EXCEPT SELECT device_id FROM house_presence WHERE at >= ? AND created_at < ?`,
    )
    .all([from, from, now - REPLAY_DAYS * DAY_MS]);
  t.prepare('DELETE FROM house_presence WHERE at < ?').run([from]);
  const put = t.prepare(
    `INSERT INTO house_presence (device_id, state, at, created_at) VALUES (?, 'unknown', ?, ?)`,
  );
  for (const row of gaps) put.run([String(row['device_id']), from, now]);
}
/** This device has been sent away. */
export const forgetPresence = (t: Tx, device: string): void =>
  void t.prepare('DELETE FROM house_presence WHERE device_id = ?').run([device]);
