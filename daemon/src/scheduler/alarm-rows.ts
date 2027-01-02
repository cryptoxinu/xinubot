import type { AlarmView } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import type { Row, Tx } from '../store/index.ts';
import { chainOf, rootOf } from './nags.ts';
import { reminderOf } from './reminder-job.ts';
import { findAutomation } from './rows.ts';

export type AlarmState = AlarmView['state'];
/** A row of `alarms`: the one phone that may sound this firing as a real alarm (R-641). */
export interface AlarmRow {
  firingId: string;
  /** The number of the last command about it. The order of commands is told by this alone. */
  command: number;
  deviceId: string;
  state: AlarmState;
  at: number;
  /** Its words and its time as a digest, as `revOf` makes it. */
  rev: string;
  dueAt: number;
  /** False: it is to go from the phone, where it may still stand while the state is not `gone`. */
  isWanted: boolean;
  /** The newest number that went out to the phone, or 0. */
  sent: number;
  reason: string | null;
  tries: number;
}

const alarmOf = (r: Row): AlarmRow => ({
  ...{ firingId: String(r['firing_id']), command: Number(r['command']), deviceId: String(r['device_id']) },
  ...{ state: r['state'] as AlarmState, at: Number(r['at']), rev: String(r['rev']) },
  ...{ dueAt: Number(r['due_at']), isWanted: r['is_wanted'] === 1, sent: Number(r['sent']) },
  ...{ reason: r['reason'] === null ? null : String(r['reason']), tries: Number(r['tries']) },
});
export const alarmsWhere = (r: Reader, where: string, p: readonly (string | number)[] = []): AlarmRow[] =>
  r.prepare(`SELECT * FROM alarms WHERE ${where} ORDER BY due_at, firing_id`).all(p).map(alarmOf);

export function putAlarm(t: Tx, a: AlarmRow, now: number): void {
  t.prepare(
    `INSERT INTO alarms (firing_id, command, device_id, state, at, rev, due_at, is_wanted, sent, reason, tries, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT (firing_id) DO UPDATE SET command = ?2, device_id = ?3, state = ?4, at = ?5, rev = ?6, due_at = ?7,
       is_wanted = ?8, sent = ?9, reason = ?10, tries = ?11`,
  ).run([
    ...[a.firingId, a.command, a.deviceId, a.state, a.at, a.rev, a.dueAt],
    ...[Number(a.isWanted), a.sent, a.reason, a.tries, now],
  ]);
}

/** The reason beside `set`: no notice of that phone stands behind the alarm, so nobody relies on it alone. */
export const BARE = 'bare';
/**
 * Only what the phone itself has reported lets the others be silent. In every other state the usual reminder stands on all
 * devices, so that there is never a moment in which nobody rings.
 */
const SOUNDS = `is_wanted = 1 AND (state IN ('rang', 'stopped') OR (state = 'set' AND reason IS NOT '${BARE}'))
  AND device_id IN (SELECT id FROM devices WHERE ${IN_HAND})`;

/**
 * Whether this firing, with these words and at this time, is an alarm on another phone, so that this device holds no notice
 * for it. The phone of the alarm reads it still: its words follow what the owner lets that phone show.
 */
export function alarmed(r: Reader, deviceId: string): (f: { firingId: string; rev: string }) => boolean {
  const others = alarmsWhere(r, `device_id <> ? AND ${SOUNDS}`, [deviceId]);
  const all = new Set(others.map((a) => `${a.rev} ${a.firingId}`));
  return ({ firingId, rev }) => all.has(`${rev} ${firingId}`);
}
export const soundOf = (r: Reader, firingId: string): AlarmRow | null =>
  alarmsWhere(r, `firing_id = ? AND ${SOUNDS}`, [firingId])[0] ?? null;

/**
 * Whether the owner has answered what has come: done, put off or removed, there or in one that said it again. A card that only
 * gave way to a newer one is no answer.
 */
export function isAnswered(r: Reader, firingId: string): boolean {
  const id = reminderOf(firingId);
  if (id === null) return false;
  const chain = chainOf(r, id, rootOf(id.key));
  const own = chain.find((o) => o.key === id.key);
  // The clock has not brought it yet. It never will when the reminder is over.
  if (own === undefined) return findAutomation(r, id)?.enabled !== true;
  if (own.state === 'skipped') return true;
  const states = r
    .prepare(
      `SELECT c.state FROM deliveries d JOIN cards c ON c.id = d.card_id
       WHERE d.occurrence_id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(chain.map((o) => o.id))])
    .map((c) => String(c['state']));
  return states.includes('resolved') && !states.includes('open');
}
