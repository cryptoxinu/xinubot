import type { Json } from '@xinu/proto';
import type { SqlDriver, Tx } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The rows of `meta` that the gateway keeps, each a JSON value. */
export type MetaKey =
  | 'owner_nonces'
  /** What the owner lets the phone read of Apple Health (R-642). */
  | 'health_kinds'
  | 'spent_offers'
  | 'enrol_notes'
  | 'host_calls'
  | 'push_seen'
  | `push_again:${string}`
  | `notices_heard:${string}`
  | 'device_notices'
  /** How the owner has set the lock of their apps (R-703). */
  | 'owner_lock'
  /** What parts that were missing have still to take back of devices that were never the owner's (R-665). */
  | 'take_back_owed'
  /** The highest number of a command about an alarm to this phone, and what it last said of its alarms (R-641). */
  | `alarm_command:${string}`
  | `alarms_said:${string}`
  /** The newest list of reminders from which a device has said what it holds. */
  | `held_seq:${string}`
  /** The phone that already showed the notice for this place reminder. */
  | `place_rang:${string}`
  /** The reminders that a device was given to hold and has not spoken of since. */
  | `list_given:${string}`
  | 'link'
  /** What the owner has chosen for calls (R-697). */
  | 'calls_choice'
  | 'successors'
  /** Which phones may say roughly where they are, and how often that has changed (R-589). Never where that is. */
  | 'owner_place'
  | `digest_done:${string}`
  | `house_step:${string}`
  | `house_connector:${string}`
  /** The sheet of a rule that opens something, as the owner has signed it: `<bot>/<slug>` (R-709). */
  | `house_rule:${string}`
  /** This run has laid something before the owner that they did not name: there is no second such card (R-709). */
  | `house_unnamed:${string}`
  | `house_near:${string}`
  /** Who has a bot's computer (L54). */
  | `computer:${string}`
  /** What the owner has said of a bot that is being made, by where it stands, and what the model makes of it (L27b). */
  | `bot_interview:${string}`
  /** The texts of a skill for which its signed setting holds too, by their digests (L27b). */
  | `skill_carried:${string}`
  | `card_notify:${string}`
  | `trip_desk:${string}`
  | `card_notify_op:${string}`
  /** A picture of a link card that a device was told of. */
  | `link_picture:${string}`
  | `blob_upload:${string}`
  /** Which conversation a chat was opened to answer (L13b). */
  | `reply_to:${string}`
  /** Which conversation a bot answers by itself, by the sheet that waits or the mandate that was signed (R-731). */
  | `answering:${string}`
  /** The owner answers this person themself, since when (R-547). By a digest of the account and the address. */
  | `taken_over:${string}`
  /** Whatever is drafted in this chat the owner sees first (L13b). */
  | `see_first:${string}`
  /** The risks that a run at work was told to name to the owner. They are known once its answer stands (R-699). */
  | `risk_said:${string}`;

export function readMeta<T extends Json>(r: Reader, key: MetaKey, empty: T): T {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  return row === undefined ? empty : (JSON.parse(String(row['value'])) as T);
}

export function writeMeta(t: Tx, key: MetaKey, value: Json, now: number): void {
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([key, JSON.stringify(value), now]);
}

/** The public halves of earlier daemon keys, written by L34. */
export function formerKeys(r: Reader): string[] {
  const row = r.prepare("SELECT value FROM meta WHERE key = 'former_identity_keys'").get();
  const list = row === undefined ? [] : (JSON.parse(String(row['value'])) as unknown);
  return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : [];
}

export const epochOf = (r: Reader): number =>
  Number(r.prepare("SELECT value FROM meta WHERE key = 'epoch'").get()?.['value']);

export const isPaused = (r: Reader): boolean =>
  r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value'] === '1';
