import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { Presence } from './types.ts';

/** "Home" and "away" with a time, from a phone that watches one region itself. Where that is stays on the phone (R-485). */
export type Whereabouts = 'home' | 'away';
/** What each phone said last. */
export type Phones = ReadonlyMap<string, Whereabouts>;

export const isSomebodyHome = (phones: Phones): boolean | null =>
  phones.size === 0 ? null : [...phones.values()].includes('home');

/** What it means for the house that this phone says this now. The first word of all fires nothing: nobody saw it come. */
export function meansOf(before: Phones, device: string, state: Whereabouts): Presence[] {
  const was = before.get(device);
  if (was === undefined || was === state) return [];
  const after = new Map([...before, [device, state] as const]);
  const [some, now] = [isSomebodyHome(before) === true, isSomebodyHome(after) === true];
  if (state === 'home') return ['i_arrive', ...(some ? [] : (['first_arrives'] as const))];
  return ['i_leave', ...(now ? [] : (['last_leaves'] as const))];
}

export interface PresenceRow {
  id: number;
  device: string;
  state: Whereabouts;
  at: number;
}
const rowOf = (row: Record<string, unknown>): PresenceRow => ({
  ...{ id: Number(row['id']), device: String(row['device_id']) },
  ...{ state: row['state'] as Whereabouts, at: Number(row['at']) },
});
/** Only of phones that are the owner's now: one that was sent away keeps nobody at home. */
const THEIRS = `EXISTS (SELECT 1 FROM devices d WHERE d.id = p.device_id AND d.state = 'enrolled' AND d.is_owners = 1)`;
export const readPhones = (r: Reader): Phones =>
  new Map(
    r
      .prepare(`SELECT p.* FROM house_presence p WHERE ${THEIRS} ORDER BY p.at, p.id`)
      .all([])
      .map((row) => [String(row['device_id']), row['state'] as Whereabouts]),
  );
export const presenceSince = (r: Reader, from: number): PresenceRow[] =>
  r
    .prepare(`SELECT p.* FROM house_presence p WHERE p.at >= ? AND ${THEIRS} ORDER BY p.at, p.id`)
    .all([from])
    .map(rowOf);
/** What each phone had said before that. */
export const phonesAt = (r: Reader, at: number): Phones =>
  new Map(
    r
      .prepare(`SELECT p.* FROM house_presence p WHERE p.at < ? AND ${THEIRS} ORDER BY p.at, p.id`)
      .all([at])
      .map((row) => [String(row['device_id']), row['state'] as Whereabouts]),
  );

/** Null: it had said the same already, or something newer. Then nothing is written and nothing starts. */
export function writePresence(t: Tx, p: Omit<PresenceRow, 'id'>, now: number): PresenceRow | null {
  const last = t
    .prepare('SELECT * FROM house_presence WHERE device_id = ? ORDER BY at DESC, id DESC LIMIT 1')
    .get([p.device]);
  if (last !== undefined && (last['state'] === p.state || Number(last['at']) > p.at)) return null;
  const row = t
    .prepare('INSERT INTO house_presence (device_id, state, at, created_at) VALUES (?, ?, ?, ?) RETURNING *')
    .get([p.device, p.state, p.at, now]);
  return row === undefined ? null : rowOf(row);
}

const KEEP_MS = 30 * 24 * 60 * 60_000;
/** After 30 days a time is gone. The last word of a phone stays as a word: without it nobody would know who is home. */
export function keepPresenceSmall(t: Tx, now: number): void {
  t.prepare(
    `DELETE FROM house_presence WHERE at < ?1 AND id <> (
       SELECT id FROM house_presence l WHERE l.device_id = house_presence.device_id
       ORDER BY l.at DESC, l.id DESC LIMIT 1)`,
  ).run([now - KEEP_MS]);
  // Of one that has stayed as it is for so long only that is kept, and not since when.
  t.prepare('UPDATE house_presence SET at = ?1 WHERE at < ?1').run([now - KEEP_MS]);
}
