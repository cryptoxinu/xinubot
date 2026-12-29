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

/** Whether any phone of the owner says such things. Without one no rule that goes by it ever starts. */
export const isToldAtAll = (phones: Phones): boolean =>
  [...phones.values()].some((said) => said !== 'unknown');

/** What it means for the house that this phone says this now. The first word of all fires nothing: nobody saw it come. */
export function meansOf(before: Phones, device: string, state: Known): Presence[] {
  const was = before.get(device);
  if (was === undefined || was === 'unknown' || state === 'unknown' || was === state) return [];
  const after = new Map([...before, [device, state] as const]);
  if (state === 'home')
    return ['i_arrive', ...(isSomebodyHome(before) === false ? (['first_arrives'] as const) : [])];
  return ['i_leave', ...(isSomebodyHome(after) === false ? (['last_leaves'] as const) : [])];
}

/** So long a word of a phone that somebody came home opens a door for them. */
const ARRIVED_MS = 120_000;
/**
 * A phone that lies at home can say for a moment that it is away. It gives no distance, only the time, so whoever was away
 * for less than this is let in by nothing: the rest of the rule is done, and the door stays as it is.
 */
export const AWAY_MS = 10 * 60_000;
/**
 * Whether the start of a rule is an arrival of the owner that may open this now (rule 60): a phone of theirs said it, less
 * than two minutes ago and after it had been away for a while, it is still what it said last, and nothing else has opened the same thing by it.
 */
export function isArrival(
  r: Reader,
  o: { key: string; cause: string; part: string; ability: string; now: number },
): boolean {
  const id = /^h:presence:i_arrive:([0-9]+)$/.exec(o.key)?.[1];
  if (id === undefined) return false;
  const row = r
    .prepare(
      `${HISTORY} AND p.id = ? AND p.state = 'home' AND NOT EXISTS (
         SELECT 1 FROM house_presence n WHERE n.device_id = p.device_id AND n.id > p.id AND n.state <> 'home')`,
    )
    .get([Number(id)]);
  if (row === undefined) return false;
  const { id: here, device, at, receivedAt } = rowOf(row);
  const left = r
    .prepare(
      `SELECT min(at) AS at FROM house_presence WHERE device_id = ?1 AND id < ?2 AND state = 'away' AND id > ifnull(
         (SELECT max(id) FROM house_presence WHERE device_id = ?1 AND id < ?2 AND state <> 'away'), 0)`,
    )
    .get([device, here])?.['at'];
  if (typeof left !== 'number' || at - left < AWAY_MS) return false;
  if (o.now - Math.min(at, receivedAt) > ARRIVED_MS) return false;
  const used = `SELECT 1 FROM house_log WHERE part_id = ? AND ability = ? AND at >= ? AND cause GLOB 'rule:*' AND cause <> ?
    AND value_to NOT IN ('"locked"', '0', '"off"') AND result IN ('sent', 'confirmed')`;
  return r.prepare(used).get([o.part, o.ability, receivedAt, o.cause]) === undefined;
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
const rowOf = (row: Record<string, unknown>): PresenceRow => ({
  ...{ id: Number(row['id']), device: String(row['device_id']) },
  ...{ state: row['state'] as Known, at: Number(row['at']) },
  receivedAt: Number(row['created_at']),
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
const HISTORY = `SELECT p.* FROM house_presence p WHERE ${THEIRS}`;
export const presenceSince = (r: Reader, from: number): PresenceRow[] =>
  r.prepare(`${HISTORY} AND p.created_at >= ? ORDER BY p.created_at, p.id`).all([from]).map(rowOf);
/** What each phone had said before that. */
export const reportsBefore = (r: Reader, at: number): ReadonlyMap<string, PresenceRow> =>
  new Map(
    r
      .prepare(`${HISTORY} AND p.created_at < ? ORDER BY p.created_at, p.id`)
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
  p: Pick<PresenceRow, 'device' | 'at' | 'state'>,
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
  // Keep the first receipt as an unknown marker if replay can still see a gap before
  // the next report. Keeping its id puts it before a real report at the same cutoff.
  t.prepare(
    `UPDATE house_presence SET state = 'unknown', at = ?, created_at = max(created_at, ?)
     WHERE id IN (
       SELECT min(id) FROM house_presence WHERE at < ?
       AND device_id NOT IN (SELECT device_id FROM house_presence WHERE at >= ? AND created_at < ?)
       GROUP BY device_id
     )`,
  ).run([from, from, from, from, now - REPLAY_DAYS * DAY_MS]);
  t.prepare('DELETE FROM house_presence WHERE at < ?').run([from]);
}
/** This device has been sent away. */
export const forgetPresence = (t: Tx, device: string): void =>
  void t.prepare('DELETE FROM house_presence WHERE device_id = ?').run([device]);
